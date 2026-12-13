import { useEffect, useState, type RefObject } from "react";
import * as Slider from "@radix-ui/react-slider";
import { ArrowLeft, ArrowRight, UsersRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { employeeWindow } from "@/lib/schedule-viewport";

type Props = {
  viewport: RefObject<HTMLDivElement>;
  total: number;
  shifts: number;
};

export function EmployeeNavigator({ viewport, total, shifts }: Props) {
  const [dimensions, setDimensions] = useState({ column: 1, available: 0, offset: 0 });

  useEffect(() => {
    const region = viewport.current;
    const table = region?.querySelector("table");
    if (!region || !table) return;
    const day = table.rows[0].cells[0];
    let column = 0;
    let available = 0;
    let lastOffset = 0;
    const update = () => {
      if (!column || !available) return;
      lastOffset = region.scrollLeft;
      setDimensions({ column, available, offset: lastOffset });
    };
    const measure = () => {
      const dayWidth = day.getBoundingClientRect().width;
      const width = (table.getBoundingClientRect().width - dayWidth) / total;
      if (width <= 0 || !region.clientWidth) return;
      region.style.scrollPaddingTop = `${day.offsetHeight}px`;
      // Preserve the leading employee when switching in and out of full screen.
      if (column && width !== column) region.scrollLeft = lastOffset * width / column;
      column = width;
      available = Math.max(1, region.clientWidth - dayWidth);
      update();
    };
    const onScroll = () => {
      if (lastOffset !== region.scrollLeft) update();
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(region);
    observer?.observe(table);
    observer?.observe(day);
    if (!observer) window.addEventListener("resize", measure);
    region.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer?.disconnect();
      if (!observer) window.removeEventListener("resize", measure);
      region.removeEventListener("scroll", onScroll);
    };
  }, [total, viewport]);

  const { column, available, offset } = dimensions;
  const range = employeeWindow(total, column, available, offset);
  const label = available ? `${range.visible} of ${total}` : String(total);
  const directionButton = (next: boolean) => {
    const count = next ? range.right : range.left;
    const text = `${next ? "Next" : "Previous"} employees`;
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button" size="icon" variant="ghost"
            className="h-8 w-12 shrink-0 gap-1 font-semibold disabled:opacity-30 sm:w-24"
            aria-label={text} disabled={next ? !range.canGoRight : !range.canGoLeft}
            data-testid={next ? "next-employees" : "previous-employees"}
            onClick={() => viewport.current?.scrollTo({
              left: next ? range.next : range.previous,
              behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
            })}
          >
            {!next && <ArrowLeft />}
            {count > 0 && <span className="text-xs">{count}<span className="hidden sm:inline"> more</span></span>}
            {next && <ArrowRight />}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{text}</TooltipContent>
      </Tooltip>
    );
  };

  return (
    <div className="schedule-navigator flex h-10 shrink-0 items-center gap-1 px-1 text-xs tabular-nums sm:gap-3" role="group" aria-label="Employee columns">
      <div className="flex shrink-0 items-center gap-1.5">
        <UsersRound className="size-4 text-muted-foreground" />
        <span data-testid="visible-employees" title={range.partial ? "Partially visible employees" : "Visible employees"}>
          <strong>{label}</strong>
          <span className="sr-only sm:not-sr-only"> {total === 1 ? "employee" : "employees"}</span>
        </span>
      </div>
      <span className="ml-auto hidden shrink-0 text-muted-foreground sm:inline">
        {shifts} {shifts === 1 ? "shift" : "shifts"}
      </span>
      {available > 0 && range.steps > 0 && (
        <div className="flex min-w-0 flex-1 items-center gap-1 sm:gap-2">
          {directionButton(false)}
          <Slider.Root
            className="relative flex h-8 min-w-0 flex-1 cursor-pointer touch-none select-none items-center"
            min={0} max={range.steps} step={1} value={[range.position]}
            onValueChange={([position]) => viewport.current?.scrollTo({ left: position * column })}
            data-testid="employee-scrollbar"
          >
            <Slider.Track className="relative h-1.5 w-full rounded-full bg-foreground/15" />
            <Slider.Thumb
              aria-label="Scroll employees" aria-valuetext={`${label} visible, ${range.left} to the left, ${range.right} to the right`}
              className="block h-3.5 w-7 cursor-grab rounded-full bg-primary ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:cursor-grabbing"
            />
          </Slider.Root>
          {directionButton(true)}
        </div>
      )}
    </div>
  );
}
