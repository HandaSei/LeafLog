import type { TimeEntry } from "@shared/schema";
import { queryClient } from "./queryClient";
import { API_BASE_URL } from "./api-base";
import { deviceKey, seal, unseal, type Sealed } from "./kiosk-vault";

const LEGACY_QUEUE = "leaflog_pending_actions";
const ENTRIES_CACHE_KEY = "leaflog_steepin_entries_cache";
// Old queues predate business IDs. Zero is never a real account.
const UNASSIGNED = 0;
const prefix = (owner: number) => "leaflog_punch_v2:" + owner + ":";

export interface QueuedAction {
  id: string;
  employeeId: number;
  type: string;
  passcode: string;
  notes?: string;
  timestamp: string;
  date: string;
  deviceZone?: string;
  ownerId?: number;
}

type Row = Pick<QueuedAction, "id" | "employeeId" | "timestamp"> & {
  encrypted?: Sealed;
  legacy?: QueuedAction;
  review?: string;
};

function legacyQueue(): QueuedAction[] {
  const raw = localStorage.getItem(LEGACY_QUEUE);
  const rows = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(rows)) throw new Error("Cannot read legacy clock actions");
  return rows;
}

function recordName(owner: number, id: string) {
  return prefix(owner) + id;
}

function context(owner: number, row: Row) {
  return JSON.stringify(["leaflog-punch-v2", owner, row.id, row.employeeId, row.timestamp]);
}

function matchingLegacy(owner: number, employees: number[]) {
  return legacyQueue().filter(a => a.ownerId ? a.ownerId === owner : employees.includes(a.employeeId));
}

// One storage item per action avoids overwriting concurrent punches from other tabs.
function rowsFor(owner: number): Row[] {
  const rows: Row[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i);
    if (!name?.startsWith(prefix(owner))) continue;
    const value = localStorage.getItem(name);
    if (value) {
      try {
        const row = JSON.parse(value);
        if (row?.encrypted && typeof row.timestamp === "string" && name === recordName(owner, row.id)) {
          rows.push(row);
        }
      } catch { /* Leave a damaged record untouched. */ }
    }
  }
  return rows;
}

export function pendingActions(owner: number, employees: number[]) {
  try {
    const rows = rowsFor(owner);
    return rows.filter(r => !r.review).length +
      rowsFor(UNASSIGNED).filter(r => employees.includes(r.employeeId)).length +
      matchingLegacy(owner, employees).filter(a => !rows.some(r => r.id === a.id)).length;
  } catch { return 0; }
}

async function protect(key: CryptoKey, owner: number, action: QueuedAction) {
  const name = recordName(owner, action.id);
  const row: Row = { id: action.id, employeeId: action.employeeId, timestamp: action.timestamp };
  row.encrypted = await seal(key, context(owner, row), action);
  if (!localStorage.getItem(name)) localStorage.setItem(name, JSON.stringify(row));
  const stored: Row = JSON.parse(localStorage.getItem(name)!);
  const recovered = await unseal<QueuedAction>(key, context(owner, stored), stored.encrypted!);
  if (recovered.id !== action.id || recovered.timestamp !== action.timestamp ||
      recovered.employeeId !== action.employeeId || recovered.type !== action.type ||
      recovered.passcode !== action.passcode || recovered.notes !== action.notes) {
    throw new Error("Could not verify offline storage");
  }
}

export async function addToQueue(owner: number, action: QueuedAction, protectedDevice: boolean) {
  const key = await deviceKey();
  if (key) return protect(key, owner, action);
  if (protectedDevice) throw new Error("Device key unavailable. Reconnect before clocking.");
  // Compatibility only for pre-migration devices that lack persistent Web Crypto.
  const queue = legacyQueue();
  if (!queue.some(a => a.id === action.id)) {
    localStorage.setItem(LEGACY_QUEUE, JSON.stringify([...queue, { ...action, ownerId: owner }]));
  }
}

function removeLegacy(id: string) {
  const rows = legacyQueue().filter(a => a.id !== id);
  if (rows.length) localStorage.setItem(LEGACY_QUEUE, JSON.stringify(rows));
  else localStorage.removeItem(LEGACY_QUEUE);
}

export async function migrateQueue(owner: number, employees: number[]) {
  const key = await deviceKey();
  if (!key) return;
  for (const action of legacyQueue()) {
    const target = action.ownerId ?? (employees.includes(action.employeeId) ? owner : UNASSIGNED);
    await protect(key, target, action);
    removeLegacy(action.id);
  }
  for (const row of rowsFor(UNASSIGNED)) {
    if (!employees.includes(row.employeeId)) continue;
    const action = await unseal<QueuedAction>(key, context(UNASSIGNED, row), row.encrypted!);
    await protect(key, owner, action);
    localStorage.removeItem(recordName(UNASSIGNED, action.id));
  }
}

function withoutNotes(entries: TimeEntry[]) {
  return entries.map(e => ({ ...e, notes: null }));
}

