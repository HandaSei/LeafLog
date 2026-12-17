import assert from "node:assert/strict";
import { test } from "node:test";
import type { Employee } from "../shared/schema";
import { kioskRoster, protectedRosterOwner } from "../server/services/kiosk-data";
import { getPinVerifier, pinVersion } from "../server/services/kiosk-pins";
import { challengeDigest, newChallenge, verifyDeviceProof } from "../server/services/kiosk-proof";
import { deviceKey, matchesPin, seal, unseal } from "../client/src/lib/kiosk-vault";
import { cachedRoster, prepareRoster, verifyOffline } from "../client/src/lib/kiosk-roster";
import { addToQueue, migrateQueue, pendingActions, processQueue } from "../client/src/lib/offline-queue";
import { apiRequest, onAuthError } from "../client/src/lib/queryClient";

const employee = { id: 8, name: "Sam", accessCode: "01234", status: "active" } as Employee;
const owner = 34;
const roster = kioskRoster([employee], owner);
const action = {
  id: "test-punch-0001", employeeId: employee.id, type: "clock-in", passcode: employee.accessCode,
  notes: "private test", timestamp: "2026-03-01T10:00:00.000Z", date: "2026-03-01",
};

test("restore challenges cannot cross owners, devices, registrations, keys or enrollment sessions", async () => {
  const challenge = newChallenge();
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64");
  const signature = Buffer.from(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(challenge),
  )).toString("base64");
  assert(await verifyDeviceProof(publicKey, challenge, signature));
  assert(!await verifyDeviceProof(publicKey, newChallenge(), signature));
  assert(!await verifyDeviceProof(publicKey, challenge, {}));
  assert(!await verifyDeviceProof("invalid", challenge, signature));
  const device = { id: 1, ownerAccountId: owner, deviceId: "tablet", restorePublicKey: publicKey };
  const purpose = { kind: "restore" } as const;
  const digest = challengeDigest(device, purpose, challenge);
  for (const patch of [{ id: 2 }, { ownerAccountId: owner + 1 }, { deviceId: "other" }, { restorePublicKey: null }]) {
    assert.notEqual(challengeDigest({ ...device, ...patch }, purpose, challenge), digest);
  }
  const enroll = { kind: "enroll", publicKey, sessionId: "session" } as const;
  const enrollment = challengeDigest(device, enroll, challenge);
  assert.notEqual(enrollment, digest);
  assert.notEqual(enrollment, challengeDigest(device, { ...enroll, sessionId: "other" }, challenge));
  assert.notEqual(enrollment, challengeDigest(device, { ...enroll, publicKey: "other" }, challenge));
});

test("a protected roster uses a business- and employee-specific version, not a PIN", async () => {
  const version = roster[0].pinVersion;
  assert.ok(version);
  assert.ok(!("accessCode" in roster[0]));
  assert.notEqual(pinVersion(owner + 1, employee.id, employee.accessCode), version);
  assert.notEqual(pinVersion(owner, employee.id + 1, employee.accessCode), version);
  assert.notEqual(pinVersion(owner, employee.id, "1234"), version);
  const verifier = await getPinVerifier(owner, employee.id, employee.accessCode);
  assert.equal(verifier.version, version);
  assert(await matchesPin("01234", verifier));
  assert.equal(await matchesPin("1234", verifier), false);
  assert.equal(await matchesPin("0123x", verifier), false);
});

test("a kiosk upgraded from another session will not downgrade through a legacy request", async () => {
  const req = { query: { offline: "legacy" }, session: { userId: owner, steepinMode: true, kioskDeviceId: "test" } };
  const lookup = (offlineProtected: boolean) => ({ getKioskDeviceStatus: async () => ({ offlineProtected }) });
  assert.equal(await protectedRosterOwner(req as any, lookup(false) as any), undefined);
  assert.equal(await protectedRosterOwner(req as any, lookup(true) as any), owner);
  assert.equal(await protectedRosterOwner(req as any, lookup(false) as any), owner);
});

test("a wrong PIN does not sign out a kiosk, but an expired session still does", async t => {
  let signouts = 0;
  t.after(onAuthError(() => { signouts++; }));
  let message = "Invalid passcode";
  t.mock.method(globalThis, "fetch", async () => Response.json({ message }, { status: 401 }));
  await assert.rejects(apiRequest("POST", "/api/steepin/action"), /Invalid passcode/);
  assert.equal(signouts, 0);
  message = "Unauthorized";
  await assert.rejects(apiRequest("POST", "/api/steepin/action"), /Unauthorized/);
  assert.equal(signouts, 1);
});

