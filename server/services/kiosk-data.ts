import type { Account, Employee, TimeEntry } from "@shared/schema";
import type { KioskEmployee } from "@shared/kiosk-offline";
import { pinVersion } from "./kiosk-pins";
import type { Request } from "express";
import type { IStorage } from "../storage";

// An opt-in allowlist can pause new migrations without disabling existing ones.
export function kioskProtectionEnabled(userId: number) {
  const rollout = process.env.STEEPIN_OFFLINE_ACCOUNTS?.trim();
  return !rollout || rollout.split(",").some(id => id.trim() === String(userId));
}

export async function protectedRosterOwner(req: Request, storage: Pick<IStorage, "getKioskDeviceStatus">) {
  const { userId, steepinMode, offlineProtected, kioskDeviceId } = req.session;
  if (!steepinMode || offlineProtected) return userId;
  if (req.query.offline === "v2" && userId && kioskProtectionEnabled(userId)) return userId;
  // Another session may have upgraded this browser since the last login.
  if (kioskDeviceId && userId && (await storage.getKioskDeviceStatus(userId, kioskDeviceId))?.offlineProtected) {
    req.session.offlineProtected = true;
    return userId;
  }
  return undefined;
}

export function kioskUser(account: Account) {
  return {
    id: account.id,
    username: account.username,
    role: account.role,
    employeeId: null,
    agencyName: account.agencyName,
    timezone: account.timezone,
    email: null,
  };
}

export function kioskEntry(entry: TimeEntry): TimeEntry {
  return { ...entry, notes: null };
}

// Keep payroll and contact details out of both kiosk bootstrap and refresh.
// Legacy support is selected on the server, never by a downgraded migrated client.
export function kioskRoster(employees: Employee[], protectedOwner?: number): KioskEmployee[] {
  return employees
    .filter(e => e.status === "active" && !e.hiddenFromSteepin)
    .map(e => ({
      id: e.id,
      name: e.name,
      role: e.role,
      color: e.color,
      status: e.status,
      hiddenFromSteepin: e.hiddenFromSteepin,
      paidBreakMinutes: e.paidBreakMinutes,
      maxBreakMinutes: e.maxBreakMinutes,
      ...(protectedOwner
        ? { pinVersion: pinVersion(protectedOwner, e.id, e.accessCode) }
        : { accessCode: e.accessCode }),
    }));
}
