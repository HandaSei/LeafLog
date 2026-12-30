import { calendarDay, localClock, minuteStart, possibleTimes } from "@shared/shift-time";

export type PunchInput = {
  label: string;
  date: string;
  time: string;
  clockIn?: Date | null;
  after?: Date | null;
  before?: Date | null;
  original?: string | Date;
};

export function punchDay(date: string, time: string, zone: string, clockIn?: Date | null) {
  if (!clockIn) return date;
  const start = localClock(clockIn, zone);
  // A lower clock reading can still be later on the same day when clocks go back.
  if (time < start.time && !possibleTimes(start.date, time, zone).some(t => t > clockIn)) {
    return calendarDay(start.date, 1);
  }
  return start.date;
}

export function punchOptions(input: PunchInput, zone: string) {
  const { time, clockIn, after, before } = input;
  const original = input.original ? new Date(input.original) : null;
  const old = original && localClock(original, zone);
  const date = !clockIn && old?.time === time ? old.date : punchDay(input.date, time, zone, clockIn);
  const occurrences = possibleTimes(date, time, zone);
  const choices = occurrences.map((instant, index) => {
    const current = original && minuteStart(original).getTime() === instant.getTime();
    const value = current ? original : instant;
    const valid = (!clockIn || value > clockIn) && (!after || value > after) && (!before || value < before);
    return { value, index, current, valid };
  });
  return { date, choices };
}

export function isNextDay(date: string, start: string, end: string, zone: string) {
  if (!start || !end || end >= start) return false;
  const first = possibleTimes(date, start, zone)[0];
  return first && punchDay(date, end, zone, first) !== date;
}
