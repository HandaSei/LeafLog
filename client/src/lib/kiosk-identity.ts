import { API_BASE_URL } from "./api-base";
import { accessKey } from "./kiosk-vault";

const keyName = (ownerId: number, deviceId: string) => "restore-v1:" + ownerId + ":" + deviceId;
const toBase64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

async function sign(pair: CryptoKeyPair, challenge: string) {
  if (pair.privateKey.extractable || !/^[\w-]{43}$/.test(challenge)) throw new Error("Invalid device challenge");
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(challenge),
  );
  return toBase64(signature);
}

async function post(path: string, body: unknown) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(API_BASE_URL + "/api/" + path, {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) return null;
    if (!res.ok) throw new Error("Device verification temporarily unavailable");
    return await res.json() as { success?: boolean; enrolled?: boolean; challenge?: string };
  } finally {
    clearTimeout(timer);
  }
}

// Only run after authenticated registration. Reopen the saved pair to prove
// the private key survived storage before switching off legacy restoration.
export async function enrollRestoreKey(ownerId: number, deviceId: string) {
  const name = keyName(ownerId, deviceId);
  let pair = await accessKey<CryptoKeyPair>(name);
  if (!pair) {
    const candidate = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"],
    );
    await accessKey(name, candidate);
    pair = await accessKey<CryptoKeyPair>(name);
  }
  if (!pair || pair.privateKey.extractable) return false;
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", pair.publicKey));
  const body = { ownerId, deviceId, publicKey };
  const path = "devices/restore-key";
  const challenge = (await post(path, body))?.challenge;
  if (!challenge) return false;
  const signature = await sign(pair, challenge);
  return (await post(path, { ...body, challenge, signature }))?.enrolled === true;
}

export async function restoreKiosk(ownerId: number) {
  const deviceId = localStorage.getItem("leaflog_device_id");
  if (!deviceId) return false;
  const path = "auth/steepin-restore";
  const result = await post(path, { ownerId, deviceId, requestChallenge: true });
  if (result?.success) return true; // Older server or a device not yet enrolled.
  const challenge = result?.challenge;
  if (!challenge) return false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const pair = await Promise.race([
      accessKey<CryptoKeyPair>(keyName(ownerId, deviceId)),
      new Promise<undefined>(resolve => { timeout = setTimeout(() => resolve(undefined), 3000); }),
    ]);
    if (!pair) return false;
    const signature = await sign(pair, challenge);
    return (await post(path, { ownerId, deviceId, challenge, signature }))?.success === true;
  } finally {
    clearTimeout(timeout);
  }
}
