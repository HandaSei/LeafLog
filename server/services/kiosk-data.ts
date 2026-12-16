import type { Account, Employee, TimeEntry } from "@shared/schema";

export function kioskUser(account: Account) {
  return {
    id: account.id,
    username: account.username,
    role: account.role,
    employeeId: null,
    agencyName: account.agencyName,
    email: null,
  };
}

export function kioskEntry(entry: TimeEntry): TimeEntry {
  return { ...entry, notes: null };
}

// Keep payroll and contact details out of both kiosk bootstrap and refresh.
// The offline clock currently checks accessCode locally before queuing a punch.
export function kioskRoster(employees: Employee[]) {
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
      accessCode: e.accessCode,
    }));
}
