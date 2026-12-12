import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Reorder, useDragControls, useReducedMotion } from "framer-motion";
import { ArrowDown, ArrowUp, GripVertical, RotateCcw } from "lucide-react";
import type { Employee } from "@shared/schema";
import { inScheduleOrder, sameOrder, type ScheduleOrderChange } from "@shared/schedule-order";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { EmployeeAvatar } from "@/components/employee-avatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

type Props = {
  employees: Employee[];
  onClose: () => void;
};

export default function EmployeeOrderDialog({ employees, onClose }: Props) {
  const [original] = useState(() => inScheduleOrder(employees).map(e => e.id));
  const [draft, setDraft] = useState<number[] | null>(original);
  const byId = new Map(employees.map(e => [e.id, e]));
  const defaultOrder = employees.map(e => e.id);
  const ids = draft ?? defaultOrder;
  const changedElsewhere = !sameOrder(original, inScheduleOrder(employees).map(e => e.id));
  const hasChanges = draft === null ? employees.some(e => e.schedulePosition != null) : !sameOrder(original, draft);

  const save = useMutation({
    mutationFn: async (change: ScheduleOrderChange) => {
      const response = await apiRequest("PATCH", "/api/schedule/employee-order", change);
      return (await response.json()) as Pick<ScheduleOrderChange, "employeeIds">;
    },
    onSuccess: async ({ employeeIds }, { expectedIds }) => {
      const key = { queryKey: ["/api/employees"], exact: true };
      await queryClient.cancelQueries(key);
      const positions = new Map((employeeIds ?? expectedIds).map((id, i) => [id, employeeIds ? i + 1 : null]));
      queryClient.setQueryData<Employee[]>(key.queryKey, current =>
        current?.map(e => positions.has(e.id) ? { ...e, schedulePosition: positions.get(e.id) ?? null } : e)
      );
      void queryClient.invalidateQueries(key);
      onClose();
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ["/api/employees"], exact: true });
    },
  });

  function move(index: number, offset: number) {
    const next = [...ids];
    const [id] = next.splice(index, 1);
    next.splice(index + offset, 0, id);
    setDraft(next);
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent className="max-w-md" fixedHeader={<DialogTitle>Employee order</DialogTitle>}>
        {changedElsewhere ? (
          <p role="alert" className="p-4 text-sm">The team or its order changed. Reopen employee order to see the latest list.</p>
        ) : (
          <Reorder.Group
            axis="y"
            layoutScroll
            values={ids}
            onReorder={setDraft}
            aria-label="Schedule employees"
            className="min-h-0 overflow-y-auto overscroll-contain divide-y px-2"
          >
            {ids.map((id, index) => (
              <EmployeeOrderRow
                key={id}
                employee={byId.get(id)!}
                index={index}
                count={ids.length}
                disabled={save.isPending}
                onMove={move}
              />
            ))}
          </Reorder.Group>
        )}
        {save.isError && !changedElsewhere && (
          <p role="alert" className="max-h-20 overflow-y-auto px-4 py-2 text-sm text-destructive [overflow-wrap:anywhere]">{save.error.message}</p>
        )}
        <div className="flex items-center justify-between flex-wrap gap-2 shrink-0 border-t p-3">
          <Button size="sm" variant="ghost" disabled={save.isPending || changedElsewhere} onClick={() => setDraft(null)}>
            <RotateCcw /> Reset
          </Button>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button size="sm" disabled={save.isPending || !hasChanges || changedElsewhere}
              onClick={() => save.mutate({ expectedIds: original, employeeIds: draft })}>
              {save.isPending ? "Saving..." : "Save order"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function EmployeeOrderRow({ employee, index, count, disabled, onMove }: {
  employee: Employee;
  index: number;
  count: number;
  disabled: boolean;
  onMove: (index: number, offset: number) => void;
}) {
  const controls = useDragControls();
  const reducedMotion = useReducedMotion();
  return (
    <Reorder.Item
      value={employee.id}
      dragListener={false}
      dragControls={controls}
      whileDrag={{ boxShadow: "0 2px 8px #0002" }}
      transition={reducedMotion ? { duration: 0 } : undefined}
      className="relative flex items-center gap-1 bg-background py-1"
      data-testid={`order-employee-${employee.id}`}
    >
      <span
        className="grid size-10 shrink-0 touch-none select-none place-items-center text-muted-foreground cursor-grab active:cursor-grabbing"
        onPointerDown={event => { if (!disabled) controls.start(event); }}
        title={`Drag ${employee.name}`}
      >
        <GripVertical className="size-5" />
      </span>
      <EmployeeAvatar name={employee.name} color={employee.color} size="sm" />
      <div className="min-w-0 flex-1 pl-1 [overflow-wrap:anywhere]">
        <div className="text-sm font-medium">{employee.name}</div>
        <div className="text-xs text-muted-foreground">{employee.role}</div>
      </div>
      <Button size="icon" variant="ghost" className="size-10 shrink-0" aria-label={`Move ${employee.name} up`}
        disabled={disabled || index === 0} onClick={() => onMove(index, -1)}><ArrowUp /></Button>
      <Button size="icon" variant="ghost" className="size-10 shrink-0" aria-label={`Move ${employee.name} down`}
        disabled={disabled || index === count - 1} onClick={() => onMove(index, 1)}><ArrowDown /></Button>
    </Reorder.Item>
  );
}
