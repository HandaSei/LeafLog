import type { Response } from "express";

interface EmployeeSSEClient {
  res: Response;
  employeeId: number;
  registrationId?: number;
  legacy: boolean;
}

interface ManagerSSEClient {
  res: Response;
  accountId: number;
}

interface ManagerLiveUpdate {
  type: "entries-changed" | "shifts-changed" | "employees-changed" | "notes-changed" | "notifications-changed";
  notesChanged?: boolean;
  notificationsChanged?: boolean;
  employeeId?: number;
  date?: string;
  entryType?: string;
  shiftId?: number;
  timestamp?: string;
  source?: string;
}

const clients = new Map<number, Set<EmployeeSSEClient>>();
const managerClients = new Map<number, Set<ManagerSSEClient>>();
let heartbeatInterval: ReturnType<typeof setInterval> | null = null;

function hasAnyClients() {
  return clients.size > 0 || managerClients.size > 0;
}

function cleanupEmptySet(employeeId: number) {
  const clientSet = clients.get(employeeId);
  if (clientSet && clientSet.size === 0) {
    clients.delete(employeeId);
  }
  if (!hasAnyClients() && heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }
}

function cleanupEmptyManagerSet(accountId: number) {
  const clientSet = managerClients.get(accountId);
  if (clientSet && clientSet.size === 0) {
    managerClients.delete(accountId);
  }
  if (!hasAnyClients() && heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }
}

export function closeKioskStreams(registrationId: number, legacyOnly = false) {
  for (const group of clients.values()) {
    for (const client of group) {
      if (client.registrationId !== registrationId || (legacyOnly && !client.legacy)) continue;
      removeSSEClient(client);
      client.res.end();
    }
  }
}

// A removal may have happened on another app instance. Recheck all open
// kiosk streams in one query per heartbeat, not one query per employee.
async function recheckKioskStreams() {
  const ids = new Set<number>();
  for (const group of clients.values()) {
    for (const client of group) if (client.registrationId) ids.add(client.registrationId);
  }
  if (!ids.size) return;
  const { pool } = await import("./storage");
  const { rows } = await pool.query<{ id: number; enrolled: boolean }>(
    "SELECT id, restore_public_key IS NOT NULL AS enrolled FROM kiosk_devices WHERE id = ANY($1)",
    [[...ids]],
  );
  for (const row of rows) {
    ids.delete(row.id);
    if (row.enrolled) closeKioskStreams(row.id, true);
  }
  for (const id of ids) closeKioskStreams(id);
}

function ensureHeartbeat() {
  if (heartbeatInterval) return;
  heartbeatInterval = setInterval(() => {
    void recheckKioskStreams().catch(() => console.warn("Kiosk stream verification temporarily unavailable"));
    for (const [employeeId, clientSet] of clients) {
      const dead: EmployeeSSEClient[] = [];
      for (const client of clientSet) {
        try {
          const data = JSON.stringify({ serverTime: new Date().toISOString() });
          client.res.write(`event: heartbeat\ndata: ${data}\n\n`);
        } catch {
          dead.push(client);
        }
      }
      for (const c of dead) {
        clientSet.delete(c);
      }
      if (clientSet.size === 0) {
        clients.delete(employeeId);
      }
    }
    for (const [accountId, clientSet] of managerClients) {
      const dead: ManagerSSEClient[] = [];
      for (const client of clientSet) {
        try {
          const data = JSON.stringify({ serverTime: new Date().toISOString() });
          client.res.write(`event: heartbeat\ndata: ${data}\n\n`);
        } catch {
          dead.push(client);
        }
      }
      for (const c of dead) {
        clientSet.delete(c);
      }
      if (clientSet.size === 0) {
        managerClients.delete(accountId);
      }
    }
    if (!hasAnyClients() && heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
  }, 30000);
}

export function addSSEClient(employeeId: number, res: Response, registrationId?: number, legacy = false): EmployeeSSEClient {
  const client: EmployeeSSEClient = { res, employeeId, registrationId, legacy };
  if (!clients.has(employeeId)) {
    clients.set(employeeId, new Set());
  }
  clients.get(employeeId)!.add(client);
  ensureHeartbeat();
  return client;
}

export function removeSSEClient(client: EmployeeSSEClient) {
  const clientSet = clients.get(client.employeeId);
  if (clientSet) {
    clientSet.delete(client);
    cleanupEmptySet(client.employeeId);
  }
}

export function addManagerSSEClient(accountId: number, res: Response): ManagerSSEClient {
  const client: ManagerSSEClient = { res, accountId };
  if (!managerClients.has(accountId)) {
    managerClients.set(accountId, new Set());
  }
  managerClients.get(accountId)!.add(client);
  ensureHeartbeat();
  return client;
}

export function removeManagerSSEClient(client: ManagerSSEClient) {
  const clientSet = managerClients.get(client.accountId);
  if (clientSet) {
    clientSet.delete(client);
    cleanupEmptyManagerSet(client.accountId);
  }
}

export function broadcastManagerUpdate(accountId: number, data: ManagerLiveUpdate) {
  const clientSet = managerClients.get(accountId);
  if (!clientSet || clientSet.size === 0) return;

  const event = `event: manager-update\ndata: ${JSON.stringify({
    ...data,
    serverTime: new Date().toISOString(),
  })}\n\n`;

  const dead: ManagerSSEClient[] = [];
  for (const client of clientSet) {
    try {
      client.res.write(event);
    } catch {
      dead.push(client);
    }
  }
  for (const c of dead) {
    clientSet.delete(c);
  }
  cleanupEmptyManagerSet(accountId);
}

export function broadcastEntryUpdate(employeeId: number, data: {
  type: string;
  timestamp: string;
  source?: string;
  accountId?: number;
  date?: string;
  notesChanged?: boolean;
  notificationsChanged?: boolean;
}) {
  const { accountId, date, notesChanged, notificationsChanged, ...employeeData } = data;
  if (accountId) {
    broadcastManagerUpdate(accountId, {
      type: "entries-changed",
      employeeId,
      date: date ?? data.timestamp.slice(0, 10),
      entryType: data.type,
      timestamp: data.timestamp,
      source: data.source,
      notesChanged,
      notificationsChanged,
    });
  }

  const clientSet = clients.get(employeeId);
  if (!clientSet || clientSet.size === 0) return;

  const event = `event: entry-update\ndata: ${JSON.stringify({
    employeeId,
    ...employeeData,
    serverTime: new Date().toISOString(),
  })}\n\n`;

  const dead: EmployeeSSEClient[] = [];
  for (const client of clientSet) {
    try {
      client.res.write(event);
    } catch {
      dead.push(client);
    }
  }
  for (const c of dead) {
    clientSet.delete(c);
  }
  cleanupEmptySet(employeeId);
}

export function getConnectedCount(employeeId?: number): number {
  if (employeeId !== undefined) {
    return clients.get(employeeId)?.size ?? 0;
  }
  let total = 0;
  for (const [, s] of clients) total += s.size;
  return total;
}
