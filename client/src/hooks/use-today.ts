import { useEffect, useMemo, useState } from "react";

import { calendarDay, localClock, possibleTimes, workZone } from "@shared/shift-time";

function msUntilNextDay(zone: string) {
  const now = Date.now();
  const tomorrow = calendarDay(localClock(now, zone).date, 1);
  const midnight = possibleTimes(tomorrow, "00:00", zone)[0];
  return midnight ? Math.max(1000, midnight.getTime() - now + 2000) : 60000;
}

export function useToday(zone = workZone()) {
  const [day, setDay] = useState(() => localClock(Date.now(), zone).date);

  useEffect(() => {
    let timeoutId: number | undefined;

    // Only emit a new Date when the local YYYY-MM-DD has actually changed,
    // so consumers' useMemo([today]) deps don't invalidate on every focus.
    const maybeUpdate = () => {
      setDay(localClock(Date.now(), zone).date);
    };

    const scheduleNext = () => {
      timeoutId = window.setTimeout(() => {
        maybeUpdate();
        scheduleNext();
      }, msUntilNextDay(zone));
    };

    maybeUpdate();
    scheduleNext();

    const handleResume = () => {
      maybeUpdate();
      window.clearTimeout(timeoutId);
      scheduleNext();
    };
    window.addEventListener("focus", handleResume);
    document.addEventListener("visibilitychange", handleResume);

    return () => {
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
      window.removeEventListener("focus", handleResume);
      document.removeEventListener("visibilitychange", handleResume);
    };
  }, [zone]);

  // A date-only calendar value for date-fns, not a punch timestamp.
  return useMemo(() => new Date(day + "T00:00:00"), [day]);
}
