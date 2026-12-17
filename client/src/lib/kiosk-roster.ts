import { PIN_BATCH_SIZE, type KioskEmployee, type PinVerifier } from "@shared/kiosk-offline";
import { API_BASE_URL } from "./api-base";
import { getOrCreateDeviceId } from "./device";
import { deviceKey, matchesPin, seal, unseal, type Sealed } from "./kiosk-vault";

const legacyRoster = "leaflog_steepin_employees";
const legacyAuth = "leaflog_steepin_auth";
const rosterKey = (owner: number) => "leaflog_roster_v2:" + owner;
const pinKey = (owner: number, id: number, version: string) => `leaflog_pin_v2:${owner}:${id}:${version}`;

// Keep the encryption key and queued punches for manager-authorized recovery.
export function forgetRoster(owner: number) {
  try {
    localStorage.removeItem(rosterKey(owner));
    for (const name of Object.keys(localStorage)) {
      if (name.startsWith("leaflog_pin_v2:" + owner + ":")) localStorage.removeItem(name);
    }
  } catch { /* Storage may be disabled. */ }
}

function legacyEmployees(owner: number): KioskEmployee[] {
  const auth = JSON.parse(localStorage.getItem(legacyAuth) || "null");
  if (auth?.user?.id && auth.user.id !== owner) return [];
  const cached = JSON.parse(localStorage.getItem("leaflog_auth_state") || "null");
  const oldOwner = auth?.user?.id ?? cached?.auth?.user?.id ?? cached?.user?.id;
  const data = JSON.parse(localStorage.getItem(legacyRoster) || "null") ?? auth?.employees;
  return Array.isArray(data) ? data.filter(e => (e.ownerAccountId ?? oldOwner) === owner) : [];
}

export function cachedRoster(owner: number): KioskEmployee[] | undefined {
  try {
    const current = localStorage.getItem(rosterKey(owner));
    if (current) {
      const roster = JSON.parse(current);
      return Array.isArray(roster) && roster.every(e => e?.pinVersion) ? roster : undefined;
    }
    const legacy = legacyEmployees(owner);
    return legacy.length ? legacy : undefined;
  } catch { return undefined; }
}

async function readVerifier(key: CryptoKey, name: string) {
  const saved = localStorage.getItem(name);
  if (!saved) return null;
  try {
    return await unseal<PinVerifier>(key, name, JSON.parse(saved) as Sealed);
  } catch { return null; }
}

export async function verifyOffline(owner: number, employee: KioskEmployee, pin: string) {
  if (employee.pinVersion) {
    const key = await deviceKey();
    if (key) {
      const verifier = await readVerifier(key, pinKey(owner, employee.id, employee.pinVersion));
      if (verifier) return matchesPin(pin, verifier);
    }
    // A previous installation can still clock while its initial batch is downloading.
    if (!localStorage.getItem(rosterKey(owner))) {
      const old = legacyEmployees(owner).find(e => e.id === employee.id);
      if (old?.accessCode) return old.accessCode === pin;
    }
    throw new Error("Offline verification is not ready for this employee. Reconnect to sync.");
  }
  return !localStorage.getItem(rosterKey(owner)) && !!employee.accessCode && employee.accessCode === pin;
}

async function post(path: string, data: unknown, signal: AbortSignal) {
  const res = await fetch(API_BASE_URL + "/api/steepin/offline/" + path, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data), signal,
  });
  if (!res.ok) throw new Error("Could not prepare offline clock");
  return res.json();
}

export async function prepareRoster(ownerId: number, employees: KioskEmployee[], signal: AbortSignal) {
  const key = await deviceKey();
  if (signal.aborted) return;
  const saved = rosterKey(ownerId);
  if (!employees.length && !localStorage.getItem(saved)) {
    // An empty roster does not signal v2 support. Don't migrate an account
    // until the server actually provides protected employee records.
    localStorage.removeItem(legacyRoster);
    localStorage.removeItem(legacyAuth);
    return;
  }
  if (!key || employees.some(e => !e.pinVersion)) {
    // Older servers and installations without persistent Web Crypto keep their
    // existing format. Never downgrade a previously protected installation.
    if (!localStorage.getItem(saved) && employees.every(e => !!e.accessCode)) {
      localStorage.setItem(legacyRoster, JSON.stringify(employees.map(e => ({ ...e, ownerAccountId: ownerId }))));
    }
    return;
  }
  const required = new Map<number, string>();
  const missing: number[] = [];
  for (const employee of employees) {
    const name = pinKey(ownerId, employee.id, employee.pinVersion!);
    required.set(employee.id, name);
    if (!(await readVerifier(key, name))) missing.push(employee.id);
  }
  for (let i = 0; i < missing.length; i += PIN_BATCH_SIZE) {
    const employeeIds = missing.slice(i, i + PIN_BATCH_SIZE);
    const batch: (PinVerifier & { id: number })[] = await post("pins", { employeeIds, ownerId }, signal);
    for (const id of employeeIds) {
      const pin = batch.find(p => p.id === id);
      const name = required.get(id)!;
      if (!pin || pinKey(ownerId, id, pin.version) !== name) throw new Error("Roster changed");
      const record = await seal(key, name, pin);
      localStorage.setItem(name, JSON.stringify(record));
      if ((await readVerifier(key, name))?.digest !== pin.digest) throw new Error("PIN storage unavailable");
    }
  }
  if (signal.aborted) return;
  const previous = cachedRoster(ownerId);
  // Publish only after every verifier can be read. Strip any legacy credential
  // even when a mixed-version server returned extra fields.
  localStorage.setItem(saved, JSON.stringify(employees.map(({ accessCode, ...employee }) => employee)));
  localStorage.removeItem(legacyRoster);
  localStorage.removeItem(legacyAuth);
  for (const employee of previous ?? []) {
    if (!employee.pinVersion) continue;
    const name = pinKey(ownerId, employee.id, employee.pinVersion);
    if (name !== required.get(employee.id)) localStorage.removeItem(name);
  }
  if (navigator.onLine) await post("activate", { ownerId, deviceId: getOrCreateDeviceId() }, signal);
}
