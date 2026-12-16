import { createHmac, pbkdf2, randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { PIN_ITERATIONS, type PinVerifier } from "@shared/kiosk-offline";

const derive = promisify(pbkdf2);
// A version must not itself be a publicly testable hash of a short PIN.
const versionKey = process.env.SESSION_SECRET || randomBytes(32);
export function pinVersion(ownerId: number, employeeId: number, pin: string) {
  return createHmac("sha256", versionKey)
    .update(JSON.stringify(["leaflog-pin-v1", ownerId, employeeId, pin]))
    .digest("base64url");
}

// Share work across devices. Keep at most two derivations in flight so that
// provisioning a large roster does not monopolize Node's worker pool.
const cache = new Map<string, Promise<PinVerifier>>();
const workers = [Promise.resolve(), Promise.resolve()];
let nextWorker = 0;
export function getPinVerifier(ownerId: number, employeeId: number, pin: string) {
  const version = pinVersion(ownerId, employeeId, pin);
  const known = cache.get(version);
  if (known) return known;
  const slot = nextWorker++ % workers.length;
  const result = workers[slot].then(async () => {
    const salt = randomBytes(16);
    const digest = await derive(pin, salt, PIN_ITERATIONS, 32, "sha256");
    return { version, salt: salt.toString("base64"), digest: digest.toString("base64") };
  });
  workers[slot] = result.then(() => {}, () => { cache.delete(version); });
  if (cache.size >= 4096) cache.delete(cache.keys().next().value!);
  cache.set(version, result);
  return result;
}
