import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// Invoked with the overnight suite's disposable test business.
export async function testKioskRestore(base, credentials, ownerId) {
  const deviceId = randomUUID();
  const cookies = new Set();
  async function request(path, cookie, body, expected = 200, method = "POST") {
    const res = await fetch(base + "/api/" + path, {
      method,
      headers: { "Content-Type": "application/json", ...(cookie && { Cookie: cookie }) },
      body: body && JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    assert.equal(res.status, expected, path + " returned " + res.status);
    const sid = res.headers.get("set-cookie")?.split(";")[0];
    if (sid) cookies.add(sid);
    return { sid, data };
  }
  const generate = () => crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const pair = await generate();
  async function sign(challenge, keys = pair) {
    const result = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" },
      keys.privateKey, new TextEncoder().encode(challenge));
    return { challenge, signature: Buffer.from(result).toString("base64") };
  }
  const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64");
  const enroll = "devices/restore-key";
  const restore = "auth/steepin-restore";
  const identity = { deviceId, ownerId };
  const enrollment = { ...identity, publicKey };
  try {
    const { sid: manager } = await request("auth/login", null, credentials);
    const { sid: kiosk } = await request("auth/steepin-login", null, { ...credentials, deviceId });
    const { data: device } = await request("devices/register", kiosk, { deviceId });
    const route = "devices/" + device.id;
    const lock = isLocked => request(route + "/lock", manager, { isLocked }, 200, "PATCH");
    await lock(true);
    await request(enroll, manager, enrollment, 403);
    const { data: registration } = await request(enroll, kiosk, enrollment);
    const proof = await sign(registration.challenge);
    await request(enroll, kiosk, { ...enrollment, ...proof });
    await request(restore, null, { deviceId }, 403);
    await request(restore, null, { ...identity, ...proof }, 403);
    const { data } = await request(restore, null, { ...identity, requestChallenge: true });
    await request(restore, null, { ...identity, ...await sign(data.challenge, await generate()) }, 403);
    const response = { ...identity, ...await sign(data.challenge) };
    const { sid: restored } = await request(restore, null, response);
    await request(restore, null, response, 403);
    await request(enroll, restored, enrollment, 403);
    await request("employees", restored, undefined, 403, "GET");
    await lock(false);
    await request(restore, null, { ...identity, requestChallenge: true }, 403);
    assert.equal((await request("auth/me", restored, undefined, 200, "GET")).data.steepinMode, true);
    await lock(true);
    const { data: pending } = await request(restore, null, { ...identity, requestChallenge: true });
    await request(route, manager, undefined, 200, "DELETE");
    await request(restore, null, { ...identity, ...await sign(pending.challenge) }, 403);
    await request("devices/register", kiosk, { deviceId }, 401);
    await request("bootstrap", restored, undefined, 401, "GET");
    const { data: devices } = await request("devices", manager, undefined, 200, "GET");
    assert(!devices.some(d => d.deviceId === deviceId));
  } finally {
    for (const cookie of cookies) {
      await fetch(base + "/api/auth/logout", { method: "POST", headers: { Cookie: cookie } });
    }
  }
}
