import { useState } from "react";
import { ChevronDown, Plus, Trash2, UserPlus } from "lucide-react";
import { type Employee } from "@shared/schema";
import { type ImportDraft, type ImportRow } from "@shared/ai-import";
import { type ShiftWindow } from "@shared/shift-time";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TimeInput } from "@/components/time-input";
import { Textarea } from "@/components/ui/textarea";

export type ReviewRow = { source: ImportDraft; selected: boolean; data: ImportRow };
export type Person = Pick<Employee, "id" | "name" | "role">;

interface Props {
  item: ReviewRow;
  index: number;
  employee?: Person;
  employees: Person[];
  roles: string[];
  schedule: boolean;
  issue?: string;
  period?: ShiftWindow;
  update: (data: Partial<ImportRow>) => void;
  select: () => void;
  addEmployee: () => void;
  matchOthers?: () => void;
}

const selectClass = "block w-full min-w-0 text-sm rounded-md px-2 h-10 border border-input bg-background";

export function RowEditor({ item, index, employees, employee, schedule, roles, issue, period,
  update, select, addEmployee, matchOthers }: Props) {
  const [expanded, setExpanded] = useState(false);
  const { source, data, selected } = item;
  const { start, end, date, role, breaks, notes } = data;
  const roleOptions = employee?.role && !roles.includes(employee.role) ? [employee.role, ...roles] : roles;
  const changeBreak = (i: number, patch: Partial<ImportRow["breaks"][number]>) =>
    update({ breaks: breaks.map((b, j) => i === j ? { ...b, ...patch } : b) });
  const label = employee?.name || source.employeeName || "Unnamed employee";
  return (
    <div className="py-2.5 space-y-2" data-testid={"ai-row-" + index}>
      <div className="flex items-start gap-2">
        <label className="flex w-7 h-9 items-center justify-center cursor-pointer shrink-0">
          <input type="checkbox" className="size-4 accent-primary" aria-label={"Include row " + (index + 1)}
            checked={selected} onChange={select} />
        </label>
        <button type="button" className="flex items-center gap-2 min-w-0 flex-1 text-left py-1"
          aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <div className={"min-w-0 flex-1 space-y-1 " + (selected ? "" : "text-muted-foreground opacity-60")}>
            <div className="flex flex-wrap gap-y-1 gap-x-3 items-center">
              <strong className="min-w-0 flex-1 basis-40 break-words">{label}{employee && employees.some(p => p.id !== employee.id && p.name === label) && " (#" + employee.id + ")"}</strong>
              <span className="tabular-nums text-muted-foreground">{date || "Missing date"}</span>
              <span className="tabular-nums font-medium">{start || "?"} - {end || "?"}{period?.overnight && " (+1)"}</span>
            </div>
            <div className="flex items-center flex-wrap gap-x-3 text-xs text-muted-foreground">
              {role && <span className="break-all">{role}</span>}
              {period && <span>{Math.floor(period.minutes / 60)}h {period.minutes % 60}m{breaks.length > 0 ? " before breaks" : ""}</span>}
              {breaks.map((b, i) => <span key={i}>{b.start} - {b.end}{b.isUnpaid ? " unpaid" : " break"}</span>)}
            </div>
            {notes && <p className="text-xs break-words whitespace-pre-wrap">{notes}</p>}
            {period && period.minutes >= 16 * 60 && <p className="text-xs text-amber-700 dark:text-amber-400">
              Long shift. Check the end time and overnight date.
            </p>}
            {source.warning && <p className="text-xs text-amber-700 dark:text-amber-400 break-words">{source.warning}</p>}
            {selected && issue && <p className="text-xs font-medium text-destructive">{issue}</p>}
          </div>
          <ChevronDown size={16} className={expanded ? "rotate-180 shrink-0" : "shrink-0"} />
        </button>
      </div>
      {expanded && <div className="space-y-3 pb-2 sm:pl-9">
        {source.employeeName && <p className="text-xs text-muted-foreground break-words">
          Source: {source.employeeName} {source.role && " / " + source.role}
        </p>}
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="min-w-0 space-y-1">Employee
            <select className={selectClass} value={data.employeeId} onChange={e => {
              const person = employees.find(emp => emp.id === +e.target.value);
              update({ employeeId: person?.id ?? 0, role: source.role || person?.role || "" });
            }}>
              <option value="0">Choose an employee</option>
              {employees.map(p => <option key={p.id} value={p.id}>{p.name} {p.role} (#{p.id})</option>)}
            </select>
          </label>
          <label className="min-w-0 space-y-1">Role
            <select className={selectClass} value={role} onChange={e => update({ role: e.target.value })}>
              <option value="">No role</option>
              {role && !roleOptions.includes(role) && <option value={role}>{role} (unknown)</option>}
              {roleOptions.filter(Boolean).map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
        </div>
        {!employee && <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={addEmployee}><UserPlus size={14} />Add employee</Button>
          <span className="text-xs text-muted-foreground">Saved separately from the import.</span>
        </div>}
        {matchOthers && <Button size="sm" variant="outline" onClick={matchOthers}>Match other rows with this name</Button>}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 dark:[color-scheme:dark]">
          <label className="col-span-2 sm:col-span-1 min-w-0">Start date
            <Input type="date" className="min-w-0" value={date} onChange={e => update({ date: e.target.value })} />
          </label>
          <label className="min-w-0">{schedule ? "Start" : "Clock in"}
            <TimeInput value={start} onChange={value => update({ start: value })} data-testid={"ai-start-" + index} />
          </label>
          <label className="min-w-0">{schedule ? "End" : "Clock out"}
            <TimeInput value={end} onChange={value => update({ end: value })} data-testid={"ai-end-" + index} />
          </label>
        </div>
        {!schedule && <>
          {breaks.map((b, i) => <div key={i} className="flex flex-wrap gap-2 items-end">
            <label className="flex-1 basis-24 min-w-0">Break start
              <TimeInput value={b.start} onChange={value => changeBreak(i, { start: value })} data-testid={"ai-b.start-" + index + "-" + i} />
            </label>
            <label className="flex-1 basis-24 min-w-0">Break end
              <TimeInput value={b.end} onChange={value => changeBreak(i, { end: value })} data-testid={"ai-b.end-" + index + "-" + i} />
            </label>
            <label className="inline-flex items-center gap-1 h-9">
              <input type="checkbox" checked={b.isUnpaid} onChange={e => changeBreak(i, { isUnpaid: e.target.checked })} /> Unpaid
            </label>
            <Button size="icon" variant="ghost" aria-label="Remove break" onClick={() => update({ breaks: breaks.filter((_, j) => j !== i) })}>
              <Trash2 size={15} />
            </Button>
          </div>)}
          <Button size="sm" variant="outline" disabled={breaks.length >= 12}
            onClick={() => update({ breaks: [...breaks, { start: "", end: "", isUnpaid: false }] })}><Plus size={14} />Add break</Button>
        </>}
        <label className="block">Shift note
          <Textarea value={notes} onChange={e => update({ notes: e.target.value })} maxLength={1000} />
        </label>
      </div>}
    </div>
  );
}