export function cacheEntries(employeeId: number, entries: TimeEntry[]) {
  try {
    const map = getEntriesMap();
    map[employeeId.toString()] = withoutNotes(entries);
    localStorage.setItem(ENTRIES_CACHE_KEY, JSON.stringify(map));
  } catch {}
}

export function getCachedEntries(employeeId: number) {
  return getEntriesMap()[employeeId.toString()];
}

function getEntriesMap(): Record<string, TimeEntry[]> {
  try {
    const raw = localStorage.getItem(ENTRIES_CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
}

export function removeCachedNotes() {
  const map = getEntriesMap();
  let changed = false;
  for (const [id, entries] of Object.entries(map)) {
    if (Array.isArray(entries) && entries.some(e => e?.notes != null)) {
      map[id] = withoutNotes(entries);
      changed = true;
    }
  }
  if (changed) localStorage.setItem(ENTRIES_CACHE_KEY, JSON.stringify(map));
}

export function shouldQueueAction(error: unknown): boolean {
  if (error instanceof Error && /^\d{3}:/.test(error.message)) return false;
  return !navigator.onLine || error instanceof TypeError ||
    (error instanceof Error && /fetch|network|abort|timeout/i.test(error.message));
}

type OnProcessed = (action: Row, success: boolean, message?: string) => void;

async function holdForReview(owner: number, row: Row, action: QueuedAction, review: string) {
  if (row.legacy) return;
  const key = await deviceKey();
  if (!key) return;
  // Rejected records are not automatically retried. Keep the time and note,
  // but no longer retain a credential that is not needed for reconciliation.
  const { passcode, ...details } = action;
  const encrypted = await seal(key, context(owner, row), details);
  localStorage.setItem(recordName(owner, row.id), JSON.stringify({ ...row, encrypted, review }));
}

async function sync(owner: number, employees: number[], onProcessed?: OnProcessed) {
  await migrateQueue(owner, employees);
  if (!navigator.onLine) return 0;
  const rows = rowsFor(owner);
  for (const legacy of matchingLegacy(owner, employees)) {
    if (!rows.some(row => row.id === legacy.id)) rows.push({ ...legacy, legacy });
  }
  rows.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const blocked = new Set<number>();
  const rejected = new Set<number>();
  let processed = 0;
  for (const row of rows) {
    if (row.review || blocked.has(row.employeeId)) continue;
    const name = recordName(owner, row.id);
    let action: QueuedAction;
    try {
      if (row.legacy) action = row.legacy;
      else {
        const key = await deviceKey();
        if (!key) return processed;
        action = await unseal<QueuedAction>(key, context(owner, row), row.encrypted!);
      }
      if (rejected.has(row.employeeId)) {
        await holdForReview(owner, row, action, "earlier-rejection");
        continue;
      }
    } catch {
      blocked.add(row.employeeId);
      onProcessed?.(row, false, "Cannot open a saved punch. It has been kept on this device.");
      continue;
    }
    try {
      const res = await fetch(API_BASE_URL + "/api/steepin/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          ownerId: owner, actionId: action.id, employeeId: action.employeeId,
          type: action.type, passcode: action.passcode, notes: action.notes, offlineTimestamp: action.timestamp, deviceZone: action.deviceZone,
        }),
      });
      const data = await res.json();
      if (res.ok && (data?.id || data?.reClockHandled || data?.alreadyRecorded)) {
        if (row.legacy) removeLegacy(row.id);
        else localStorage.removeItem(name);
        processed++;
        const key = ["/api/steepin/entries", action.employeeId.toString()];
        if (Array.isArray(data.entries)) {
          queryClient.setQueryData(key, data.entries);
          cacheEntries(action.employeeId, data.entries);
        } else {
          queryClient.invalidateQueries({ queryKey: key });
        }
        onProcessed?.(row, true);
        continue;
      }

      // Never discard a punch on a rejection. A session failure pauses the
      // batch, but a PIN change or conflict must not strand unrelated workers.
      const pinChanged = data?.code === "INVALID_PIN" || data?.message === "Invalid passcode";
      const archived = data?.code === "ARCHIVED" || data?.message === "Employee is archived";
      if (!pinChanged && !archived && ![400, 404, 409].includes(res.status)) break;
      rejected.add(row.employeeId);
      const review = pinChanged ? "pin" : archived ? "archived" : String(res.status);
      await holdForReview(owner, row, action, review);
      onProcessed?.(row, false, (data?.message || "Action rejected") + ". Saved on this device for review.");
    } catch { break; }
  }
  return processed;
}

const syncing = new Map<number, Promise<number>>();
export function processQueue(owner: number, employees: number[], onProcessed?: OnProcessed) {
  const existing = syncing.get(owner);
  if (existing) return existing;
  const run = () => sync(owner, employees, onProcessed);
  const task = (navigator.locks
    ? navigator.locks.request(prefix(owner), run)
    : run()).finally(() => syncing.delete(owner));
  syncing.set(owner, task);
  return task;
}
