import { z } from "zod";
import { importTimes } from "./import-times";
import { calendarDay, gapMinutes, overlaps, scheduleWindow, type ShiftWindow } from "./shift-time";

export const providers = {
  openrouter: { name: "OpenRouter", model: "openrouter/free", keys: "https://openrouter.ai/keys" },
  openai: { name: "OpenAI", model: "gpt-4.1-mini", keys: "https://platform.openai.com/api-keys" },
  gemini: { name: "Google Gemini", model: "gemini-3.1-flash-lite", keys: "https://aistudio.google.com/apikey" },
} as const;
export type Provider = keyof typeof providers;
export const aiConfig = z.object({
  provider: z.enum(["openrouter", "openai", "gemini"]),
  model: z.string().trim().min(1).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9_./:+-]*$/),
});
export type AiSettings = { configured: boolean; provider: Provider; model: string; revision: string };
export const IMPORT_LIMIT = 250;
export const TEXT_LIMIT = 60000;
export const IMAGE_LIMIT = 6_000_000;
export const PAGE_LIMIT = 5;
export const importKind = z.enum(["schedule", "timesheets"]);
export type ImportKind = z.infer<typeof importKind>;

const shortText = z.string().trim().max(160);
const breakRow = z.object({
  start: z.string().max(10), end: z.string().max(10), isUnpaid: z.boolean(),
}).strict();
export const draftSchema = z.object({
  employeeName: shortText, date: z.string().max(24), start: z.string().max(10), end: z.string().max(10),
  role: shortText, notes: z.string().trim().max(1000), breaks: z.array(breakRow).max(12),
  warning: z.string().trim().max(300),
});
export type ImportDraft = z.infer<typeof draftSchema>;
export type ScanResult = { rows: ImportDraft[]; warnings: string[] };
const reviewed = draftSchema.omit({ employeeName: true, warning: true }).extend({
  employeeId: z.number().int().positive().max(2147483647),
}).strict();
export type ImportRow = z.infer<typeof reviewed>;
export const calendarDate = z.iso.date().refine(value => value >= "1900-01-01" && value <= "9998-12-31");
export const importBatch = z.object({
  kind: importKind, week: calendarDate, zone: z.string().min(1).max(64),
  rows: z.array(reviewed).min(1).max(IMPORT_LIMIT),
}).strict();
export type ImportBatch = z.infer<typeof importBatch>;

export function matchEmployee(name: string, roster: { id: number; name: string }[]) {
  const key = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  const matches = roster.filter(person => key(person.name) === key(name));
  return matches.length === 1 ? matches[0].id : 0;
}

const time = /^([01]\d|2[0-3]):[0-5]\d$/;
export function validateImport(batch: ImportBatch, now = Date.now()) {
  const { kind, rows, zone, week } = batch;
  const issues: Record<number, string> = {};
  const windows: ShiftWindow[] = [];
  const times: ReturnType<typeof importTimes>[] = [];
  const byPerson = new Map<number, number[]>();
  const lastDay = calendarDay(week, 6);
  rows.forEach((row, i) => {
    const { employeeId, date, start, end, breaks } = row;
    if (!employeeId) return issues[i] = "Choose an employee.";
    if (!calendarDate.safeParse(date).success) return issues[i] = "Check the date.";
    if (kind === "schedule" && (date < week || date > lastDay)) return issues[i] = "Outside the selected week.";
    if (!time.test(start) || !time.test(end) || start === end) return issues[i] = "Enter distinct start and end times.";
    const window = scheduleWindow({ date, startTime: start, endTime: end }, zone);
    if (!window) return issues[i] = "This time does not exist on that date.";
    if (kind === "timesheets") {
      if (breaks.some(b => !time.test(b.start) || !time.test(b.end))) return issues[i] = "Complete the break times.";
      try {
        const actual = importTimes({ date, clockIn: start, clockOut: end, breaks }, zone);
        if (!actual.end || actual.end.getTime() > now) return issues[i] = "Only completed shifts can be imported.";
        let previous = actual.start;
        for (const b of actual.breaks) {
          if (b.from <= previous || b.to >= actual.end) return issues[i] = "Breaks must be in order and inside the shift.";
          previous = b.to;
        }
        times[i] = actual;
      } catch (error) {
        return issues[i] = (error as Error).message;
      }
    } else if (breaks.length) return issues[i] = "Scheduled shifts cannot include recorded breaks.";
    windows[i] = window;
    const previous = byPerson.get(employeeId) ?? [];
    for (const other of previous) {
      if (overlaps(window, windows[other]) || (kind === "timesheets" && gapMinutes(window, windows[other]) === 0)) {
        issues[i] = "Duplicate or overlapping shift (row " + (other + 1) + ").";
        break;
      }
    }
    previous.push(i);
    byPerson.set(employeeId, previous);
  });
  return { issues, windows, times };
}
