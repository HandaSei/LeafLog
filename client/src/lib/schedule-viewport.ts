// All employee columns have the same width. Count complete columns
// between the sticky day labels and the right edge, allowing subpixel rounding.
export function employeeWindow(total: number, column: number, available: number, scrollLeft: number) {
  const maxScroll = Math.max(0, total * column - available);
  const offset = Math.max(0, Math.min(scrollLeft, maxScroll));
  const left = Math.max(0, Math.ceil((offset - 0.5) / column));
  const right = Math.max(0, Math.ceil((maxScroll - offset - 0.5) / column));
  // On very narrow screens a swipe can leave just two partial columns.
  // Count the employees in view but keep arrows able to reveal either edge.
  const partial = left + right >= total;
  const before = partial ? Math.floor(offset / column) : left;
  const after = partial ? Math.floor((maxScroll - offset) / column) : right;
  const steps = Math.max(0, Math.ceil((maxScroll - 0.5) / column));
  return {
    left: before, right: after, visible: total - before - after, steps, partial,
    canGoLeft: left > 0,
    canGoRight: right > 0,
    position: offset >= maxScroll - 0.5 ? steps : Math.min(Math.round(offset / column), steps),
    previous: Math.max(0, available < column ? offset - available : left * column - available),
    next: Math.min(maxScroll, available < column ? offset + available : (total - right) * column),
  };
}
