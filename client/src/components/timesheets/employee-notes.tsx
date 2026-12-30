import { useEffect, useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import { punchLabel } from "@shared/shift-time";
import { useAuth } from "@/lib/auth";
import { CheckCheck, Eye, EyeOff, RotateCcw } from "lucide-react";
import type { EmployeeNote } from "@shared/schema";
import { noteActionLabel, type NoteChange } from "@shared/employee-notes";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";

export async function fetchEmployeeNotes(from: string, to: string): Promise<EmployeeNote[]> {
  const res = await apiRequest("GET", `/api/employee-notes?from=${from}&to=${to}&includeHidden=true`);
  return res.json();
}

export function EmployeeNotes({ notes, focusId }: { notes: EmployeeNote[]; focusId?: number }) {
  const { toast } = useToast();
  const { zone } = useAuth();
  const focus = useRef<HTMLDivElement>(null);
  const hasTarget = notes.some(note => note.id === focusId);
  useEffect(() => {
    if (!hasTarget) return;
    const frame = requestAnimationFrame(() => focus.current?.scrollIntoView({ block: "center" }));
    return () => cancelAnimationFrame(frame);
  }, [focusId, hasTarget]);

  const change = useMutation({
    mutationFn: async ({ id, patch }: { id: number; patch: NoteChange }) => {
      const res = await apiRequest("PATCH", `/api/employee-notes/${id}`, patch);
      return res.json() as Promise<Pick<EmployeeNote, "id" | "hidden" | "resolved">>;
    },
    onSuccess: async updated => {
      const key = { queryKey: ["/api/employee-notes"] };
      await queryClient.cancelQueries(key);
      queryClient.setQueriesData<EmployeeNote[]>(key, old => old?.map(note =>
        note.id === updated.id ? { ...note, ...updated } : note));
      void queryClient.invalidateQueries(key);
    },
    onError: () => toast({ title: "Could not update employee note", variant: "destructive" }),
  });

  return notes.map(note => (
    <div key={note.id} ref={note.id === focusId ? focus : undefined}
      data-testid={`employee-note-${note.id}`}
      className={`mb-2 rounded-md border bg-background/70 p-2.5 text-sm ${note.id === focusId ? "border-primary ring-1 ring-primary" : "border-border"}`}>
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
        <span className="font-semibold">Employee {note.hidden ? "note hidden" : "note"}</span>
        <span className="text-muted-foreground">{noteActionLabel(note.type)} · {punchLabel(new Date(note.timestamp), zone)}</span>
      </div>
      {!note.hidden && <p className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{note.body}</p>}
      <div className="mt-1.5 flex flex-wrap items-center justify-end gap-1">
        {note.resolved && <span className="mr-auto inline-flex items-center gap-1 text-xs font-medium text-primary">
          <CheckCheck className="h-3.5 w-3.5" />Resolved
        </span>}
        {!note.hidden && <Button variant="ghost" size="sm" className="h-8 gap-1 px-2 text-xs"
          data-testid={`resolve-employee-note-${note.id}`} disabled={change.isPending}
          onClick={() => change.mutate({ id: note.id, patch: { resolved: !note.resolved } })}>
          {note.resolved ? <RotateCcw className="h-3.5 w-3.5" /> : <CheckCheck className="h-3.5 w-3.5" />}
          {note.resolved ? "Reopen" : "Resolve"}
        </Button>}
        <Button variant="ghost" size="sm" className="h-8 gap-1 px-2 text-xs text-muted-foreground"
          data-testid={`hide-employee-note-${note.id}`} disabled={change.isPending}
          title={note.hidden ? "Show on timesheet" : "Hide from timesheet, keep in employee note reports"}
          onClick={() => change.mutate({ id: note.id, patch: { hidden: !note.hidden } })}>
          {note.hidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
          {note.hidden ? "Show" : "Hide"}
        </Button>
      </div>
    </div>
  ));
}
