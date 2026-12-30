import { calendarDay, possibleTimes } from "./shift-time";

type ImportTimes = {
  date: string;
  clockIn: string;
  clockOut?: string | null;
  breaks?: { start?: string; end?: string; isUnpaid?: boolean }[];
};

// Older clients supplied only a fixed offset. New imports must resolve every
// endpoint separately, before the backup or any replacement batches start.
export function importTimes(row: ImportTimes, zone: string | number) {
  function resolve(day: string, time: string) {
    if (typeof zone === "number") {
      const ms = Date.parse(day + "T" + time + ":00Z") + zone * 60_000;
      if (!Number.isFinite(ms)) throw new Error("Invalid CSV time");
      return new Date(ms);
    }
    const matches = possibleTimes(day, time, zone);
    if (matches.length !== 1) {
      const reason = matches.length ? "occurs twice" : "does not exist";
      throw new Error(`${day} ${time} ${reason} in ${zone}. Check the CSV or enter this shift manually.`);
    }
    return matches[0];
  }

  const start = resolve(row.date, row.clockIn);
  const dayFor = (time: string) => time < row.clockIn ? calendarDay(row.date, 1) : row.date;
  const end = row.clockOut ? resolve(dayFor(row.clockOut), row.clockOut) : null;
  const breaks = (row.breaks ?? []).flatMap(b => {
    if (!b.start || !b.end) return [];
    const from = resolve(dayFor(b.start), b.start);
    const to = resolve(dayFor(b.end), b.end);
    if (to <= from || (end && to > end)) throw new Error(`Check the break times on ${row.date}.`);
    return [{ from, to, isUnpaid: b.isUnpaid === true }];
  });
  return { start, end, breaks };
}
