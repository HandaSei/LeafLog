import { eachDayOfInterval, format, isMonday } from "date-fns";
import type { CellDef, UserOptions } from "jspdf-autotable";
import type { Employee, Shift } from "@shared/schema";
import { changeLabel, scheduleWindow, workZone } from "@shared/shift-time";
import { formatTime } from "@/lib/constants";
import { formatScheduledHours, scheduledMinutes } from "@/lib/schedule-hours";

const ink = "#22342C";
const muted = "#52685C";
const sage = "#53755F";
const mist = "#E8F0E9";
const line = "#CFDDD2";
const margin = 24;
const top = 70;
const dateKey = (date: Date) => format(date, "yyyy-MM-dd");
const shiftCount = (n: number) => `${n} shift${n === 1 ? "" : "s"}`;
const rangeLabel = (days: Date[]) =>
  `${format(days[0], "MMM d, yyyy")} - ${format(days[days.length - 1], "MMM d, yyyy")}`;

// Keep complete weeks together and balance columns (10 people = 5 + 5, not 9 + 1).
export function scheduleSheets(start: Date, end: Date, employeeCount: number) {
  if (!(start <= end) || employeeCount < 1) throw new Error("Choose a date range and at least one employee.");
  const weeks: Date[][] = [];
  for (const date of eachDayOfInterval({ start, end })) {
    if (!weeks.length || isMonday(date)) weeks.push([]);
    weeks[weeks.length - 1].push(date);
  }
  const count = Math.ceil(employeeCount / 9);
  const groups = Array.from({ length: count }, (_, i) => ({
    from: Math.floor(i * employeeCount / count),
    to: Math.floor((i + 1) * employeeCount / count),
  }));
  return { weeks, groups };
}

function totals(shifts: Shift[], zone: string) {
  const active = shifts.filter((shift) => shift.status !== "cancelled");
  return { count: active.length, minutes: active.reduce((sum, shift) => sum + scheduledMinutes(shift, zone), 0) };
}

function timeRange(shift: Shift, overnight: boolean) {
  const start = formatTime(shift.startTime);
  const end = formatTime(shift.endTime);
  return `${start} - ${end}${overnight ? " +1" : ""}`;
}

