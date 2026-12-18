import type { EmployeeNote, TimeEntry } from "./schema";

export type TimesheetTarget = {
  employeeId: number;
  date: string;
  entryId: number | null;
  noteId?: number;
};

export type NoteChange = { resolved: boolean } | { hidden: boolean };

export function isTimesheetAlert(type: string) {
  return ["employee-note", "employee-late", "early-clock-out", "approval-needed"].includes(type);
}

export function parseNoteChange(input: unknown): NoteChange | null {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 1) return null;
  if ("resolved" in input && typeof input.resolved === "boolean") return { resolved: input.resolved };
  if ("hidden" in input && typeof input.hidden === "boolean") return { hidden: input.hidden };
  return null;
}

export function noteActionLabel(type: string) {
  switch (type) {
    case "clock-in": return "Clock in";
    case "clock-out": return "Clock out";
    case "break-start": return "Break start";
    case "break-end": return "Break end";
    default: return "Shift";
  }
}

export function notesForPeriod(notes: EmployeeNote[], employeeId: number, from: string, to: string) {
  return notes.filter(n => n.employeeId === employeeId && n.entryDate >= from && n.entryDate <= to);
}

// Older overnight punches sometimes used the next calendar date. Use the
// normalized shift date when linked; a removed punch retains its original date.
export function alignNoteWorkdays(notes: EmployeeNote[], entries: Pick<TimeEntry, "id" | "employeeId" | "date">[]) {
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  return notes.map(note => {
    const entry = note.entryId && byId.get(note.entryId);
    if (!entry || entry.employeeId !== note.employeeId) return note;
    return { ...note, entryDate: entry.date.slice(0, 10) };
  });
}

export function parseAlertData(raw: string | null) {
  const id = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2147483647
    ? value : undefined;
  try {
    const data = JSON.parse(raw || "null");
    const employeeId = id(data?.employeeId);
    if (!employeeId) return null;
    return {
      employeeId, entryId: id(data.entryId), shiftId: id(data.shiftId), noteId: id(data.noteId),
      entryDate: typeof data.entryDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(data.entryDate)
        ? data.entryDate as string : undefined,
    };
  } catch {
    return null;
  }
}
