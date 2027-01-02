import { eq, and, gt, desc, inArray, gte, lte, asc } from "drizzle-orm";
import { randomInt } from "node:crypto";
import { closeKioskStreams } from "./sse";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import {
  employees, shifts, accounts, accessCodes, timeEntries, customRoles, feedback, emailVerifications,
  approvalRequests, notifications, timesheetBackups, kioskDevices,
  type Employee, type InsertEmployee,
  type Shift, type InsertShift,
  type Account, type InsertAccount,
  type AccessCode, type TimeEntry, type CustomRole, type Feedback, type EmailVerification,
  type ApprovalRequest, type Notification, type TimesheetBackup, type KioskDevice,
} from "@shared/schema";
import { getOpenSessionDateFromEntries } from "@shared/timekeeping";
import { sameOrder, type ScheduleOrderChange } from "@shared/schedule-order";
import { backfillPunchNotes } from "./services/time-tracking/employee-notes";

type KioskDeviceStatus = Pick<typeof kioskDevices.$inferSelect, "isLocked" | "offlineProtected"> & Pick<Account,
  "steepinThemeMode" | "steepinDayTheme" | "steepinNightTheme" | "steepinDayStartHour" | "steepinNightStartHour"
>;

const isProd = process.env.NODE_ENV === "production";
let connectionString = isProd
  ? (process.env.NEON_DATABASE_URL || process.env.DATABASE_URL)
  : (process.env.DEV_DATABASE_URL || process.env.NEON_DATABASE_URL || process.env.DATABASE_URL);
if (connectionString) {
  const url = new URL(connectionString);
  url.searchParams.delete("channel_binding");
  connectionString = url.toString();
}
const isNeon = connectionString?.includes("neon.tech");
export const pool = new pg.Pool({
  connectionString,
  ssl: isNeon ? { rejectUnauthorized: false } : undefined,
  max: 5,
  idleTimeoutMillis: 300000,
  connectionTimeoutMillis: 10000,
});

pool.on("error", (err) => {
  console.error("Database pool connection error (non-fatal):", err.message);
});

pool.query("SELECT 1").catch(() => {});
if (isNeon) {
  setInterval(async () => {
    try {
      await pool.query("SELECT 1");
    } catch (_) {}
  }, 90 * 1000);
}
const db = drizzle(pool);

type TimeEntryRow = {
  id: number;
  employee_id: number;
  type: string;
  timestamp: Date;
  entry_date: string;
  role: string | null;
  notes: string | null;
  is_unpaid: boolean | null;
  source: string | null;
};

type ApprovalRequestRow = {
  id: number;
  employee_id: number;
  owner_account_id: number;
  type: string;
  status: string;
  request_data: string | null;
  manager_response: string | null;
  entry_date: string | null;
  created_at: Date | null;
  resolved_at: Date | null;
};

type NotificationRow = {
  id: number;
  account_id: number;
  type: string;
  title: string;
  message: string;
  data: string | null;
  read: boolean;
  created_at: Date | null;
};

type FeedbackWithAccountRow = {
  id: number;
  account_id: number;
  message: string;
  created_at: Date | null;
  username: string | null;
  email: string | null;
};

type OpenSessionEntryProbeRow = {
  type: string;
  date: string;
  timestamp: Date;
};

type TimesheetBackupRow = {
  id: number;
  owner_account_id: number;
  label: string;
  entry_count: number;
  snapshot: string;
  created_at: Date | null;
};

type TimesheetBackupSummaryRow = Omit<TimesheetBackupRow, "snapshot">;

type TimesheetBackupEntry = Omit<TimeEntryRow, "timestamp"> & {
  timestamp: Date | string;
  restored_from_id?: number | null;
};

type AccountSummaryRow = Pick<
  Account,
  | "id"
  | "username"
  | "agencyName"
  | "email"
  | "role"
  | "createdAt"
  | "subscriptionTier"
  | "subscriptionStatus"
  | "subscriptionTrialEndsAt"
  | "subscriptionGiftExpiresAt"
  | "subscriptionUpdatedAt"
>;
type AccountInsertRow = typeof accounts.$inferInsert;
type EmployeeWriteData = InsertEmployee & {
  accountId?: number | null;
  ownerAccountId?: number | null;
  subscriptionPendingSince?: Date | null;
  archivedAt?: Date | null;
  createdAt?: Date | null;
};

function mapTimeEntryRow(row: TimeEntryRow): TimeEntry {
  return {
    id: row.id,
    employeeId: row.employee_id,
    type: row.type,
    timestamp: row.timestamp,
    date: row.entry_date,
    role: row.role ?? null,
    notes: row.notes ?? null,
    isUnpaid: row.is_unpaid ?? false,
    source: row.source ?? "employee",
  };
}