test("device encryption, interrupted upgrade, PIN changes and offline retry", async t => {
  const values = new Map<string, string>([["leaflog_device_id", "test-device"]]);
  const storage = {
    get length() { return values.size; },
    key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, value: string) => values.set(k, value),
    removeItem: (k: string) => values.delete(k),
  };
  // Stand in for a browser reopening an IndexedDB record. Use real Web Crypto.
  let saved: CryptoKey | undefined;
  const indexedDB = { open() {
    const store = { add: (key: CryptoKey) => { saved = structuredClone(key); }, get: () => request };
    const request = { result: structuredClone(saved), onsuccess() {} };
    const tx = { objectStore: () => store, oncomplete() {} };
    const open = { result: { transaction: () => tx, close() {} }, onsuccess() {} };
    queueMicrotask(() => { open.onsuccess(); request.onsuccess(); tx.oncomplete(); });
    return open;
  } };
  for (const [name, value] of Object.entries({ localStorage: storage, indexedDB, navigator: { onLine: true } })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : Reflect.deleteProperty(globalThis, name));
  }
  const key = await deviceKey();
  assert.ok(key && !key.extractable);
  const other = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const encrypted = await seal(key, "business-1", action);
  assert.deepEqual(await unseal(key, "business-1", encrypted), action);
  await assert.rejects(unseal(other, "business-1", encrypted));
  await assert.rejects(unseal(key, "business-2", encrypted));

  const legacy = kioskRoster([employee]);
  storage.setItem("leaflog_steepin_auth", JSON.stringify({ user: { id: owner }, employees: legacy }));
  storage.setItem("leaflog_steepin_employees", JSON.stringify(legacy));
  storage.setItem("leaflog_pending_actions", JSON.stringify([action]));
  const signal = new AbortController().signal;
  let response = async (_url: string, _body: any) => Response.json({}, { status: 503 });
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) =>
    response(url, JSON.parse(String(options.body))));
  await assert.rejects(prepareRoster(owner, roster, signal));
  assert(await verifyOffline(owner, roster[0], employee.accessCode));
  assert(storage.getItem("leaflog_steepin_employees"));
  assert.equal(cachedRoster(owner + 1), undefined);
  await migrateQueue(owner + 1, [9]);
  assert.equal(storage.getItem("leaflog_pending_actions"), null);
  assert(storage.getItem("leaflog_punch_v2:0:" + action.id));
  assert.equal(await processQueue(owner + 1, [9]), 0);
  await migrateQueue(owner, [employee.id]);
  assert.equal(storage.getItem("leaflog_punch_v2:0:" + action.id), null);
  const install = async (emp: Employee) => {
    response = async url => url.endsWith("/pins")
      ? Response.json([{ id: emp.id, ...await getPinVerifier(owner, emp.id, emp.accessCode) }])
      : Response.json({ protected: true });
    await prepareRoster(owner, kioskRoster([emp], owner), signal);
    return cachedRoster(owner)![0];
  };
  assert(await verifyOffline(owner, await install(employee), employee.accessCode));
  assert.equal(storage.getItem("leaflog_steepin_auth"), null);
  assert.equal(storage.getItem("leaflog_steepin_employees"), null);
  const changed = await install({ ...employee, accessCode: "654321" });
  assert.equal(await verifyOffline(owner, changed, employee.accessCode), false);
  assert(await verifyOffline(owner, changed, "654321"));
  assert.equal([...values.keys()].filter(k => k.startsWith("leaflog_pin_v2:")).length, 1);
  assert.doesNotMatch(JSON.stringify([...values.values()]), /accessCode|passcode|private test|"digest"/);

  const next = { ...action, id: "test-punch-0002", employeeId: 9, timestamp: "2026-03-01T10:01:00.000Z" };
  await addToQueue(owner, next, true);
  const dependent = { ...action, id: "test-punch-0003", type: "clock-out", timestamp: "2026-03-01T10:02:00.000Z" };
  await addToQueue(owner, dependent, true);
  assert.equal(pendingActions(owner, [8, 9]), 3);
  assert.equal(pendingActions(owner + 1, [8, 9]), 0);
  response = async () => Response.json({ message: "Unauthorized" }, { status: 401 });
  assert.equal(await processQueue(owner, [8, 9]), 0);
  assert.equal(pendingActions(owner, [8, 9]), 3);
  const sent: any[] = [];
  response = async (_url, data) => {
    sent.push(data);
    return data.employeeId === 8 ? Response.json({ code: "INVALID_PIN" }, { status: 401 })
      : Response.json({ alreadyRecorded: true });
  };
  assert.equal(await processQueue(owner, [8, 9]), 1);
  assert.deepEqual(sent.map(row => row.actionId), [action.id, next.id]);
  assert(sent.every(row => row.notes === action.notes && row.ownerId === owner));
  assert.equal(pendingActions(owner, [8, 9]), 0);
  assert(storage.getItem("leaflog_punch_v2:34:" + action.id)?.includes('"review":"pin"'));
  assert(storage.getItem("leaflog_punch_v2:34:" + dependent.id)?.includes('"review":"earlier-rejection"'));
  assert.equal(await processQueue(owner, [8, 9]), 0);
  assert.equal(sent.length, 2);
});
