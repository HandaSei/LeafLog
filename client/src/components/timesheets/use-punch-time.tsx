import { useEffect, useRef, useState } from "react";
import { offsetLabel } from "@shared/shift-time";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { punchOptions, type PunchInput } from "@/lib/timesheets/punch-time";

type Question = ReturnType<typeof punchOptions> & Pick<PunchInput, "label" | "time">;

export function usePunchTime(zone: string) {
  const { toast } = useToast();
  const [question, setQuestion] = useState<Question | null>(null);
  const pending = useRef<((value: Date | null) => void) | null>(null);
  const finish = (value: Date | null) => {
    const resolve = pending.current;
    pending.current = null;
    setQuestion(null);
    resolve?.(value);
  };

  useEffect(() => () => {
    pending.current?.(null);
    pending.current = null;
  }, []);

  const resolvePunch = async (input: PunchInput): Promise<Date | null> => {
    const { date, choices } = punchOptions(input, zone);
    if (!choices.length) {
      toast({ title: "Time skipped by clock change",
        description: `${input.time} does not exist on ${date} in ${zone}. Choose another time.`, variant: "destructive" });
      return null;
    }
    const valid = choices.filter(c => c.valid);
    if (!valid.length) {
      toast({ title: "Invalid " + input.label.toLowerCase(), variant: "destructive",
        description: "Check the order of the clock-in, breaks and clock-out. Each must be later than the previous one." });
      return null;
    }
    if (valid.length === 1) return valid[0].value;
    if (pending.current) return null;
    return new Promise(resolve => {
      pending.current = resolve;
      setQuestion({ date, choices, label: input.label, time: input.time });
    });
  };

  const timeQuestion = question && (
    <Dialog open onOpenChange={open => { if (!open) finish(null); }}>
      <DialogContent className="max-w-sm" key={question.label}>
        <DialogHeader>
          <DialogTitle>Which {question.time}?</DialogTitle>
          <DialogDescription>
            {question.label} on {question.date}. The clocks go back in {zone}, so this time occurs twice.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          {question.choices.map(({ index, value, current }) => (
            <Button key={index} variant={current ? "default" : "outline"} type="button"
              className="h-auto min-h-11 justify-between gap-2 whitespace-normal" onClick={() => finish(value)}
              data-testid={`punch-occurrence-${index + 1}`}>
              <span>{index ? "Second" : "First"} {question.time}{current ? " (current)" : ""}</span>
              <span className="tabular-nums">{offsetLabel(value, zone)}</span>
            </Button>
          ))}
          <Button type="button" variant="ghost" onClick={() => finish(null)}>Cancel</Button>
        </div>
      </DialogContent>
    </Dialog>
  );

  return { resolvePunch, timeQuestion };
}