function mapApprovalRequestRow(row: ApprovalRequestRow): ApprovalRequest {
  return {
    id: row.id,
    employeeId: row.employee_id,
    ownerAccountId: row.owner_account_id,
    type: row.type,
    status: row.status,
    requestData: row.request_data,
    managerResponse: row.manager_response,
    entryDate: row.entry_date,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

function mapNotificationRow(row: NotificationRow): Notification {
  return {
    id: row.id,
    accountId: row.account_id,
    type: row.type,
    title: row.title,
    message: row.message,
    data: row.data,
    read: row.read,
    createdAt: row.created_at,
  };
}

function mapFeedbackWithAccountRow(row: FeedbackWithAccountRow): Feedback & { username: string; email: string | null } {
  return {
    id: row.id,
    accountId: row.account_id,
    message: row.message,
    createdAt: row.created_at,
    username: row.username ?? "Deleted Account",
    email: row.email ?? null,
  };
}

function mapTimesheetBackupRow(row: TimesheetBackupRow): TimesheetBackup {
  return {
    id: row.id,
    ownerAccountId: row.owner_account_id,
    label: row.label,
    entryCount: row.entry_count,
    snapshot: row.snapshot,
    createdAt: row.created_at,
  };
}

function mapTimesheetBackupSummaryRow(row: TimesheetBackupSummaryRow): Omit<TimesheetBackup, "snapshot"> {
  return {
    id: row.id,
    ownerAccountId: row.owner_account_id,
    label: row.label,
    entryCount: row.entry_count,
    createdAt: row.created_at,
  };
}

export interface IStorage {
  getEmployees(ownerAccountId?: number): Promise<Employee[]>;
  setScheduleOrder(ownerAccountId: number, change: ScheduleOrderChange): Promise<boolean>;
  getEmployee(id: number): Promise<Employee | undefined>;
  createEmployee(data: EmployeeWriteData): Promise<Employee>;
  updateEmployee(id: number, data: Partial<EmployeeWriteData>): Promise<Employee | undefined>;
  deleteEmployee(id: number): Promise<void>;

  getShifts(ownerAccountId?: number): Promise<Shift[]>;
  getShiftsByDateRange(ownerAccountId: number | undefined, from: string, to: string): Promise<Shift[]>;
  getShift(id: number, ownerAccountId: number): Promise<Shift | undefined>;
  getShiftsByEmployee(employeeId: number): Promise<Shift[]>;
  getShiftsByEmployeeAndDate(employeeId: number, date: string): Promise<Shift[]>;
  getShiftsByEmployeeAndDateRange(employeeId: number, from: string, to: string): Promise<Shift[]>;
  createShift(data: InsertShift): Promise<Shift>;
  updateShift(id: number, data: Partial<InsertShift>, ownerAccountId: number): Promise<Shift | undefined>;
  deleteShift(id: number, ownerAccountId: number): Promise<Shift | undefined>;
  updateShiftRolesForEmployee(employeeId: number, role: string, color: string): Promise<void>;

  getAccounts(): Promise<Account[]>;
  getAccount(id: number): Promise<Account | undefined>;
  getAccountByUsername(username: string): Promise<Account | undefined>;
  getAccountByEmail(email: string): Promise<Account | undefined>;
  createAccount(data: InsertAccount): Promise<Account>;
  hasAnyManagers(): Promise<boolean>;

  createAccessCode(code: string, employeeId: number, createdBy: number, expiresAt: Date): Promise<AccessCode>;
  getAccessCodeByCode(code: string): Promise<AccessCode | undefined>;
  getAccessCodesByEmployee(employeeId: number): Promise<AccessCode[]>;
  markAccessCodeUsed(id: number): Promise<void>;
  expireAccessCodesForEmployee(employeeId: number): Promise<void>;

  createTimeEntry(employeeId: number, type: string, date: string, notes?: string | null): Promise<TimeEntry>;
  createTimeEntryManual(employeeId: number, type: string, date: string, timestamp: Date, role?: string | null, notes?: string | null, isUnpaid?: boolean, source?: string): Promise<TimeEntry>;
  createTimeEntryManualForOwner(ownerAccountId: number, employeeId: number, type: string, date: string, timestamp: Date, role?: string | null, notes?: string | null, isUnpaid?: boolean): Promise<TimeEntry | undefined>;
  getTimeEntriesByEmployeeAndDate(employeeId: number, date: string): Promise<TimeEntry[]>;
  getTimeEntriesByDate(date: string, ownerAccountId?: number): Promise<TimeEntry[]>;
  getTimeEntriesByDateRange(ownerAccountId: number | undefined, from: string, to: string, employeeId?: number): Promise<TimeEntry[]>;
  getAllTimeEntries(ownerAccountId?: number): Promise<TimeEntry[]>;
  getOpenSessionDate(employeeId: number): Promise<string | null>;
  getOpenSessionEntries(ownerAccountId: number): Promise<TimeEntry[]>;
  updateTimeEntry(id: number, data: Partial<TimeEntry>, ownerAccountId?: number): Promise<TimeEntry | undefined>;
  deleteTimeEntry(id: number): Promise<void>;
  deleteTimeEntryForOwner(id: number, ownerAccountId: number): Promise<TimeEntry | undefined>;
  deleteTimeEntriesByEmployeeAndDate(employeeId: number, date: string): Promise<void>;
  deleteTimeEntriesByEmployeeAndDateForOwner(employeeId: number, date: string, ownerAccountId: number): Promise<TimeEntry[]>;
  batchDeleteTimeEntriesByIds(ids: number[], ownerAccountId: number): Promise<TimeEntry[]>;
  batchCreateTimeEntries(entries: Array<{ employeeId: number; type: string; date: string; timestamp: Date; role?: string | null; notes?: string | null; isUnpaid?: boolean }>): Promise<void>;
  getEmployeeIdsByOwner(ownerAccountId: number): Promise<number[]>;

  getCustomRoles(ownerAccountId: number): Promise<CustomRole[]>;
  createCustomRole(ownerAccountId: number, name: string): Promise<CustomRole>;
  updateCustomRole(id: number, ownerAccountId: number, name: string, color?: string): Promise<CustomRole | undefined>;
  updateEmployeeColorsByRole(roleName: string, color: string, ownerAccountId: number): Promise<void>;
  deleteCustomRole(id: number, ownerAccountId: number): Promise<void>;

  getBreakPolicy(accountId: number): Promise<{ paidBreakMinutes: number | null; maxBreakMinutes: number | null }>;
  updateBreakPolicy(accountId: number, paidBreakMinutes: number | null, maxBreakMinutes: number | null): Promise<void>;

  createFeedback(accountId: number, message: string): Promise<Feedback>;
  getFeedbackCount24h(accountId: number): Promise<number>;
  getAllFeedback(): Promise<(Feedback & { username: string; email: string | null })[]>;

  deleteAccount(id: number): Promise<void>;

  createEmailVerification(email: string, code: string, type: string, accountData?: unknown, accountId?: number): Promise<EmailVerification>;
  getEmailVerification(email: string, code: string, type: string): Promise<EmailVerification | undefined>;
  markEmailVerificationUsed(id: number): Promise<void>;
  invalidatePendingVerifications(email: string, type: string): Promise<void>;
  updateAccountPassword(id: number, passwordHash: string): Promise<void>;
  updateAccountEmail(id: number, email: string): Promise<void>;
  updateAccount(id: number, data: Partial<Account>): Promise<Account | undefined>;

  createApprovalRequest(data: { employeeId: number; ownerAccountId: number; type: string; requestData?: string; entryDate?: string }): Promise<ApprovalRequest>;
  getApprovalRequestsByOwner(ownerAccountId: number, status?: string): Promise<ApprovalRequest[]>;
  getApprovalRequestsByEmployeeAndDate(employeeId: number, entryDate: string): Promise<ApprovalRequest[]>;
  updateApprovalRequest(id: number, data: Partial<ApprovalRequest>, ownerAccountId?: number): Promise<ApprovalRequest | undefined>;

  createNotification(data: { accountId: number; type: string; title: string; message: string; data?: string }): Promise<Notification>;
  getNotificationsByAccount(accountId: number, limit?: number, unread?: boolean): Promise<Notification[]>;
  getUnreadNotificationCount(accountId: number): Promise<number>;
  markNotificationRead(id: number, accountId: number): Promise<void>;
  markAllNotificationsRead(accountId: number): Promise<void>;

  getNotificationSettings(accountId: number): Promise<{ notifyLate: boolean; notifyEarlyClockOut: boolean; notifyNotes: boolean; notifyApprovals: boolean; lateThresholdMinutes: number; earlyClockOutThresholdMinutes: number; timezone: string }>;
  updateNotificationSettings(accountId: number, settings: { notifyLate?: boolean; notifyEarlyClockOut?: boolean; notifyNotes?: boolean; notifyApprovals?: boolean; lateThresholdMinutes?: number; earlyClockOutThresholdMinutes?: number; timezone?: string }): Promise<void>;

  createTimesheetBackup(ownerAccountId: number, label: string): Promise<TimesheetBackup>;
  getTimesheetBackups(ownerAccountId: number): Promise<Omit<TimesheetBackup, "snapshot">[]>;
  restoreTimesheetBackup(id: number, ownerAccountId: number): Promise<number>;
  deleteTimesheetBackup(id: number, ownerAccountId: number): Promise<void>;

  getLastClockOutForEmployee(employeeId: number): Promise<TimeEntry | null>;
  getAllAccounts(): Promise<AccountSummaryRow[]>;

  getKioskDevices(ownerAccountId: number): Promise<KioskDevice[]>;
  touchKioskDevice(id: number, ownerAccountId: number, deviceId: string, name: string): Promise<KioskDevice | undefined>;
  updateKioskDeviceLock(id: number, ownerAccountId: number, isLocked: boolean): Promise<KioskDevice | undefined>;
  deleteKioskDevice(id: number, ownerAccountId: number): Promise<void>;
  getKioskDeviceStatus(ownerAccountId: number, deviceId: string): Promise<KioskDeviceStatus | null>;
  renameKioskDevice(id: number, ownerAccountId: number, deviceName: string): Promise<KioskDevice | undefined>;
}

export class DatabaseStorage implements IStorage {
  // A retriable clock action uses one connection for its receipt, entries and alerts.
  readonly connection: pg.Pool | pg.PoolClient;
  private readonly clockDb: Omit<typeof db, "$client">;

  constructor(client?: pg.PoolClient) {
    this.connection = client ?? pool;
    this.clockDb = client ? drizzle(client) : db;
  }

  async getEmployees(ownerAccountId?: number): Promise<Employee[]> {
    if (ownerAccountId) {
      const result = await pool.query(
        `SELECT id, name, email, phone, role, department, color, status, avatar_initials as "avatarInitials", 
                account_id as "accountId", owner_account_id as "ownerAccountId", access_code as "accessCode",
                paid_break_minutes as "paidBreakMinutes", max_break_minutes as "maxBreakMinutes",
                hourly_rate as "hourlyRate", tier_enabled as "tierEnabled",
                tier_hours_threshold as "tierHoursThreshold", tier_overtime_rate as "tierOvertimeRate",
                special_day_enabled as "specialDayEnabled", special_day_of_week as "specialDayOfWeek",
                special_day_rate as "specialDayRate", custom_pay_days as "customPayDays",
                hidden_from_steepin as "hiddenFromSteepin", schedule_position as "schedulePosition",
                subscription_pending_since as "subscriptionPendingSince",
                archived_at as "archivedAt",
                created_at as "createdAt"
         FROM employees 
         WHERE owner_account_id = $1
         ORDER BY name ASC, id ASC`,
        [ownerAccountId]
      );
      return result.rows;
    }
    const result = await pool.query(
      `SELECT id, name, email, phone, role, department, color, status, avatar_initials as "avatarInitials", 
              account_id as "accountId", owner_account_id as "ownerAccountId", access_code as "accessCode",
              paid_break_minutes as "paidBreakMinutes", max_break_minutes as "maxBreakMinutes",
              hourly_rate as "hourlyRate", tier_enabled as "tierEnabled",
              tier_hours_threshold as "tierHoursThreshold", tier_overtime_rate as "tierOvertimeRate",
              special_day_enabled as "specialDayEnabled", special_day_of_week as "specialDayOfWeek",
              special_day_rate as "specialDayRate", custom_pay_days as "customPayDays",
              hidden_from_steepin as "hiddenFromSteepin", schedule_position as "schedulePosition",
              subscription_pending_since as "subscriptionPendingSince",
              archived_at as "archivedAt",
              created_at as "createdAt"
       FROM employees 
       ORDER BY name ASC`
    );
    return result.rows;
  }

  async setScheduleOrder(ownerAccountId: number, { expectedIds, employeeIds }: ScheduleOrderChange) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Serialize saves for this account and reject drafts based on a stale roster.
      await client.query("SELECT id FROM accounts WHERE id = $1 FOR UPDATE", [ownerAccountId]);
      const current = await client.query<{ id: number }>(
        `SELECT id FROM employees
         WHERE owner_account_id = $1 AND status = 'active' AND hidden_from_steepin IS NOT TRUE
         ORDER BY schedule_position ASC NULLS LAST, name ASC, id ASC FOR UPDATE`,
        [ownerAccountId],
      );
      if (!sameOrder(current.rows.map(row => row.id), expectedIds)) {
        await client.query("ROLLBACK");
        return false;
      }

      await client.query(
        `UPDATE employees e
         SET schedule_position = CASE WHEN $3::boolean THEN NULL ELSE ordered.position::int END
         FROM unnest($2::int[]) WITH ORDINALITY AS ordered(employee_id, position)
         WHERE e.owner_account_id = $1 AND e.id = ordered.employee_id
           AND e.status = 'active' AND e.hidden_from_steepin IS NOT TRUE`,
        [ownerAccountId, employeeIds ?? expectedIds, employeeIds === null],
      );
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async getEmployee(id: number): Promise<Employee | undefined> {
    const [emp] = await db.select().from(employees).where(eq(employees.id, id));
    return emp;
  }

  async createEmployee(data: EmployeeWriteData): Promise<Employee> {
    const accessCode = data.accessCode || randomInt(1000, 10000).toString();
    const [emp] = await db.insert(employees).values({ ...data, accessCode }).returning();
    return emp;
  }

  async updateEmployee(id: number, data: Partial<EmployeeWriteData>): Promise<Employee | undefined> {
    const [emp] = await db.update(employees).set(data).where(eq(employees.id, id)).returning();
    return emp;
  }

  async deleteEmployee(id: number): Promise<void> {
    await db.delete(employees).where(eq(employees.id, id));
  }

  async getEmployeeIdsByOwner(ownerAccountId: number): Promise<number[]> {
    const rows = await this.clockDb.select({ id: employees.id }).from(employees).where(eq(employees.ownerAccountId, ownerAccountId));
    return rows.map(r => r.id);
  }

  async getShifts(ownerAccountId?: number): Promise<Shift[]> {
    if (ownerAccountId) {
      const result = await pool.query(
        `SELECT s.id, s.employee_id as "employeeId", s.date::text as date,
                s.start_time as "startTime", s.end_time as "endTime",
                s.status, s.notes, s.color, s.role
         FROM shifts s
         JOIN employees e ON e.id = s.employee_id
         WHERE e.owner_account_id = $1
         ORDER BY s.date ASC, s.start_time ASC`,
        [ownerAccountId],
      );
      return result.rows;
    }
    return db.select().from(shifts);
  }

  async getShiftsByDateRange(ownerAccountId: number | undefined, from: string, to: string): Promise<Shift[]> {
    if (ownerAccountId) {
      const result = await pool.query(
        `SELECT s.id, s.employee_id as "employeeId", s.date::text as date,
                s.start_time as "startTime", s.end_time as "endTime",
                s.status, s.notes, s.color, s.role
         FROM shifts s
         JOIN employees e ON e.id = s.employee_id
         WHERE e.owner_account_id = $1
           AND s.date >= $2
           AND s.date <= $3
         ORDER BY s.date ASC, s.start_time ASC`,
        [ownerAccountId, from, to],
      );
      return result.rows;
    }
    return db.select().from(shifts).where(
      and(gte(shifts.date, from), lte(shifts.date, to))
    ).orderBy(asc(shifts.date), asc(shifts.startTime));
  }

  private ownedShift(id: number, ownerAccountId: number) {
    const roster = db.select({ id: employees.id }).from(employees).where(eq(employees.ownerAccountId, ownerAccountId));
    return and(eq(shifts.id, id), inArray(shifts.employeeId, roster));
  }

  async getShift(id: number, ownerAccountId: number): Promise<Shift | undefined> {
    const [shift] = await db.select().from(shifts).where(this.ownedShift(id, ownerAccountId));
    return shift;
  }

  async getShiftsByEmployee(employeeId: number): Promise<Shift[]> {
    return db.select().from(shifts).where(eq(shifts.employeeId, employeeId));
  }

  async getShiftsByEmployeeAndDate(employeeId: number, date: string): Promise<Shift[]> {
    return this.clockDb.select().from(shifts).where(
      and(eq(shifts.employeeId, employeeId), eq(shifts.date, date))
    );
  }

  async getShiftsByEmployeeAndDateRange(employeeId: number, from: string, to: string): Promise<Shift[]> {
    return this.clockDb.select().from(shifts).where(
      and(eq(shifts.employeeId, employeeId), gte(shifts.date, from), lte(shifts.date, to))
    ).orderBy(asc(shifts.date), asc(shifts.startTime));
  }

  async updateEmployeeColorsByRole(roleName: string, color: string, ownerAccountId: number): Promise<void> {
    await pool.query(
      "UPDATE employees SET color = $1 WHERE role = $2 AND owner_account_id = $3",
      [color, roleName, ownerAccountId]
    );
  }

  async updateShiftRolesForEmployee(employeeId: number, role: string, color: string): Promise<void> {
    await pool.query(
      "UPDATE shifts SET role = $1, color = $2 WHERE employee_id = $3",
      [role, color, employeeId]
    );
  }

  async createShift(data: InsertShift): Promise<Shift> {
    const [shift] = await db.insert(shifts).values(data).returning();
    return shift;
  }

  async updateShift(id: number, data: Partial<InsertShift>, ownerAccountId: number): Promise<Shift | undefined> {
    const [shift] = await db.update(shifts).set(data).where(this.ownedShift(id, ownerAccountId)).returning();
    return shift;
  }

  async deleteShift(id: number, ownerAccountId: number): Promise<Shift | undefined> {
    const [shift] = await db.delete(shifts).where(this.ownedShift(id, ownerAccountId)).returning();
    return shift;
  }

  async getAccounts(): Promise<Account[]> {
    return db.select().from(accounts);
  }

  async getAccount(id: number): Promise<Account | undefined> {
    const [acc] = await this.clockDb.select().from(accounts).where(eq(accounts.id, id));
    return acc;
  }

  async getAccountByUsername(username: string): Promise<Account | undefined> {
    const [acc] = await db.select().from(accounts).where(eq(accounts.username, username));
    return acc;
  }

  async getAccountByEmail(email: string): Promise<Account | undefined> {
    const [acc] = await db.select().from(accounts).where(eq(accounts.email, email));
    return acc;
  }

  async createAccount(data: InsertAccount): Promise<Account> {
    const [acc] = await db.insert(accounts).values(data as AccountInsertRow).returning();
    return acc;
  }

  async hasAnyManagers(): Promise<boolean> {
    const rows = await db.select().from(accounts);
    return rows.length > 0;
  }

  async createAccessCode(code: string, employeeId: number, createdBy: number, expiresAt: Date): Promise<AccessCode> {
    const [ac] = await db.insert(accessCodes).values({
      code,
      employeeId,
      createdBy,
      expiresAt,
      used: false,
    }).returning();
    return ac;
  }

  async getAccessCodeByCode(code: string): Promise<AccessCode | undefined> {
    const [ac] = await db.select().from(accessCodes).where(eq(accessCodes.code, code));
    return ac;
  }

  async getAccessCodesByEmployee(employeeId: number): Promise<AccessCode[]> {
    return db.select().from(accessCodes)
      .where(eq(accessCodes.employeeId, employeeId))
      .orderBy(desc(accessCodes.createdAt));
  }

  async markAccessCodeUsed(id: number): Promise<void> {
    await db.update(accessCodes).set({ used: true }).where(eq(accessCodes.id, id));
  }

  async expireAccessCodesForEmployee(employeeId: number): Promise<void> {
    await db.update(accessCodes)
      .set({ expiresAt: new Date() })
      .where(and(
        eq(accessCodes.employeeId, employeeId),
        gt(accessCodes.expiresAt, new Date()),
      ));
  }

  async createTimeEntry(employeeId: number, type: string, date: string, notes?: string | null): Promise<TimeEntry> {
    const [entry] = await this.clockDb.insert(timeEntries).values({
      employeeId,
      type,
      date,
      timestamp: new Date(),
      source: "employee",
      ...(notes ? { notes } : {}),
    }).returning();
    return entry;
  }

  async createTimeEntryManual(employeeId: number, type: string, date: string, timestamp: Date, role?: string | null, notes?: string | null, isUnpaid?: boolean, source?: string): Promise<TimeEntry> {
    const [entry] = await this.clockDb.insert(timeEntries).values({
      employeeId,
      type,
      date,
      timestamp,
      source: source || "manager",
      ...(role ? { role } : {}),
      ...(notes ? { notes } : {}),
      ...(isUnpaid ? { isUnpaid: true } : {}),
    }).returning();
    return entry;
  }

  async createTimeEntryManualForOwner(ownerAccountId: number, employeeId: number, type: string, date: string, timestamp: Date, role?: string | null, notes?: string | null, isUnpaid?: boolean): Promise<TimeEntry | undefined> {
    const result = await pool.query<TimeEntryRow>(
      `INSERT INTO time_entries (employee_id, type, timestamp, entry_date, role, notes, is_unpaid, source)
       SELECT $1, $2, $3, $4, $5, $6, $7, 'manager'
       WHERE EXISTS (
         SELECT 1 FROM employees WHERE id = $1 AND owner_account_id = $8
       )
       RETURNING id, employee_id, type, timestamp, entry_date::text, role, notes, is_unpaid, source`,
      [employeeId, type, timestamp, date, role ?? null, notes ?? null, isUnpaid ?? false, ownerAccountId]
    );
    return result.rows[0] ? mapTimeEntryRow(result.rows[0]) : undefined;
  }

  async getTimeEntriesByEmployeeAndDate(employeeId: number, date: string): Promise<TimeEntry[]> {
    const result = await this.connection.query<TimeEntryRow>(
      "SELECT id, employee_id, type, timestamp, entry_date::text, role, notes, is_unpaid, source FROM time_entries WHERE employee_id = $1 AND entry_date = $2 ORDER BY timestamp",
      [employeeId, date]
    );
    return result.rows.map(mapTimeEntryRow);
  }

  async getTimeEntriesByDate(date: string, ownerAccountId?: number): Promise<TimeEntry[]> {
    if (ownerAccountId) {
      const result = await pool.query<TimeEntryRow>(
        `SELECT t.id, t.employee_id, t.type, t.timestamp, t.entry_date::text, t.role, t.notes, t.is_unpaid, t.source
         FROM time_entries t
         JOIN employees e ON e.id = t.employee_id
         WHERE t.entry_date = $1
           AND e.owner_account_id = $2
         ORDER BY t.timestamp`,
        [date, ownerAccountId]
      );
      return result.rows.map(mapTimeEntryRow);
    }
    const result = await pool.query<TimeEntryRow>(
      "SELECT id, employee_id, type, timestamp, entry_date::text, role, notes, is_unpaid, source FROM time_entries WHERE entry_date = $1 ORDER BY timestamp",
      [date]
    );
    return result.rows.map(mapTimeEntryRow);
  }

  async getTimeEntriesByDateRange(ownerAccountId: number | undefined, from: string, to: string, employeeId?: number): Promise<TimeEntry[]> {
    const params: unknown[] = [from, to];
    const clauses = ["entry_date >= $1", "entry_date <= $2"];

    if (employeeId) {
      params.push(employeeId);
      clauses.push(`employee_id = $${params.length}`);
    }

    if (ownerAccountId) {
      params.push(ownerAccountId);
      clauses.push(`employee_id IN (SELECT id FROM employees WHERE owner_account_id = $${params.length})`);
    }

    const result = await pool.query<TimeEntryRow>(
      `SELECT id, employee_id, type, timestamp, entry_date::text, role, notes, is_unpaid, source
       FROM time_entries
       WHERE ${clauses.join(" AND ")}
       ORDER BY timestamp`,
      params
    );
    return result.rows.map(mapTimeEntryRow);
  }

  async getAllTimeEntries(ownerAccountId?: number): Promise<TimeEntry[]> {
    if (ownerAccountId) {
      const result = await pool.query<TimeEntryRow>(
        `SELECT t.id, t.employee_id, t.type, t.timestamp, t.entry_date::text, t.role, t.notes, t.is_unpaid, t.source
         FROM time_entries t
         JOIN employees e ON e.id = t.employee_id
         WHERE e.owner_account_id = $1
         ORDER BY t.timestamp`,
        [ownerAccountId]
      );
      return result.rows.map(mapTimeEntryRow);
    }
    const result = await pool.query<TimeEntryRow>("SELECT id, employee_id, type, timestamp, entry_date::text, role, notes, is_unpaid, source FROM time_entries ORDER BY timestamp");
    return result.rows.map(mapTimeEntryRow);
  }

  async getOpenSessionDate(employeeId: number): Promise<string | null> {
    // 48h window kept intentionally tight: this probe runs on every
    // /api/steepin/entries/:employeeId hit (twice — once inside
    // autoCloseStaleSession and once here), and is fanned out across every
    // employee on the kiosk roster on mount + prefetch. Widening it visibly
    // slowed the kiosk on rosters of ~13+ employees. Auto-close handles the
    // long-stuck-session case at session creation time, so this window only
    // needs to cover normal overnight shifts.
    const result = await this.connection.query<OpenSessionEntryProbeRow>(
      `SELECT type, entry_date::text as date, timestamp
       FROM time_entries
       WHERE employee_id = $1
         AND timestamp > NOW() - INTERVAL '48 hours'
         AND type IN ('clock-in', 'clock-out', 'break-start', 'break-end')
       ORDER BY timestamp ASC`,
      [employeeId]
    );
    return getOpenSessionDateFromEntries(result.rows);
  }

  async getOpenSessionEntries(ownerAccountId: number): Promise<TimeEntry[]> {
    const result = await pool.query<TimeEntryRow>(
      `WITH owner_employees AS (
         SELECT id FROM employees WHERE owner_account_id = $1
       ),
       open_dates AS (
         SELECT DISTINCT ON (t2.employee_id) t2.employee_id, t2.entry_date
         FROM time_entries t2
         JOIN owner_employees oe ON oe.id = t2.employee_id
         WHERE t2.type = 'clock-in'
           AND t2.timestamp > NOW() - INTERVAL '24 hours'
           AND NOT EXISTS (
             SELECT 1 FROM time_entries t3
             WHERE t3.employee_id = t2.employee_id
               AND t3.entry_date = t2.entry_date
               AND t3.type = 'clock-out'
               AND t3.timestamp > t2.timestamp
           )
         ORDER BY t2.employee_id, t2.entry_date DESC, t2.timestamp DESC
       )
       SELECT t.id, t.employee_id, t.type, t.timestamp, t.entry_date::text, t.role, t.notes, t.is_unpaid, t.source
       FROM time_entries t
       JOIN open_dates od ON od.employee_id = t.employee_id AND od.entry_date = t.entry_date
       ORDER BY t.timestamp`,
      [ownerAccountId]
    );
    return result.rows.map(mapTimeEntryRow);
  }

  async updateTimeEntry(id: number, data: Partial<TimeEntry>, ownerAccountId?: number): Promise<TimeEntry | undefined> {
    const columnMap: Partial<Record<keyof TimeEntry, string>> = {
      type: "type",
      timestamp: "timestamp",
      role: "role",
      notes: "notes",
      isUnpaid: "is_unpaid",
      source: "source",
    };
    const sets: string[] = [];
    const params: unknown[] = [];

    (Object.keys(columnMap) as Array<keyof TimeEntry>).forEach((key) => {
      if (data[key] !== undefined) {
        params.push(data[key]);
        sets.push(`${columnMap[key]} = $${params.length}`);
      }
    });

    if (sets.length === 0) return undefined;

    params.push(id);
    const idParam = params.length;
    let ownerClause = "";
    if (ownerAccountId) {
      params.push(ownerAccountId);
      ownerClause = ` AND employee_id IN (SELECT id FROM employees WHERE owner_account_id = $${params.length})`;
    }

    const result = await pool.query<TimeEntryRow>(
      `UPDATE time_entries
       SET ${sets.join(", ")}
       WHERE id = $${idParam}${ownerClause}
       RETURNING id, employee_id, type, timestamp, entry_date::text, role, notes, is_unpaid, source`,
      params
    );
    return result.rows[0] ? mapTimeEntryRow(result.rows[0]) : undefined;
  }

  async deleteTimeEntry(id: number): Promise<void> {
    await this.clockDb.delete(timeEntries).where(eq(timeEntries.id, id));
  }

  async deleteTimeEntryForOwner(id: number, ownerAccountId: number): Promise<TimeEntry | undefined> {
    const result = await pool.query<TimeEntryRow>(
      `DELETE FROM time_entries
       WHERE id = $1
         AND employee_id IN (SELECT id FROM employees WHERE owner_account_id = $2)
       RETURNING id, employee_id, type, timestamp, entry_date::text, role, notes, is_unpaid, source`,
      [id, ownerAccountId]
    );
    return result.rows[0] ? mapTimeEntryRow(result.rows[0]) : undefined;
  }

  async deleteTimeEntriesByEmployeeAndDate(employeeId: number, date: string): Promise<void> {
    await pool.query(
      "DELETE FROM time_entries WHERE employee_id = $1 AND entry_date = $2",
      [employeeId, date]
    );
  }

  async deleteTimeEntriesByEmployeeAndDateForOwner(employeeId: number, date: string, ownerAccountId: number): Promise<TimeEntry[]> {
    const result = await pool.query<TimeEntryRow>(
      `DELETE FROM time_entries
       WHERE employee_id = $1
         AND entry_date = $2
         AND employee_id IN (SELECT id FROM employees WHERE owner_account_id = $3)
       RETURNING id, employee_id, type, timestamp, entry_date::text, role, notes, is_unpaid, source`,
      [employeeId, date, ownerAccountId]
    );
    return result.rows.map(mapTimeEntryRow);
  }

  async batchDeleteTimeEntriesByIds(ids: number[], ownerAccountId: number): Promise<TimeEntry[]> {
    if (ids.length === 0) return [];
    const result = await pool.query<TimeEntryRow>(
      `DELETE FROM time_entries
       WHERE id = ANY($1)
         AND employee_id IN (SELECT id FROM employees WHERE owner_account_id = $2)
       RETURNING id, employee_id, type, timestamp, entry_date::text, role, notes, is_unpaid, source`,
      [ids, ownerAccountId]
    );
    return result.rows.map(mapTimeEntryRow);
  }

  async batchCreateTimeEntries(entries: Array<{ employeeId: number; type: string; date: string; timestamp: Date; role?: string | null; notes?: string | null; isUnpaid?: boolean }>): Promise<void> {
    if (entries.length === 0) return;
    const CHUNK = 200;
    for (let i = 0; i < entries.length; i += CHUNK) {
      const chunk = entries.slice(i, i + CHUNK);
      const values = chunk.map((_, j) => {
        const b = j * 8;
        return `($${b+1}, $${b+2}, $${b+3}, $${b+4}, $${b+5}, $${b+6}, $${b+7}, $${b+8})`;
      }).join(", ");
      const params = chunk.flatMap(e => [
        e.employeeId, e.type, e.timestamp, e.date,
        e.role ?? null, e.notes ?? null, e.isUnpaid ?? false, "manager"
      ]);
      await this.connection.query(
        `INSERT INTO time_entries (employee_id, type, timestamp, entry_date, role, notes, is_unpaid, source) VALUES ${values}`,
        params
      );
    }
  }

  async getCustomRoles(ownerAccountId: number): Promise<CustomRole[]> {
    const res = await pool.query(
      "SELECT * FROM custom_roles WHERE owner_account_id = $1 ORDER BY id ASC",
      [ownerAccountId]
    );
    return res.rows;
  }

  async createCustomRole(ownerAccountId: number, name: string, color?: string): Promise<CustomRole> {
    const res = await pool.query(
      "INSERT INTO custom_roles (name, color, owner_account_id) VALUES ($1, $2, $3) RETURNING *",
      [name, color || "#8B9E8B", ownerAccountId]
    );
    return res.rows[0];
  }

  async updateCustomRole(id: number, ownerAccountId: number, name: string, color?: string): Promise<CustomRole | undefined> {
    const res = await pool.query(
      "UPDATE custom_roles SET name = $1, color = $2 WHERE id = $3 AND owner_account_id = $4 RETURNING *",
      [name, color || "#8B9E8B", id, ownerAccountId]
    );
    return res.rows[0];
  }

  async deleteCustomRole(id: number, ownerAccountId: number): Promise<void> {
    await db.delete(customRoles).where(and(eq(customRoles.id, id), eq(customRoles.ownerAccountId, ownerAccountId)));
  }

  async getBreakPolicy(accountId: number): Promise<{ paidBreakMinutes: number | null; maxBreakMinutes: number | null }> {
    const res = await pool.query("SELECT paid_break_minutes, max_break_minutes FROM accounts WHERE id = $1", [accountId]);
    const row = res.rows[0];
    if (!row) return { paidBreakMinutes: null, maxBreakMinutes: null };
    return { paidBreakMinutes: row.paid_break_minutes, maxBreakMinutes: row.max_break_minutes };
  }

  async updateBreakPolicy(accountId: number, paidBreakMinutes: number | null, maxBreakMinutes: number | null): Promise<void> {
    await pool.query(
      "UPDATE accounts SET paid_break_minutes = $1, max_break_minutes = $2 WHERE id = $3",
      [paidBreakMinutes, maxBreakMinutes, accountId]
    );
  }

  async updateEmployeeBreakPolicy(employeeId: number, ownerAccountId: number, paidBreakMinutes: number | null, maxBreakMinutes: number | null): Promise<Employee | null> {
    const res = await pool.query(
      "UPDATE employees SET paid_break_minutes = $1, max_break_minutes = $2 WHERE id = $3 AND owner_account_id = $4 RETURNING *",
      [paidBreakMinutes, maxBreakMinutes, employeeId, ownerAccountId]
    );
    return res.rows[0] ?? null;
  }

  async createFeedback(accountId: number, message: string): Promise<Feedback> {
    const [entry] = await db.insert(feedback).values({ accountId, message }).returning();
    return entry;
  }

  async getFeedbackCount24h(accountId: number): Promise<number> {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const res = await pool.query(
      "SELECT COUNT(*) FROM feedback WHERE account_id = $1 AND created_at >= $2",
      [accountId, since]
    );
    return parseInt(res.rows[0].count, 10);
  }

  async deleteAccount(id: number): Promise<void> {
    const empIds = await this.getEmployeeIdsByOwner(id);
    if (empIds.length > 0) {
      await db.delete(employees).where(inArray(employees.id, empIds));
    }
    await pool.query("DELETE FROM custom_roles WHERE owner_account_id = $1", [id]);
    await db.delete(accounts).where(eq(accounts.id, id));
  }

  async createEmailVerification(email: string, code: string, type: string, accountData?: unknown, accountId?: number): Promise<EmailVerification> {
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const res = await pool.query(
      `INSERT INTO email_verifications (email, code, type, account_data, account_id, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [email, code, type, accountData ? JSON.stringify(accountData) : null, accountId || null, expiresAt]
    );
    return res.rows[0];
  }

  async getEmailVerification(email: string, code: string, type: string): Promise<EmailVerification | undefined> {
    const res = await pool.query(
      `SELECT * FROM email_verifications
       WHERE email = $1 AND code = $2 AND type = $3 AND used = false AND expires_at > NOW()
       ORDER BY created_at DESC LIMIT 1`,
      [email, code, type]
    );
    return res.rows[0];
  }

  async markEmailVerificationUsed(id: number): Promise<void> {
    await pool.query("UPDATE email_verifications SET used = true WHERE id = $1", [id]);
  }

  async invalidatePendingVerifications(email: string, type: string): Promise<void> {
    await pool.query(
      "UPDATE email_verifications SET used = true WHERE email = $1 AND type = $2 AND used = false",
      [email, type]
    );
  }

  async updateAccountPassword(id: number, passwordHash: string): Promise<void> {
    await pool.query("UPDATE accounts SET password = $1 WHERE id = $2", [passwordHash, id]);
  }

  async updateAccountEmail(id: number, email: string): Promise<void> {
    await pool.query("UPDATE accounts SET email = $1 WHERE id = $2", [email, id]);
  }

  async updateAccount(id: number, data: Partial<Account>): Promise<Account | undefined> {
    const [acc] = await db.update(accounts).set(data).where(eq(accounts.id, id)).returning();
    return acc;
  }

  async getAllFeedback(): Promise<(Feedback & { username: string; email: string | null })[]> {
    const res = await pool.query<FeedbackWithAccountRow>(
      `SELECT f.id, f.account_id, f.message, f.created_at, a.username, a.email
       FROM feedback f
       LEFT JOIN accounts a ON a.id = f.account_id
       ORDER BY f.created_at DESC`
    );
    return res.rows.map(mapFeedbackWithAccountRow);
  }

  async createApprovalRequest(data: { employeeId: number; ownerAccountId: number; type: string; requestData?: string; entryDate?: string }): Promise<ApprovalRequest> {
    const res = await pool.query(
      `INSERT INTO approval_requests (employee_id, owner_account_id, type, request_data, entry_date)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [data.employeeId, data.ownerAccountId, data.type, data.requestData || null, data.entryDate || null]
    );
    const r = res.rows[0] as ApprovalRequestRow;
    return mapApprovalRequestRow(r);
  }

  async getApprovalRequestsByOwner(ownerAccountId: number, status?: string): Promise<ApprovalRequest[]> {
    let query = "SELECT * FROM approval_requests WHERE owner_account_id = $1";
    const params: unknown[] = [ownerAccountId];
    if (status) {
      query += " AND status = $2";
      params.push(status);
    }
    query += " ORDER BY created_at DESC";
    const res = await pool.query<ApprovalRequestRow>(query, params);
    return res.rows.map(mapApprovalRequestRow);
  }

  async getApprovalRequestsByEmployeeAndDate(employeeId: number, entryDate: string): Promise<ApprovalRequest[]> {
    const res = await pool.query<ApprovalRequestRow>(
      "SELECT * FROM approval_requests WHERE employee_id = $1 AND entry_date = $2 ORDER BY created_at DESC",
      [employeeId, entryDate]
    );
    return res.rows.map(mapApprovalRequestRow);
  }

  async updateApprovalRequest(id: number, data: Partial<ApprovalRequest>, ownerAccountId?: number): Promise<ApprovalRequest | undefined> {
    const sets: string[] = [];
    const params: unknown[] = [];
    let idx = 1;
    if (data.status !== undefined) { sets.push(`status = $${idx++}`); params.push(data.status); }
    if (data.managerResponse !== undefined) { sets.push(`manager_response = $${idx++}`); params.push(data.managerResponse); }
    if (data.resolvedAt !== undefined) { sets.push(`resolved_at = $${idx++}`); params.push(data.resolvedAt); }
    if (sets.length === 0) return undefined;
    params.push(id);
    let whereClause = `WHERE id = $${idx++}`;
    if (ownerAccountId !== undefined) {
      params.push(ownerAccountId);
      whereClause += ` AND owner_account_id = $${idx}`;
    }
    const res = await pool.query<ApprovalRequestRow>(`UPDATE approval_requests SET ${sets.join(', ')} ${whereClause} RETURNING *`, params);
    if (res.rows.length === 0) return undefined;
    return mapApprovalRequestRow(res.rows[0]);
  }

  async createNotification(data: { accountId: number; type: string; title: string; message: string; data?: string }): Promise<Notification> {
    const res = await this.connection.query(
      `INSERT INTO notifications (account_id, type, title, message, data)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [data.accountId, data.type, data.title, data.message, data.data || null]
    );
    const r = res.rows[0] as NotificationRow;
    return mapNotificationRow(r);
  }

  async getNotificationsByAccount(accountId: number, limit: number = 50, unread = false): Promise<Notification[]> {
    const res = await pool.query<NotificationRow>(
      "SELECT * FROM notifications WHERE account_id = $1 AND (NOT $3 OR read = false) ORDER BY created_at DESC, id DESC LIMIT $2",
      [accountId, limit, unread]
    );
    return res.rows.map(mapNotificationRow);
  }

  async getUnreadNotificationCount(accountId: number): Promise<number> {
    const res = await pool.query(
      "SELECT COUNT(*) FROM notifications WHERE account_id = $1 AND read = false",
      [accountId]
    );
    return parseInt(res.rows[0].count, 10);
  }

  async markNotificationRead(id: number, accountId: number): Promise<void> {
    await pool.query("UPDATE notifications SET read = true WHERE id = $1 AND account_id = $2", [id, accountId]);
  }

  async markAllNotificationsRead(accountId: number): Promise<void> {
    await pool.query("UPDATE notifications SET read = true WHERE account_id = $1 AND read = false", [accountId]);
  }

  async getNotificationSettings(accountId: number): Promise<{ notifyLate: boolean; notifyEarlyClockOut: boolean; notifyNotes: boolean; notifyApprovals: boolean; lateThresholdMinutes: number; earlyClockOutThresholdMinutes: number; timezone: string }> {
    const res = await this.connection.query(
      "SELECT notify_late, notify_early_clock_out, notify_notes, notify_approvals, late_threshold_minutes, early_clock_out_threshold_minutes, timezone FROM accounts WHERE id = $1",
      [accountId]
    );
    const r = res.rows[0];
    if (!r) return { notifyLate: true, notifyEarlyClockOut: true, notifyNotes: true, notifyApprovals: true, lateThresholdMinutes: 15, earlyClockOutThresholdMinutes: 15, timezone: "UTC" };
    return {
      notifyLate: r.notify_late ?? true,
      notifyEarlyClockOut: r.notify_early_clock_out ?? true,
      notifyNotes: r.notify_notes ?? true,
      notifyApprovals: r.notify_approvals ?? true,
      lateThresholdMinutes: r.late_threshold_minutes ?? 15,
      earlyClockOutThresholdMinutes: r.early_clock_out_threshold_minutes ?? 15,
      timezone: r.timezone ?? "UTC",
    };
  }

  async updateNotificationSettings(accountId: number, settings: { notifyLate?: boolean; notifyEarlyClockOut?: boolean; notifyNotes?: boolean; notifyApprovals?: boolean; lateThresholdMinutes?: number; earlyClockOutThresholdMinutes?: number; timezone?: string }): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    let idx = 1;
    if (settings.notifyLate !== undefined) { sets.push(`notify_late = $${idx++}`); params.push(settings.notifyLate); }
    if (settings.notifyEarlyClockOut !== undefined) { sets.push(`notify_early_clock_out = $${idx++}`); params.push(settings.notifyEarlyClockOut); }
    if (settings.notifyNotes !== undefined) { sets.push(`notify_notes = $${idx++}`); params.push(settings.notifyNotes); }
    if (settings.notifyApprovals !== undefined) { sets.push(`notify_approvals = $${idx++}`); params.push(settings.notifyApprovals); }
    if (settings.lateThresholdMinutes !== undefined) { sets.push(`late_threshold_minutes = $${idx++}`); params.push(settings.lateThresholdMinutes); }
    if (settings.earlyClockOutThresholdMinutes !== undefined) { sets.push(`early_clock_out_threshold_minutes = $${idx++}`); params.push(settings.earlyClockOutThresholdMinutes); }
    if (settings.timezone !== undefined) { sets.push(`timezone = $${idx++}`); params.push(settings.timezone); }
    if (sets.length === 0) return;
    params.push(accountId);
    await pool.query(`UPDATE accounts SET ${sets.join(', ')} WHERE id = $${idx}`, params);
  }

  async getLastClockOutForEmployee(employeeId: number): Promise<TimeEntry | null> {
    const res = await this.connection.query<TimeEntryRow>(
      "SELECT id, employee_id, type, timestamp, entry_date::text, role, notes, is_unpaid, source FROM time_entries WHERE employee_id = $1 AND type = 'clock-out' ORDER BY timestamp DESC LIMIT 1",
      [employeeId]
    );
    if (res.rows.length === 0) return null;
    return mapTimeEntryRow(res.rows[0]);
  }

  async getAllAccounts(): Promise<AccountSummaryRow[]> {
    const result = await pool.query<AccountSummaryRow>(
      `SELECT id,
              username,
              agency_name as "agencyName",
              email,
              role,
              created_at as "createdAt",
              subscription_tier as "subscriptionTier",
              subscription_status as "subscriptionStatus",
              subscription_trial_ends_at as "subscriptionTrialEndsAt",
              subscription_gift_expires_at as "subscriptionGiftExpiresAt",
              subscription_updated_at as "subscriptionUpdatedAt"
       FROM accounts
       ORDER BY created_at DESC`
    );
    return result.rows;
  }

  async createTimesheetBackup(ownerAccountId: number, label: string): Promise<TimesheetBackup> {
    const empIds = await this.getEmployeeIdsByOwner(ownerAccountId);
    let entries: TimeEntryRow[] = [];
    if (empIds.length > 0) {
      const res = await this.connection.query<TimeEntryRow>(
        "SELECT id, restored_from_id, employee_id, type, timestamp, entry_date::text, role, notes, is_unpaid, source FROM time_entries WHERE employee_id = ANY($1) ORDER BY timestamp ASC",
        [empIds]
      );
      entries = res.rows;
    }
    const { rows: notes } = await this.connection.query(
      "SELECT * FROM employee_notes WHERE employee_id = ANY($1) ORDER BY id", [empIds],
    );
    const result = await this.connection.query<TimesheetBackupRow>(
      "INSERT INTO timesheet_backups (owner_account_id, label, entry_count, snapshot, notes_snapshot) VALUES ($1, $2, $3, $4, $5) RETURNING *",
      [ownerAccountId, label, entries.length, JSON.stringify(entries), JSON.stringify(notes)]
    );
    await this.connection.query(
      "DELETE FROM timesheet_backups WHERE owner_account_id = $1 AND id NOT IN (SELECT id FROM timesheet_backups WHERE owner_account_id = $1 ORDER BY created_at DESC LIMIT 10)",
      [ownerAccountId]
    );
    return mapTimesheetBackupRow(result.rows[0]);
  }

  async getTimesheetBackups(ownerAccountId: number): Promise<Omit<TimesheetBackup, "snapshot">[]> {
    const res = await pool.query<TimesheetBackupSummaryRow>(
      "SELECT id, owner_account_id, label, entry_count, created_at FROM timesheet_backups WHERE owner_account_id = $1 ORDER BY created_at DESC",
      [ownerAccountId]
    );
    return res.rows.map(mapTimesheetBackupSummaryRow);
  }

  async restoreTimesheetBackup(id: number, ownerAccountId: number): Promise<number> {
    const res = await pool.query<{ snapshot: string; notes_snapshot: string | null }>(
      "SELECT snapshot, notes_snapshot FROM timesheet_backups WHERE id = $1 AND owner_account_id = $2",
      [id, ownerAccountId]
    );
    if (res.rows.length === 0) throw new Error("Backup not found");
    const entries: TimesheetBackupEntry[] = JSON.parse(res.rows[0].snapshot);
    if (!Array.isArray(entries)) throw new Error("Invalid backup");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const employees = await client.query<{ id: number }>(
        "SELECT id FROM employees WHERE owner_account_id = $1 FOR SHARE", [ownerAccountId],
      );
      const ids = new Set(employees.rows.map(e => e.id));
      const owned = entries.filter(e => ids.has(e.employee_id));
      if (entries.length && !owned.length) throw new Error("No employees from this backup remain");
      await client.query("DELETE FROM time_entries WHERE employee_id = ANY($1)", [[...ids]]);
      for (let offset = 0; offset < owned.length; offset += 500) {
        const batch = owned.slice(offset, offset + 500);
        const params: unknown[] = [];
        const values = batch.map(e => {
          const row = [e.employee_id, e.type, e.timestamp, e.entry_date, e.role ?? null, e.notes ?? null,
            e.is_unpaid ?? false, e.source ?? "manager", e.restored_from_id ?? e.id];
          return "(" + row.map(value => "$" + params.push(value)).join(", ") + ")";
        });
        await client.query(
          `INSERT INTO time_entries (employee_id, type, timestamp, entry_date, role, notes, is_unpaid, source, restored_from_id)
           VALUES ${values.join(", ")}`, params,
        );
      }
      // Restore missing originals, never overwrite a newer resolution, or
      // erase notes submitted after this snapshot was taken.
      if (res.rows[0].notes_snapshot) {
        await client.query(`
          INSERT INTO employee_notes(employee_id, entry_key, linked_key, entry_date, timestamp, type, body, resolved, hidden)
          SELECT employee_id, entry_key, linked_key, entry_date, timestamp, type, body, resolved, hidden
          FROM jsonb_populate_recordset(NULL::employee_notes, $1::jsonb)
          WHERE employee_id = ANY($2)
          ON CONFLICT (employee_id, entry_key, type) DO UPDATE SET linked_key = EXCLUDED.linked_key
            WHERE employee_notes.linked_key <> EXCLUDED.linked_key`, [res.rows[0].notes_snapshot, [...ids]]);
      } else {
        await backfillPunchNotes(client, [...ids]);
      }
      await client.query("COMMIT");
      return owned.length;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async deleteTimesheetBackup(id: number, ownerAccountId: number): Promise<void> {
    await pool.query("DELETE FROM timesheet_backups WHERE id = $1 AND owner_account_id = $2", [id, ownerAccountId]);
  }

  async getKioskDevices(ownerAccountId: number): Promise<KioskDevice[]> {
    const res = await pool.query<KioskDevice>(
      `SELECT id, owner_account_id as "ownerAccountId", device_id as "deviceId", device_name as "deviceName", is_locked as "isLocked", last_seen as "lastSeen"
       FROM kiosk_devices WHERE owner_account_id = $1 ORDER BY last_seen DESC`,
      [ownerAccountId]
    );
    return res.rows;
  }

  async touchKioskDevice(id: number, ownerAccountId: number, deviceId: string, name: string) {
    const result = await pool.query<KioskDevice>(
      `UPDATE kiosk_devices SET device_name = $4, last_seen = NOW()
       WHERE id = $1 AND owner_account_id = $2 AND device_id = $3
       RETURNING id, owner_account_id as "ownerAccountId", device_id as "deviceId",
                 device_name as "deviceName", is_locked as "isLocked", last_seen as "lastSeen"`,
      [id, ownerAccountId, deviceId, name],
    );
    return result.rows[0];
  }

  async updateKioskDeviceLock(id: number, ownerAccountId: number, isLocked: boolean): Promise<KioskDevice | undefined> {
    const res = await pool.query<KioskDevice>(
      `UPDATE kiosk_devices SET is_locked = $1 WHERE id = $2 AND owner_account_id = $3
       RETURNING id, owner_account_id as "ownerAccountId", device_id as "deviceId", device_name as "deviceName", is_locked as "isLocked", last_seen as "lastSeen"`,
      [isLocked, id, ownerAccountId]
    );
    return res.rows[0];
  }

  async deleteKioskDevice(id: number, ownerAccountId: number): Promise<void> {
    const result = await pool.query(
      "DELETE FROM kiosk_devices WHERE id = $1 AND owner_account_id = $2 RETURNING id", [id, ownerAccountId],
    );
    if (result.rows.length) closeKioskStreams(id);
  }

  async getKioskDeviceStatus(ownerAccountId: number, deviceId: string): Promise<KioskDeviceStatus | null> {
    const [status] = await db.select({
      isLocked: kioskDevices.isLocked,
      offlineProtected: kioskDevices.offlineProtected,
      steepinThemeMode: accounts.steepinThemeMode,
      steepinDayTheme: accounts.steepinDayTheme,
      steepinNightTheme: accounts.steepinNightTheme,
      steepinDayStartHour: accounts.steepinDayStartHour,
      steepinNightStartHour: accounts.steepinNightStartHour,
    }).from(kioskDevices)
      .leftJoin(accounts, eq(accounts.id, kioskDevices.ownerAccountId))
      .where(and(eq(kioskDevices.ownerAccountId, ownerAccountId), eq(kioskDevices.deviceId, deviceId)))
      .limit(1);
    return status ?? null;
  }

  async renameKioskDevice(id: number, ownerAccountId: number, deviceName: string): Promise<KioskDevice | undefined> {
    const res = await pool.query<KioskDevice>(
      `UPDATE kiosk_devices SET device_name = $1 WHERE id = $2 AND owner_account_id = $3
       RETURNING id, owner_account_id as "ownerAccountId", device_id as "deviceId", device_name as "deviceName", is_locked as "isLocked", last_seen as "lastSeen"`,
      [deviceName, id, ownerAccountId]
    );
    return res.rows[0];
  }
}

export const storage = new DatabaseStorage();
