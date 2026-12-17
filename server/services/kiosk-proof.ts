import { createHash, randomBytes } from "node:crypto";

export type DeviceBinding = {
  id: number;
  ownerAccountId: number;
  deviceId: string;
  restorePublicKey: string | null;
};

export type ProofPurpose =
  | { kind: "enroll"; sessionId: string; publicKey: string }
  | { kind: "restore" };

export function newChallenge() {
  return randomBytes(32).toString("base64url");
}

// A token can only be used for its original operation and registration.
// Bind enrollment to both the authenticated session and the proposed key.
export function challengeDigest(device: DeviceBinding, purpose: ProofPurpose, challenge: string) {
  return createHash("sha256").update(JSON.stringify([
    "steepin-v1", device.id, device.ownerAccountId, device.deviceId, device.restorePublicKey,
    purpose.kind, purpose.kind === "enroll" ? [purpose.sessionId, purpose.publicKey] : null, challenge,
  ])).digest("hex");
}

export function validPublicKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9+/]{87}=$/.test(value) &&
    Buffer.from(value, "base64")[0] === 4;
}

export async function verifyDeviceProof(publicKey: string, challenge: unknown, signature: unknown) {
  if (!validPublicKey(publicKey) || typeof challenge !== "string" || !/^[\w-]{43}$/.test(challenge) ||
      typeof signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) return false;
  try {
    const key = await crypto.subtle.importKey("raw", Uint8Array.from(Buffer.from(publicKey, "base64")),
      { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key,
      Uint8Array.from(Buffer.from(signature, "base64")), new TextEncoder().encode(challenge));
  } catch {
    return false;
  }
}
