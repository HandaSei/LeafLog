import { sql } from "drizzle-orm";
import { pgTable, text, integer, date, time, timestamp, boolean, numeric, primaryKey, index, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import type { SubscriptionStatus, SubscriptionTierId } from "./subscription";
import { fixedSteepInThemes } from "./steepin-theme";

export const accounts = pgTable("accounts", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  username: text("username").notNull().unique(),
  password: text("password").notNull(),
  email: text("email"),
  role: text("role").notNull().default("employee"),
  employeeId: integer("employee_id"),
  agencyName: text("agency_name"),
  country: text("country"),
  paidBreakMinutes: integer("paid_break_minutes"),
  maxBreakMinutes: integer("max_break_minutes"),
  notifyLate: boolean("notify_late").default(true),
  notifyEarlyClockOut: boolean("notify_early_clock_out").default(true),
  notifyNotes: boolean("notify_notes").default(true),
  notifyApprovals: boolean("notify_approvals").default(true),
  lateThresholdMinutes: integer("late_threshold_minutes").default(15),
  earlyClockOutThresholdMinutes: integer("early_clock_out_threshold_minutes").default(15),
  steepinThemeMode: text("steepin_theme_mode").default("light"),
  steepinDayTheme: text("steepin_day_theme").default("light"),
  steepinNightTheme: text("steepin_night_theme").default("dark"),
  steepinDayStartHour: integer("steepin_day_start_hour").default(7),
  steepinNightStartHour: integer("steepin_night_start_hour").default(19),
  globalSpecialDayEnabled: boolean("global_special_day_enabled").default(false),
  globalSpecialDayOfWeek: integer("global_special_day_of_week"),
  globalSpecialDayRate: numeric("global_special_day_rate", { precision: 10, scale: 2 }),
  globalCustomPayDays: text("global_custom_pay_days"),
  roundClockTimesEnabled: boolean("round_clock_times_enabled").default(false),
  subscriptionTier: text("subscription_tier").$type<SubscriptionTierId>().default("raw"),
  subscriptionStatus: text("subscription_status").$type<SubscriptionStatus>().default("free"),
  subscriptionTrialEndsAt: timestamp("subscription_trial_ends_at"),
  subscriptionGiftExpiresAt: timestamp("subscription_gift_expires_at"),
  subscriptionUpdatedAt: timestamp("subscription_updated_at"),
  timezone: text("timezone").default("UTC"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Never include provider credentials in account, kiosk or backup payloads.
export const aiConnections = pgTable("ai_connections", {
  ownerAccountId: integer("owner_account_id").primaryKey().references(() => accounts.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  encryptedKey: text("encrypted_key").notNull(),
  revision: text("revision").notNull(),
});

export const breakPolicySchema = z.object({
  paidBreakMinutes: z.coerce.number().int().min(0).max(480).nullable(),
  maxBreakMinutes: z.coerce.number().int().min(0).max(480).nullable(),
});

export const notificationSettingsSchema = z.object({
  notifyLate: z.boolean(),
  notifyEarlyClockOut: z.boolean(),
  notifyNotes: z.boolean(),
  notifyApprovals: z.boolean(),
  lateThresholdMinutes: z.coerce.number().int().min(1).max(120),
  earlyClockOutThresholdMinutes: z.coerce.number().int().min(1).max(120),
  timezone: z.string().min(1).max(64).refine((tz) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, { message: "Invalid IANA timezone identifier" }),
});

export const employees = pgTable("employees", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  name: text("name").notNull(),
  email: text("email"),
  phone: text("phone"),
  role: text("role").default("Staff"),
  department: text("department"),
  color: text("color").notNull().default("#3B82F6"),
  status: text("status").notNull().default("active"),
  avatarInitials: text("avatar_initials"),
  accountId: integer("account_id"),
  ownerAccountId: integer("owner_account_id"),
  accessCode: text("access_code").notNull().default("0000"),
  paidBreakMinutes: integer("paid_break_minutes"),
  maxBreakMinutes: integer("max_break_minutes"),
  hourlyRate: numeric("hourly_rate", { precision: 10, scale: 2 }),
  tierEnabled: boolean("tier_enabled").default(false),
  tierHoursThreshold: integer("tier_hours_threshold"),
  tierOvertimeRate: numeric("tier_overtime_rate", { precision: 10, scale: 2 }),
  specialDayEnabled: boolean("special_day_enabled").default(false),
  specialDayOfWeek: integer("special_day_of_week"),
  specialDayRate: numeric("special_day_rate", { precision: 10, scale: 2 }),
  customPayDays: text("custom_pay_days"),
  tierThresholdOnly: boolean("tier_threshold_only").default(false),
  hiddenFromSteepin: boolean("hidden_from_steepin").default(false),
  schedulePosition: integer("schedule_position"),
  subscriptionPendingSince: timestamp("subscription_pending_since"),
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const clockRoundingSettingsSchema = z.object({
  enabled: z.boolean(),
});

export const shifts = pgTable("shifts", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  employeeId: integer("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  date: date("date").notNull(),
  startTime: time("start_time").notNull(),
  endTime: time("end_time").notNull(),
  status: text("status").notNull().default("scheduled"),
  notes: text("notes"),
  color: text("color"),
  role: text("role"),
});

export const accessCodes = pgTable("access_codes", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  code: text("code").notNull().unique(),
  employeeId: integer("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  createdBy: integer("created_by").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  used: boolean("used").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const timeEntries = pgTable("time_entries", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  employeeId: integer("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  timestamp: timestamp("timestamp").notNull().defaultNow(),
  date: date("entry_date").notNull(),
  role: text("role"),
  notes: text("notes"),
  isUnpaid: boolean("is_unpaid").notNull().default(false),
  source: text("source").notNull().default("employee"),
  restoredFromId: integer("restored_from_id"),
}, table => [
  index("time_entries_restored_idx").on(table.restoredFromId).where(sql`${table.restoredFromId} IS NOT NULL`),
]);

export const leaflogMigrations = pgTable("leaflog_migrations", {
  name: text("name").primaryKey(),
});

// The original text belongs to the employee, not to the editable punch.
// entryKey identifies the original punch even after a backup assigns new IDs.
export const employeeNotes = pgTable("employee_notes", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  employeeId: integer("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  entryKey: integer("entry_key").notNull(),
  linkedKey: integer("linked_key").notNull(),
  entryDate: date("entry_date").notNull(),
  timestamp: timestamp("timestamp").notNull(),
  type: text("type").notNull(),
  body: text("body").notNull(),
  resolved: boolean("resolved").notNull().default(false),
  hidden: boolean("hidden").notNull().default(false),
}, table => [
  uniqueIndex("employee_notes_origin_idx").on(table.employeeId, table.entryKey, table.type),
  index("employee_notes_date_idx").on(table.employeeId, table.entryDate),
]);

export const approvalRequests = pgTable("approval_requests", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  employeeId: integer("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  ownerAccountId: integer("owner_account_id").notNull(),
  type: text("type").notNull(),
  status: text("status").notNull().default("pending"),
  requestData: text("request_data"),
  managerResponse: text("manager_response"),
  entryDate: date("entry_date"),
  createdAt: timestamp("created_at").defaultNow(),
  resolvedAt: timestamp("resolved_at"),
});

export const notifications = pgTable("notifications", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  accountId: integer("account_id").notNull(),
  type: text("type").notNull(),
  title: text("title").notNull(),
  message: text("message").notNull(),
  data: text("data"),
  read: boolean("read").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const customRoles = pgTable("custom_roles", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  name: text("name").notNull(),
  color: text("color").notNull().default("#8B9E8B"),
  ownerAccountId: integer("owner_account_id").notNull(),
});

export const insertEmployeeSchema = createInsertSchema(employees, {
  name: z.string().min(1, "Full name is required"),
  email: z.string().email().optional().or(z.literal("")),
  role: z.string().optional(),
  department: z.string().optional(),
  accessCode: z.string().min(4, "Passcode must be 4–6 digits").max(6, "Passcode must be 4–6 digits").regex(/^[0-9]+$/, "Passcode must be numeric").optional(),
}).omit({
  accountId: true,
  ownerAccountId: true,
  schedulePosition: true,
  subscriptionPendingSince: true,
  archivedAt: true,
  createdAt: true,
});

export const insertShiftSchema = createInsertSchema(shifts, {
  date: z.string().min(1),
  startTime: z.string().min(1),
  endTime: z.string().min(1),
  employeeId: z.coerce.number().min(1),
});

export const steepInThemePatchSchema = z.object({
  mode: z.enum([...fixedSteepInThemes, "auto"]).optional(),
  dayTheme: z.enum(fixedSteepInThemes).optional(),
  nightTheme: z.enum(fixedSteepInThemes).optional(),
  dayStartHour: z.number().int().min(0).max(23).optional(),
  nightStartHour: z.number().int().min(0).max(23).optional(),
}).refine((patch) => Object.keys(patch).length > 0);

export const insertAccountSchema = createInsertSchema(accounts, {
  username: z.string().min(3),
  password: z.string().min(6),
  role: z.string().min(1),
}).omit({ createdAt: true });

export const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

export const registerManagerSchema = z.object({
  username: z.string().min(3, "Username must be at least 3 characters"),
  password: z.string().min(6, "Password must be at least 6 characters"),
  email: z.string().email("Valid email is required"),
  agencyName: z.string().min(1, "Agency name is required"),
  country: z.string().optional(),
  subscriptionTier: z.enum(["rinse", "first_pour", "gongfu"]).default("rinse"),
});

export const subscriptionTierSchema = z.enum(["raw", "rinse", "first_pour", "gongfu", "ceremony"]);

export const adminGiftSubscriptionSchema = z.object({
  tier: subscriptionTierSchema,
  expiresAt: z.string().trim().nullable().optional(),
});

export const emailVerifications = pgTable("email_verifications", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  email: text("email").notNull(),
  code: text("code").notNull(),
  type: text("type").notNull(),
  accountData: text("account_data").$type<string>(),
  accountId: integer("account_id"),
  expiresAt: timestamp("expires_at").notNull(),
  used: boolean("used").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export type EmailVerification = typeof emailVerifications.$inferSelect;

export const forgotPasswordSchema = z.object({
  email: z.string().email("Valid email is required"),
});

export const resetPasswordSchema = z.object({
  email: z.string().email("Valid email is required"),
  code: z.string().min(6).max(6),
  newPassword: z.string().min(6, "Password must be at least 6 characters"),
});

export const verifyEmailSchema = z.object({
  email: z.string().email(),
  code: z.string().min(6).max(6),
});

export const upgradeEmployeeSchema = z.object({
  username: z.string().min(3, "Username must be at least 3 characters"),
  password: z.string().min(6, "Password must be at least 6 characters"),
  email: z.string().email("Valid email is required"),
});

export const accessCodeLoginSchema = z.object({
  code: z.string().min(1, "Access code is required"),
});

export const registerAccountSchema = z.object({
  username: z.string().min(3, "Username must be at least 3 characters"),
  password: z.string().min(6, "Password must be at least 6 characters"),
  confirmPassword: z.string().min(1, "Please confirm your password"),
  email: z.string().email("Valid email is required"),
}).refine((data) => data.password === data.confirmPassword, {
  message: "Passwords do not match",
  path: ["confirmPassword"],
});

export const kioskDevices = pgTable("kiosk_devices", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  ownerAccountId: integer("owner_account_id").notNull(),
  deviceId: text("device_id").notNull(),
  deviceName: text("device_name").notNull().default("Unknown Device"),
  isLocked: boolean("is_locked").notNull().default(false),
  offlineProtected: boolean("offline_protected").notNull().default(false),
  restorePublicKey: text("restore_public_key"),
  lastSeen: timestamp("last_seen").defaultNow(),
});

export type KioskDevice = Omit<typeof kioskDevices.$inferSelect, "offlineProtected" | "restorePublicKey">;

export const kioskChallenges = pgTable("kiosk_challenges", {
  digest: text("digest").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const kioskActionReceipts = pgTable("kiosk_action_receipts", {
  ownerAccountId: integer("owner_account_id").notNull(),
  actionId: text("action_id").notNull(),
  employeeId: integer("employee_id").notNull(),
  actionType: text("action_type").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.ownerAccountId, table.actionId] })]);

export const timesheetBackups = pgTable("timesheet_backups", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  ownerAccountId: integer("owner_account_id").notNull(),
  label: text("label").notNull(),
  entryCount: integer("entry_count").notNull().default(0),
  snapshot: text("snapshot").notNull(),
  notesSnapshot: text("notes_snapshot"),
  createdAt: timestamp("created_at").defaultNow(),
});

export type TimesheetBackup = Omit<typeof timesheetBackups.$inferSelect, "notesSnapshot">;

export const feedback = pgTable("feedback", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  accountId: integer("account_id").notNull(),
  message: text("message").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertCustomRoleSchema = createInsertSchema(customRoles);
export const insertFeedbackSchema = createInsertSchema(feedback).omit({ createdAt: true });
export type Feedback = typeof feedback.$inferSelect;

export type Account = typeof accounts.$inferSelect;
export type InsertAccount = z.infer<typeof insertAccountSchema>;
export type Employee = typeof employees.$inferSelect;
export type InsertEmployee = z.infer<typeof insertEmployeeSchema>;
export type Shift = typeof shifts.$inferSelect;
export type InsertShift = z.infer<typeof insertShiftSchema>;
export type AccessCode = typeof accessCodes.$inferSelect;
export type TimeEntry = Omit<typeof timeEntries.$inferSelect, "restoredFromId">;
export type EmployeeNote = Omit<typeof employeeNotes.$inferSelect, "entryKey" | "linkedKey" | "timestamp"> & {
  entryId: number | null;
  timestamp: string;
};
export type CustomRole = typeof customRoles.$inferSelect;
export type ApprovalRequest = typeof approvalRequests.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
