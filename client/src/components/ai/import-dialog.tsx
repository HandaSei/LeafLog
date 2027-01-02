import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ScanText } from "lucide-react";
import { format, parseISO } from "date-fns";
import { calendarDay } from "@shared/shift-time";
import { matchEmployee, validateImport, type ImportKind, type ScanResult } from "@shared/ai-import";
import type { CustomRole, Shift } from "@shared/schema";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { refreshSchedule } from "@/lib/schedule-queries";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";
import { EmployeeFormDialog } from "@/components/employee-form-dialog";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AiConnection, useAiSettings } from "./connection";
import { ImportSource } from "./import-source";
import { RowEditor, type Person, type ReviewRow } from "./import-row";

interface Props {
  kind: ImportKind;
  week: string;
  employees: Person[];
  onClose: () => void;
}

type Check = { issues: Record<number, string>; created?: number; shifts?: Shift[] };

export default function AiImportDialog({ kind, week: selectedWeek, employees, onClose }: Props) {
  const { zone: currentZone } = useAuth();
  // A midnight rollover or background refresh must not retarget a scan in progress.
  const [{ week, zone }] = useState({ week: selectedWeek, zone: currentZone });
  const { toast } = useToast();
  const settings = useAiSettings();
  const { data: customRoles = [] } = useQuery<CustomRole[]>({ queryKey: ["/api/roles"] });
  const roles = useMemo(() => customRoles.map(r => r.name), [customRoles]);
  const roster = useMemo(() => new Map(employees.map(e => [e.id, e])), [employees]);
  const schedule = kind === "schedule";
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [checked, setChecked] = useState<Check>();
  const [busy, setBusy] = useState<"review" | "import" | null>(null);
  const [error, setError] = useState("");
  const [newEmployee, setNewEmployee] = useState<string>();
  const [onlyIssues, setOnlyIssues] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const selected = useMemo(() => rows.filter(r => r.selected), [rows]);
  const batch = useMemo(() => ({ kind, week, zone, rows: selected.map(r => r.data) }), [kind, week, zone, selected]);
  const local = useMemo(() => validateImport(batch), [batch]);
  const issues = new Map<ReviewRow, string>();
  const periods = new Map<ReviewRow, (typeof local.windows)[number]>();
  selected.forEach((row, i) => {
    periods.set(row, local.windows[i]);
    const { employeeId, role } = row.data;
    const person = roster.get(employeeId);
    const issue = local.issues[i] || checked?.issues[i] || (!person ? "Choose an active employee." :
      role && role !== person.role && !roles.includes(role) ? "Choose an existing role." : "");
    if (issue) issues.set(row, issue);
  });
  const ready = !!checked && !issues.size;
  const needsConfirmation = warnings.length > 0 ||
    selected.some((item, i) => item.source.warning || local.windows[i]?.minutes >= 16 * 60);
  const noun = schedule ? "shift" : "timesheet";
  const count = selected.length + " " + noun + (selected.length === 1 ? "" : "s");

  function edit(next: ReviewRow[]) {
    setConfirmed(false);
    setRows(next);
    setChecked(undefined);
    setError("");
    setOnlyIssues(false);
  }

  function preview(result: ScanResult) {
    setWarnings(result.warnings);
    edit(result.rows.map(source => {
      const employeeId = matchEmployee(source.employeeName, employees);
      const { date, start, end, notes, breaks } = source;
      const role = roles.find(r => r.toLowerCase() === source.role.toLowerCase()) ||
        source.role || roster.get(employeeId)?.role || "";
      return {
        source, selected: true,
        data: { employeeId, date, start, end, role, notes, breaks: schedule ? [] : breaks },
      };
    }));
    if (schedule && result.rows.some(r => r.breaks.length)) {
      setWarnings([...result.warnings, "Recorded breaks do not apply to planned shifts and will not be imported."]);
    }
    scroll.current?.scrollTo(0, 0);
  }

  async function submit() {
    if (busy || issues.size || !selected.length || (ready && needsConfirmation && !confirmed)) return;
    if (currentZone !== zone) {
      setError("The business timezone changed. Reopen this import.");
      scroll.current?.scrollTo(0, 0);
      return;
    }
    const action = ready ? "import" : "review";
    setBusy(action);
    setError("");
    try {
      const result: Check = await (await apiRequest("POST", "/api/ai/" + action, batch)).json();
      if (result.created) {
        if (schedule) refreshSchedule({ saved: result.shifts! });
        else {
          for (const key of ["/api/steepin/entries", "/api/steepin/open-sessions", "/api/backups"]) {
            queryClient.invalidateQueries({ queryKey: [key] });
          }
        }
        toast({ title: "Imported " + count, description: schedule ? "The schedule has been updated." : "A backup was saved before import." });
        onClose();
      } else {
        setChecked(result);
        setOnlyIssues(!!Object.keys(result.issues).length);
        scroll.current?.scrollTo(0, 0);
      }
    } catch (e) {
      setChecked(undefined);
      setError((e as Error).message);
      scroll.current?.scrollTo(0, 0);
    } finally {
      setBusy(null);
    }
  }

  const review = rows.length > 0;
  return (
    <Dialog open onOpenChange={open => { if (!open && busy !== "import") onClose(); }}>
      <DialogContent className={review ? "max-w-3xl" : "max-w-xl"}
        onInteractOutside={e => e.preventDefault()}
        onOpenAutoFocus={e => { e.preventDefault(); scroll.current?.focus(); }}
        fixedHeader={<DialogTitle className="text-base flex items-center gap-2">
          <ScanText className="size-5 text-primary shrink-0" />
          {schedule ? "Scan weekly schedule" : "Import timesheets with AI"}
        </DialogTitle>}>
        <div ref={scroll} tabIndex={-1} className="overflow-y-auto overscroll-contain min-h-0 p-4 sm:px-6 space-y-4 outline-none text-sm">
          <DialogDescription>
            {schedule
              ? format(parseISO(week), "MMM d") + " - " + format(parseISO(calendarDay(week, 6)), "MMM d, yyyy")
              : "Completed shifts only"} · {zone}
          </DialogDescription>
          <div>
            {settings.isError ? <Button variant="outline" onClick={() => settings.refetch()}>Retry loading connection</Button>
              : !settings.data ? "Loading connection..." : settings.data.configured
              ? <ImportSource reviewing={review} kind={kind} settings={settings.data} week={week} onScan={preview} />
              : <div className="space-y-4">
                <h3 className="font-semibold">Connect your AI provider</h3>
                <AiConnection settings={settings.data} />
              </div>}
          </div>
          {review && <>
            <div className="space-y-1">
              <p className="font-semibold">{selected.length} of {rows.length} selected</p>
              <p className="text-muted-foreground text-xs leading-relaxed">
                Check names, dates, times{!schedule && " and breaks"} against the original. AI can miss or misread entries.
                {" "}Existing records will not be replaced.{!schedule && " A backup is saved automatically before import."}
              </p>
              {warnings.map((warning, i) => <p key={i} className="text-amber-700 dark:text-amber-400 break-words">{warning}</p>)}
              {ready && <p role="status" className="flex items-center gap-2 pt-2 text-primary font-medium">
                <Check size={16} /> No conflicts found. Ready to add {count}.
              </p>}
              {ready && needsConfirmation && <label className="flex items-start gap-2 pt-2 cursor-pointer">
                <input type="checkbox" className="mt-1 accent-primary" checked={confirmed} disabled={!!busy}
                  onChange={e => setConfirmed(e.target.checked)} />
                <span>I checked the flagged details and any missing times against the original.</span>
              </label>}
              {error && <p role="alert" className="text-destructive break-words">{error}</p>}
            </div>
            <fieldset disabled={!!busy} className="min-w-0">
              <div className="flex flex-wrap gap-1 items-center">
                <Button variant="outline" size="sm" onClick={() => edit(rows.map(r => ({ ...r, selected: selected.length !== rows.length })))}>
                  {selected.length === rows.length ? "Deselect all" : "Select all"}
                </Button>
                {!!issues.size && <>
                  <Button size="sm" variant="outline" onClick={() => setOnlyIssues(!onlyIssues)}>
                    {onlyIssues ? "Show all" : "Show issues (" + issues.size + ")"}
                  </Button>
                  {issues.size < selected.length && <Button variant="ghost" size="sm"
                    onClick={() => edit(rows.map(r => issues.has(r) ? { ...r, selected: false } : r))}>Skip issues</Button>}
                </>}
              </div>
              <div className="divide-y border-y mt-3">
                {rows.map((row, i) => {
                  if (onlyIssues && issues.size && !issues.has(row)) return null;
                  const employee = roster.get(row.data.employeeId);
                  const name = row.source.employeeName;
                  const unmatched = (r: ReviewRow) => !r.data.employeeId && r.source.employeeName === name;
                  return <RowEditor key={i} item={row} index={i} schedule={schedule} roles={roles}
                    employee={employee} employees={employees} issue={issues.get(row)} period={periods.get(row)}
                    select={() => edit(rows.map(r => r === row ? { ...r, selected: !r.selected } : r))}
                    update={patch => edit(rows.map(r => r === row ? { ...r, data: { ...r.data, ...patch } } : r))}
                    addEmployee={() => setNewEmployee(name)}
                    matchOthers={employee && name && rows.some(unmatched) ? () => edit(rows.map(r => unmatched(r)
                      ? { ...r, data: { ...r.data, employeeId: employee.id, role: r.data.role || employee.role || "" } }
                      : r)) : undefined} />;
                })}
              </div>
            </fieldset>
          </>}
        </div>
        {review && <div className="border-t flex items-center gap-2 px-3 py-3 justify-between shrink-0 flex-wrap">
          <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => edit([])}>Back</Button>
          {!!issues.size && <span className="text-xs text-destructive" role="status">{issues.size} to fix or skip</span>}
          <Button size="sm" disabled={!!busy || !selected.length || !!issues.size || (ready && needsConfirmation && !confirmed)} onClick={submit}>
            {busy === "import" ? "Saving..." : busy ? "Checking..." : ready ? "Add " + count : "Check for conflicts"}
          </Button>
        </div>}
        {newEmployee !== undefined && <EmployeeFormDialog open defaultName={newEmployee} onOpenChange={open => {
          if (!open) setNewEmployee(undefined);
        }} />}
      </DialogContent>
    </Dialog>
  );
}
