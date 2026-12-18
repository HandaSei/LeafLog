import { useState } from "react";
import { useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { Bell, CheckCheck, Clock, MessageSquare, AlertTriangle, UserCheck, ChevronRight, CreditCard } from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Notification } from "@shared/schema";
import { isTimesheetAlert, type TimesheetTarget } from "@shared/employee-notes";

const icons: Record<string, typeof Bell> = {
  "employee-note": MessageSquare,
  "approval-needed": UserCheck,
  "employee-late": Clock,
  "early-clock-out": AlertTriangle,
  "subscription-trial-expired": CreditCard,
};

export function useUnreadCount(enabled = true) {
  const { data } = useQuery<{ count: number }>({
    queryKey: ["/api/notifications/unread-count"],
    enabled,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchInterval: enabled ? 60_000 : false,
  });
  return data?.count ?? 0;
}

export function NotificationList({ onClose, unreadCount, mobile }: {
  onClose: () => void;
  unreadCount: number;
  mobile?: boolean;
}) {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [unread, setUnread] = useState(false);
  const [limit, setLimit] = useState(50);
  const { data = [], isLoading, isError, refetch } = useQuery<Notification[]>({
    queryKey: ["/api/notifications", { unread, limit }],
    queryFn: async () => (await apiRequest("GET", `/api/notifications?unread=${unread}&limit=${limit}`)).json(),
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 30_000,
  });
  const markRead = useMutation({
    mutationFn: (id: number | "all") => apiRequest("PATCH",
      id === "all" ? "/api/notifications/read-all" : `/api/notifications/${id}/read`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
      queryClient.invalidateQueries({ queryKey: ["/api/notifications/unread-count"] });
    },
    onError: () => toast({ title: "Could not mark notifications as read", variant: "destructive" }),
  });

  const open = useMutation({
    mutationFn: async (item: Notification): Promise<TimesheetTarget> => {
      const res = await apiRequest("GET", `/api/notifications/${item.id}/timesheet`);
      return res.json();
    },
    onSuccess: (target, item) => {
      if (!item.read) markRead.mutate(item.id);
      // A recently received alert can be newer than a cached, inactive week.
      queryClient.invalidateQueries({ queryKey: ["/api/steepin/entries", "range"] });
      queryClient.invalidateQueries({ queryKey: ["/api/employee-notes"] });
      queryClient.invalidateQueries({ queryKey: ["/api/employees"], exact: true });
      navigate("/timesheets", { state: { timesheetTarget: target } });
      onClose();
    },
    onError: (err: Error, item) => {
      const unavailable = err.message.startsWith("404:");
      if (unavailable && !item.read) markRead.mutate(item.id);
      toast({ title: unavailable ? "Timesheet unavailable" : "Could not open timesheet",
        description: unavailable ? "The record may have been removed, archived or outside your plan's history." : "Please try again.",
        variant: "destructive" });
    },
  });
  return (
    <div className="text-foreground">
      <div className={`flex items-center justify-between gap-2 px-4 py-2.5 ${mobile ? "pr-12" : ""}`}>
        <h3 className="text-sm font-semibold">Notifications</h3>
        {unreadCount > 0 && (
          <Button size="sm" variant="ghost" className="gap-1 px-1 text-xs text-primary"
            onClick={() => markRead.mutate("all")} disabled={markRead.isPending}
            data-testid="button-mark-all-read"><CheckCheck className="h-4 w-4" />Mark all read</Button>
        )}
      </div>
      <div className="flex gap-4 border-b px-4 text-xs font-medium">
        {[false, true].map(onlyUnread => (
          <button key={String(onlyUnread)} type="button" aria-pressed={unread === onlyUnread}
            className={`border-b-2 px-1 pb-2 pt-1 ${onlyUnread === unread ? "border-primary text-foreground" : "border-transparent text-muted-foreground"}`}
            onClick={() => { setUnread(onlyUnread); setLimit(50); }}>
            {onlyUnread ? `Unread (${unreadCount})` : "All"}
          </button>
        ))}
      </div>
      <div className="max-h-[min(58dvh,480px)] overflow-y-auto overscroll-contain">
        {isLoading ? <p className="p-4 text-center text-sm text-muted-foreground">Loading...</p>
          : isError ? <div className="p-4 text-center"><Button variant="outline" onClick={() => refetch()}>Retry</Button></div>
          : !data.length ? <p className="p-6 text-center text-sm text-muted-foreground">{unread ? "No unread notifications" : "No notifications yet"}</p>
          : data.map(item => {
            const Icon = icons[item.type] ?? Bell;
            const target = isTimesheetAlert(item.type) ? "Timesheet"
              : item.type === "subscription-trial-expired" ? "Subscription" : null;
            return (
              <button key={item.id} type="button" disabled={open.isPending} data-testid={`notification-item-${item.id}`}
                className={`flex w-full gap-3 border-b px-4 py-3 text-left transition-colors last:border-0 hover:bg-muted/60 focus-visible:bg-muted ${item.read ? "" : "bg-primary/5"}`}
                onClick={() => {
                  if (target === "Timesheet") return open.mutate(item);
                  if (!item.read) markRead.mutate(item.id);
                  if (target === "Subscription") {
                    navigate("/settings", { state: { subscription: true } });
                    onClose();
                  }
                }}>
                <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${item.read ? "text-muted-foreground" : "text-primary"}`} />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className="flex items-center justify-between gap-2 text-sm font-semibold leading-tight">
                    {item.title}
                    {!item.read && <span aria-label="Unread" className="h-2 w-2 shrink-0 rounded-full bg-primary" />}
                  </span>
                  <span className="mt-1 block whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">{item.message}</span>
                  <span className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
                    {item.createdAt && formatDistanceToNow(new Date(item.createdAt), { addSuffix: true })}
                    {target && <span className="inline-flex items-center gap-0.5 font-medium text-primary">
                      {open.isPending && open.variables.id === item.id ? "Opening..." : target}<ChevronRight className="h-3 w-3" />
                    </span>}
                  </span>
                </span>
              </button>
            );
          })}
        {data.length === limit && limit < 250 && <Button variant="ghost" className="w-full" onClick={() => setLimit(limit + 50)}>Show more</Button>}
      </div>
    </div>
  );
}

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const unreadCount = useUnreadCount();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Notifications" className="relative h-8 w-8" data-testid="button-notification-bell">
          <Bell className="h-4 w-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white" data-testid="badge-notification-count">
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(23rem,calc(100vw-2rem))] p-0" data-testid="popover-notifications">
        <NotificationList onClose={() => setOpen(false)} unreadCount={unreadCount} />
      </PopoverContent>
    </Popover>
  );
}
