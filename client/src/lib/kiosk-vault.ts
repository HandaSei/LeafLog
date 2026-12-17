import { PIN_ITERATIONS, type PinVerifier } from "@shared/kiosk-offline";

export type Sealed = { iv: string; ciphertext: string };

const utf8 = new TextEncoder();
const encode = (data: Uint8Array) => btoa(Array.from(data, b => String.fromCharCode(b)).join(""));
const decode = (text: string) => Uint8Array.from(atob(text), c => c.charCodeAt(0));

export async function seal(key: CryptoKey, context: string, value: unknown): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const result = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: utf8.encode(context) },
    key, utf8.encode(JSON.stringify(value)),
  );
  return { iv: encode(iv), ciphertext: encode(new Uint8Array(result)) };
}

export async function unseal<T>(key: CryptoKey, context: string, payload: Sealed): Promise<T> {
  const bytes = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: decode(payload.iv), additionalData: utf8.encode(context) },
    key, decode(payload.ciphertext),
  );
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function matchesPin(pin: string, verifier: PinVerifier) {
  if (!/^\d{4,6}$/.test(pin)) return false;
  const input = await crypto.subtle.importKey("raw", utf8.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const digest = await crypto.subtle.deriveBits({
    name: "PBKDF2", hash: "SHA-256", salt: decode(verifier.salt), iterations: PIN_ITERATIONS,
  }, input, 256);
  const expected = decode(verifier.digest);
  if (expected.length !== 32) return false;
  const actual = new Uint8Array(digest);
  let different = 0;
  for (let i = 0; i < expected.length; i++) different |= actual[i] ^ expected[i];
  return different === 0;
}

// Atomically read or install the first key. Concurrent tabs must not overwrite
// one another's key. Reopen the store before committing any protected records.
export function accessKey<T extends CryptoKey | CryptoKeyPair>(name: string, candidate?: T): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("leaflog-steepin", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys");
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error("Device key storage is busy"));
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction("keys", candidate ? "readwrite" : "readonly");
        const store = tx.objectStore("keys");
        const request = store.get(name);
        request.onsuccess = () => {
          if (!request.result && candidate) store.add(candidate, name);
        };
        tx.onabort = () => reject(tx.error);
        tx.oncomplete = () => resolve(request.result ?? candidate);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

let keyPromise: Promise<CryptoKey | null> | undefined;
export async function deviceKey(): Promise<CryptoKey | null> {
  keyPromise ??= (async () => {
    const candidate = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const stored = await accessKey("offline-v1", candidate);
    if (!stored) return null;
    const test = await seal(stored, "leaflog:test", "ready");
    const reopened = await accessKey<CryptoKey>("offline-v1");
    if (!reopened || reopened.extractable || await unseal(reopened, "leaflog:test", test) !== "ready") return null;
    return reopened;
  })().catch(() => null);
  // Some browser storage implementations can hang instead of rejecting.
  // Allow startup to continue, but reuse the real key if it opens later.
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([keyPromise, new Promise<null>(resolve => {
      timeout = setTimeout(() => resolve(null), 2000);
    })]);
  } finally {
    clearTimeout(timeout);
  }
}

export async function offlineProtocol() {
  return (await deviceKey()) ? "v2" : "legacy";
}