export async function exportSchedulePDF(start: Date, end: Date, shifts: Shift[], employees: Employee[], zone = workZone()) {
  const { weeks, groups } = scheduleSheets(start, end, employees.length);
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const portrait = employees.length <= 4;
  const doc = new jsPDF({ orientation: portrait ? "portrait" : "landscape", unit: "pt", format: "a4", compress: true });
  const width = doc.internal.pageSize.getWidth();
  const height = doc.internal.pageSize.getHeight();
  const dayWidth = portrait ? 82 : 74;
  const fromDate = dateKey(start);
  const toDate = dateKey(end);
  const ids = new Set(employees.map((employee) => employee.id));
  const schedule = new Map<string, Shift[]>();
  const byEmployee = new Map<number, Shift[]>();
  for (const shift of shifts) {
    if (!ids.has(shift.employeeId) || shift.date < fromDate || shift.date > toDate) continue;
    const key = `${shift.date}:${shift.employeeId}`;
    if (!schedule.has(key)) schedule.set(key, []);
    schedule.get(key)!.push(shift);
    if (!byEmployee.has(shift.employeeId)) byEmployee.set(shift.employeeId, []);
    byEmployee.get(shift.employeeId)!.push(shift);
  }
  for (const cell of schedule.values()) cell.sort((a, b) => a.startTime.localeCompare(b.startTime));
  const notes: string[][] = [];
  const period = rangeLabel([start, end]);
  const grand = totals([...byEmployee.values()].flat(), zone);

  function heading(title: string, dates: string, detail: string, summary: string) {
    doc.setFont("helvetica", "bold").setFontSize(19).setTextColor(ink);
    doc.text(title, margin, 33);
    doc.setFontSize(12).setTextColor(sage);
    doc.text(dates, width - margin, 33, { align: "right" });
    doc.setFont("helvetica", "normal").setFontSize(10).setTextColor(muted);
    doc.text(detail, margin, 52);
    doc.text(summary, width - margin, 52, { align: "right" });
  }

  const table: UserOptions = {
    startY: top, margin: { left: margin, right: margin, top, bottom: 42 },
    theme: "grid", rowPageBreak: "avoid", showHead: "everyPage", showFoot: "lastPage",
    styles: { fontSize: 10, valign: "middle", cellPadding: 6, lineColor: line, lineWidth: 0.5, textColor: ink },
    headStyles: { fillColor: sage, textColor: "#FFFFFF", fontStyle: "bold", lineColor: "#789583" },
    alternateRowStyles: { fillColor: "#F6F9F6" },
    footStyles: { fillColor: mist, fontStyle: "bold", textColor: ink },
  };

  let first = true;
  for (const week of weeks) {
    const dates = week.map(dateKey);
    const cells = employees.map((employee) => dates.map((date) => schedule.get(`${date}:${employee.id}`) ?? []));
    const weekTotal = totals(cells.flat(2), zone);
    for (const { from, to } of groups) {
      if (!first) doc.addPage();
      first = false;
      const group = employees.slice(from, to);
      const columnWidth = (width - 2 * margin - dayWidth) / group.length;
      const size = portrait ? 12 : columnWidth >= 90 ? 10.5 : 9.5;
      const groupLabel = employees.length === 1 ? "1 employee" : `Employees ${from + 1}-${to} of ${employees.length}`;
      const summary = `All selected: ${shiftCount(weekTotal.count)}  /  ${formatScheduledHours(weekTotal.minutes)}`;
      const body = week.map((day, index) => {
        const label: CellDef = {
          content: `${format(day, "EEE")}\n${format(day, "MMM d")}`,
          styles: { halign: "left", fontStyle: "bold", fillColor: mist, cellPadding: 9, fontSize: 11 },
        };
        return [label, ...group.map((employee, column): CellDef => {
          const dayShifts = cells[from + column][index];
          if (!dayShifts.length) return { content: "-", styles: { textColor: "#89988E" } };
          const lines = dayShifts.map((shift) => {
            const window = scheduleWindow(shift, zone);
            const time = timeRange(shift, window?.overnight ?? false);
            const duration = shift.status === "cancelled" ? "Cancelled" : !window ? "Check time"
              : [formatScheduledHours(window.minutes), changeLabel(window.change)].filter(Boolean).join("\n");
            const role = shift.role && shift.role !== employee.role ? shift.role : "";
            const note = shift.notes?.trim() || "";
            const extra = [role, note && `Note: ${note}`].filter(Boolean);
            if (!extra.length) return `${time}\n${duration}`;
            doc.setFont("helvetica", "normal").setFontSize(size);
            if (extra.every((line) => !line.includes("\n") && doc.getTextWidth(line) < columnWidth - 10)) {
              return [time, duration, ...extra].join("\n");
            }
            // Long text belongs in the keyed details table, not a tiny or clipped cell.
            notes.push([String(notes.length + 1), format(day, "EEE, MMM d, yyyy"), employee.name, time, role || employee.role || "-", note]);
            return `${time}\n${duration}  [${notes.length}]`;
          });
          return { content: lines.join("\n") };
        })];
      });
      const totalsRow = group.map((_, i) => {
        const sum = totals(cells[from + i].flat(), zone);
        return `${formatScheduledHours(sum.minutes)}\n${shiftCount(sum.count)}`;
      });
      autoTable(doc, {
        ...table,
        head: [["Day", ...group.map((employee) =>
          employee.role && employee.role !== "No Role" ? `${employee.name}\n${employee.role}` : employee.name
        )]],
        body,
        foot: [[week.length === 7 ? "Week total" : "Total", ...totalsRow]],
        columnStyles: {
          0: { cellWidth: dayWidth, halign: "left" },
          ...Object.fromEntries(group.map((_, i) => [i + 1, { cellWidth: columnWidth }])),
        },
        styles: { ...table.styles, halign: "center", fontSize: size, cellPadding: 4 },
        headStyles: { ...table.headStyles, minCellHeight: portrait ? 54 : 44 },
        bodyStyles: { minCellHeight: portrait ? 80 : 49 },
        footStyles: { ...table.footStyles, minCellHeight: portrait ? 50 : 38 },
        willDrawPage: () => heading("Weekly schedule", rangeLabel(week), groupLabel, summary),
        // AutoTable measures and paginates the rows. Draw only the shift cells
        // ourselves so times stand out from the duration and optional note.
        willDrawCell: ({ section, column, cell }) => {
          if (section !== "body" || column.index === 0 || cell.text.length < 2) return;
          doc.setFillColor(cell.styles.fillColor === "#F6F9F6" ? "#F6F9F6" : "#FFFFFF");
          doc.setDrawColor(line).setLineWidth(0.5).rect(cell.x, cell.y, cell.width, cell.height, "FD");
          const leading = size * doc.getLineHeightFactor();
          const firstY = cell.y + (cell.height - leading * (cell.text.length - 1)) / 2;
          cell.text.forEach((text, i) => {
            const time = /^\d\d:\d\d - /.test(text);
            doc.setFont("helvetica", time ? "bold" : "normal").setFontSize(time ? size : size - 0.5);
            doc.setTextColor(time ? ink : muted);
            doc.text(text, cell.x + cell.width / 2, firstY + i * leading, { align: "center", baseline: "middle" });
          });
          return false;
        },
      });
    }
  }

  if (notes.length) {
    doc.addPage();
    autoTable(doc, {
      ...table,
      head: [["Ref.", "Date", "Employee", "Shift", "Role", "Notes"]],
      body: notes,
      columnStyles: { 0: { cellWidth: 36 }, 1: { cellWidth: 102 }, 2: { cellWidth: 100 }, 3: { cellWidth: 92 }, 4: { cellWidth: 80 } },
      willDrawPage: () => heading("Shift details", period, "References in the weekly schedule", ""),
    });
  }

  if (weeks.length > 1) {
    doc.addPage();
    autoTable(doc, {
      ...table,
      head: [["Employee", "Shifts", "Scheduled time", "Decimal hours"]],
      body: employees.map((employee) => {
        const { count, minutes } = totals(byEmployee.get(employee.id) ?? [], zone);
        return [employee.name, count, formatScheduledHours(minutes), (minutes / 60).toFixed(2)];
      }),
      foot: [["Total", grand.count, formatScheduledHours(grand.minutes), (grand.minutes / 60).toFixed(2)]],
      willDrawPage: () => heading("Schedule summary", period, "All selected weeks", shiftCount(grand.count)),
    });
  }

  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    doc.setDrawColor(line).line(margin, height - 33, width - margin, height - 33);
    doc.setTextColor(muted).setFont("helvetica", "normal").setFontSize(9);
    doc.text("LeafLog    /    +1 ends the next day    /    - no shift", margin, height - 17);
    doc.text(`${page} / ${pages}`, width - margin, height - 17, { align: "right" });
  }
  doc.save(`Schedule_${format(start, "MMM_d")}-${format(end, "MMM_d_yyyy")}_${Date.now()}.pdf`);
}
