import { Clock } from "lucide-react";
import { changeLabel } from "@shared/shift-time";

export function ClockChange({ minutes }: { minutes?: number }) {
  if (!minutes) return null;
  const label = changeLabel(minutes);
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground"
      title={label + " included in elapsed time"} aria-label={label}>
      <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
      {label.replace("Clock change ", "")}
    </span>
  );
}
