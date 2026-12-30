import { localClock, workZone, punchLabel } from "@shared/shift-time";
import { memo, useState, useMemo, useEffect, useRef, useCallback } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient, getQueryFn } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useRefreshOnVisibility, type VisibilityRefreshReason } from "@/hooks/use-refresh-on-visibility";
import { useEntriesSync } from "@/hooks/use-entries-sync";
import { useLocation } from "wouter";
import { format } from "date-fns";
import type { TimeEntry } from "@shared/schema";
import type { KioskEmployee as Employee } from "@shared/kiosk-offline";
import { offlineProtocol } from "@/lib/kiosk-vault";
import { enrollRestoreKey } from "@/lib/kiosk-identity";
import { cachedRoster, prepareRoster, verifyOffline } from "@/lib/kiosk-roster";
import { useAuth } from "@/lib/auth";
import { getDeviceName, getOrCreateDeviceId } from "@/lib/device";
import { isActiveUnarchivedEmployee } from "@/lib/employees";
import {
  addToQueue,
  shouldQueueAction,
  processQueue,
  pendingActions,
  removeCachedNotes,
  cacheEntries,
  getCachedEntries,
} from "@/lib/offline-queue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { PasscodeDialog } from "@/components/steepin/passcode-dialog";
import { cacheSteepInTheme, readCachedSteepInTheme, steepInThemeKey } from "@/lib/steepin-theme";
import { steepInPalettes } from "@/lib/steepin-palette";
import { resolveSteepInTheme, type SteepInTheme } from "@shared/steepin-theme";
import {
  LogIn, LogOut, Coffee, ArrowLeft, Search, Timer, WifiOff, CloudUpload, RefreshCw, ChevronRight, Leaf,
} from "lucide-react";



// Performance Optimization: Memoized Background
const BackgroundVector = memo(({ isDark }: { isDark: boolean }) => {
  const t = isDark ? steepInPalettes.dark : steepInPalettes.light;
  return (
    <div className="absolute inset-0 pointer-events-none z-0 overflow-hidden">
      <img
        src={t.bgImage}
        alt=""
        className="absolute inset-0 w-full h-full object-cover object-center"
        style={{ minWidth: "100%", minHeight: "100%" }}
        draggable={false}
        fetchPriority="high"
        loading="eager"
      />
      {isDark && (
        <div className="absolute inset-0" style={{ backgroundColor: "rgba(0,0,0,0.15)" }} />
      )}
    </div>
  );
});
BackgroundVector.displayName = "BackgroundVector";

const EmployeeCard = memo(({ emp, onClick, isDark, isMobile = false }: { emp: Employee; onClick: (e: Employee) => void; isDark: boolean; isMobile?: boolean }) => {
  const initial = emp.name.charAt(0).toUpperCase();
  const borderColor = isDark ? "rgba(170,100,55,0.75)" : "rgba(70,110,65,0.65)";
  const circleBorder = isDark ? "rgba(180,110,60,0.8)" : "rgba(70,110,65,0.7)";
  const glassBg = isDark ? "rgba(40,28,20,0.68)" : "rgba(242,247,238,0.76)";
  const nameColor = isDark ? "#F0E0CC" : "#2E4028";
  const defaultSubtitleColor = isDark ? "#E0A860" : "#4A7245";
  const initialColor = isDark ? "#EEBC80" : "#2E4028";
  const hasRole = !!(emp.role && emp.role.trim());
  const subtitleText = hasRole ? emp.role : "Loose leaf";
  const subtitleColor = hasRole ? (emp.color || defaultSubtitleColor) : defaultSubtitleColor;

  if (isMobile) {
    return (
      <button
        onClick={() => onClick(emp)}
        className="group w-full flex items-center gap-4 px-5 py-4 rounded-xl transition-colors duration-150 active:scale-[0.98]"
        style={{ backgroundColor: glassBg, border: `1.5px solid ${borderColor}` }}
        data-testid={`card-employee-${emp.id}`}
      >
        <div
          className="w-14 h-14 rounded-full flex items-center justify-center shrink-0"
          style={{ border: `1.5px solid ${circleBorder}`, backgroundColor: "transparent" }}
        >
          <span className="text-xl font-light tracking-wide" style={{ color: initialColor, fontFamily: "Georgia, 'Times New Roman', serif" }}>{initial}</span>
        </div>
        <div className="text-left min-w-0">
          <h3 className="text-base font-medium tracking-wide truncate" style={{ color: nameColor }}>{emp.name}</h3>
          <p className="text-sm font-light tracking-wider" style={{ color: subtitleColor }}>{subtitleText}</p>
        </div>
      </button>
    );
  }

  return (
    <button
      onClick={() => onClick(emp)}
      className="group relative w-full rounded-xl transition-[transform,background-color] duration-150 active:scale-[0.97] hover:scale-[1.02] transform-gpu"
      style={{ backgroundColor: glassBg, border: `1.5px solid ${borderColor}`, height: 'clamp(9rem, 32vh, 17rem)' }}
      data-testid={`card-employee-${emp.id}`}
    >
      <div className="h-full w-full flex flex-col items-center justify-center"
        style={{ gap: 'clamp(0.2rem, 1.5vh, 1rem)', padding: 'clamp(0.5rem, 2vh, 1.25rem)' }}>
        <div
          className="rounded-full flex items-center justify-center shrink-0"
          style={{
            width: 'clamp(3rem, 17vh, 6rem)',
            height: 'clamp(3rem, 17vh, 6rem)',
            border: `1.5px solid ${circleBorder}`,
            backgroundColor: "transparent",
          }}
        >
          <span style={{ fontSize: 'clamp(1.1rem, 7vh, 2.5rem)', color: initialColor, fontFamily: "Georgia, 'Times New Roman', serif", fontWeight: 300, letterSpacing: '0.05em' }}>{initial}</span>
        </div>
        <div className="text-center shrink-0">
          <h3 style={{ fontSize: 'clamp(0.7rem, 3.5vh, 1.1rem)', color: nameColor, fontWeight: 500, letterSpacing: '0.05em', lineHeight: 1.2, margin: 0 }}>
            {emp.name}
          </h3>
          <p style={{ fontSize: 'clamp(0.6rem, 2.5vh, 0.82rem)', color: subtitleColor, fontWeight: 300, letterSpacing: '0.1em', marginTop: '0.2em' }}>
            {subtitleText}
          </p>
        </div>
      </div>
    </button>
  );
});
EmployeeCard.displayName = "EmployeeCard";

interface BreakPolicy {
  paidBreakMinutes: number | null;
  maxBreakMinutes: number | null;
}

type ActionType = "clock-in" | "clock-out" | "break-start" | "break-end";
const VISIBLE_STATUS_REFRESH_MAX_AGE_MS = 30 * 1000;

export default function SteepInPage() {
  const { exitSteepIn, isSteepIn, user, kioskSessionReady, zone } = useAuth();
  const { data: authState, isLoading: authLoading } = useQuery<any>({
    queryKey: ["/api/auth/me"],
    queryFn: getQueryFn({ on401: "returnNull" }),
    enabled: kioskSessionReady,
  });
  const [, setLocation] = useLocation();
  const [selectedEmployee, setSelectedEmployee] = useState<Employee | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [passcode, setPasscode] = useState("");
  const [passcodeDialogOpen, setPasscodeDialogOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<ActionType | null>(null);
  const [exitDialogOpen, setExitDialogOpen] = useState(false);
  const [exitUsername, setExitUsername] = useState("");
  const [exitPassword, setExitPassword] = useState("");
  const [noteText, setNoteText] = useState("");
  const [reClockData, setReClockData] = useState<{ lastClockOutTime: string; lastClockOutId: number; lastClockOutDate: string; minutesSince: number } | null>(null);
  const [reClockDialogOpen, setReClockDialogOpen] = useState(false);
  const [reClockPasscode, setReClockPasscode] = useState("");
  const [deviceLocked, setDeviceLocked] = useState(true);
  const [introDialogOpen, setIntroDialogOpen] = useState(false);
  const lockPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const { toast } = useToast();
  const lastMutationTsRef = useRef<number>(0);

  const [liveTime, setLiveTime] = useState(() => localClock(Date.now(), zone).time);
  const updateLiveTime = useCallback(() => {
    setLiveTime(localClock(Date.now(), zone).time);
  }, [zone]);

  useEffect(() => {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const clearScheduledTick = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
    };

    const scheduleNext = () => {
      const now = new Date();
      const msUntilNextMinute =
        60000 - (now.getSeconds() * 1000 + now.getMilliseconds());
      timeoutId = setTimeout(() => {
        updateLiveTime();
        scheduleNext();
      }, msUntilNextMinute);
    };

    const catchUpAndReschedule = () => {
      updateLiveTime();
      clearScheduledTick();
      scheduleNext();
    };

    catchUpAndReschedule();

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        catchUpAndReschedule();
      }
    };

    const handleResume = () => {
      catchUpAndReschedule();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleResume);
    window.addEventListener("pageshow", handleResume);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleResume);
      window.removeEventListener("pageshow", handleResume);
      clearScheduledTick();
    };
  }, [updateLiveTime]);

  // Bootstrap refreshes this cache after a fast, cached login. The live clock
  // already re-renders once a minute, including at automatic theme boundaries.
  const { data: themeSettings } = useQuery<SteepInTheme>({
    queryKey: steepInThemeKey,
    enabled: false,
    placeholderData: readCachedSteepInTheme,
  });
  const mode = resolveSteepInTheme(themeSettings ?? readCachedSteepInTheme());
  const isDark = mode === "dark" || mode === "classic-dark";
  const classic = mode === "classic-dark" || mode === "classic-light";
  const font = classic ? "font-sans" : "font-serif";
  const t = steepInPalettes[mode];

  const ownerId = user?.id ?? authState?.user?.id;
  const isActive = isSteepIn || (!!authState?.authenticated && !!authState?.steepinMode);

  const { data: employees, isLoading: empsLoading } = useQuery<Employee[]>({
    queryKey: ["/api/steepin/employees", ownerId],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/steepin/employees?offline=" + await offlineProtocol());
      if (!res.ok) throw new Error("Failed to fetch employees");
      const data = await res.json();
      return Array.isArray(data) ? data : [];
    },
    enabled: isActive && !!ownerId && kioskSessionReady,
    initialData: () => ownerId ? cachedRoster(ownerId) : undefined,
    initialDataUpdatedAt: 0,
    staleTime: 300000,
  });

  const hasEmployees = !!(employees && employees.length > 0);

  const { 
    data: entries = [], 
    isLoading: entriesLoading, 
    refetch: refetchEntries,
    dataUpdatedAt: entriesUpdatedAt,
  } = useQuery<TimeEntry[]>({
    queryKey: ["/api/steepin/entries", selectedEmployee?.id?.toString() || ""],
    // Keep the last valid list while AuthProvider recovers the session.
    // A 401 is not an empty shift history.
    queryFn: async ({ queryKey }) => {
      const response = await apiRequest("GET", `/api/steepin/entries/${queryKey[1]}?zone=${encodeURIComponent(zone)}`);
      return response.json();
    },
    enabled: isActive && !!selectedEmployee && kioskSessionReady,
    initialData: () => {
      if (selectedEmployee && authState?.steepinEntries) {
        return authState.steepinEntries[selectedEmployee.id.toString()];
      }
      if (selectedEmployee) {
        return getCachedEntries(selectedEmployee.id) as TimeEntry[] | undefined;
      }
      return undefined;
    },
    staleTime: 60000,
    // Retry failed fetches when coming back online
    retry: (failureCount, error: any) => {
      // Don't retry if offline - will be handled by visibility/online handlers
      if (!navigator.onLine || error?.message?.startsWith("401:")) return false;
      // Retry up to 3 times when online
      return failureCount < 3;
    },
    retryDelay: 1000,
  });

  const { data: breakPolicy } = useQuery<BreakPolicy>({
    queryKey: ["/api/settings/break-policy"],
    queryFn: getQueryFn({ on401: "returnNull" }),
    enabled: isActive && kioskSessionReady,
  });

  const employeeIds = useMemo(() => employees?.map(e => e.id) ?? [], [employees]);
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [pendingCount, setPendingCount] = useState(() => ownerId ? pendingActions(ownerId, employeeIds) : 0);

  useEffect(() => {
    if (!isActive || !ownerId || !employees || (isOnline && !kioskSessionReady)) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout>;
    const prepare = async () => {
      try { removeCachedNotes(); } catch { /* Don't block the offline roster on an old entries cache. */ }
      try {
        await prepareRoster(ownerId, employees, controller.signal);
      } catch {
        if (!controller.signal.aborted && navigator.onLine) retry = setTimeout(prepare, 30000);
      }
    };
    void prepare();
    return () => { controller.abort(); clearTimeout(retry); };
  }, [isActive, ownerId, employees, isOnline, kioskSessionReady]);

  useEffect(() => {
    if (selectedEmployee) {
      cacheEntries(selectedEmployee.id, entries);
    }
  }, [selectedEmployee, entries]);


  const [manualEntriesRefreshPending, setManualEntriesRefreshPending] = useState(false);

  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  // Refresh entries when app becomes visible (user returns to device)
  // MULTI-DEVICE STALE STATE FIX:
  // When an employee switches between devices (e.g., clocks in on Device A, 
  // starts break on Device B, then returns to Device A to end break), 
  // Device A would show stale cached data unless refreshed.
  // 
  // This hook triggers a refresh when:
  // 1. The app becomes visible again (user returns to this device)
  // 2. The connection comes back online
  // 3. It's been at least 3 seconds since the last refresh (throttling)
  //
  // Offline mode is preserved:
  // - No refresh attempts when offline
  // - Initial data still comes from localStorage cache
  // - Optimistic UI updates continue to work
  // Tracks employee-facing verification only. Routine live sync and reconnect
  // refreshes keep data accurate without showing the warning banner.
  const [statusVerificationStartedAt, setStatusVerificationStartedAt] = useState<number>(0);
  const prevSelectedEmpRef = useRef<number | null>(null);

  const refreshEntriesSafely = useCallback(async (options?: { showVerification?: boolean }) => {
    if (!selectedEmployee || !isActive || !kioskSessionReady) return;
    if (!navigator.onLine) return;

    if (options?.showVerification) {
      setStatusVerificationStartedAt(Date.now());
    }

    try {
      await refetchEntries({ cancelRefetch: false });
    } catch (error) {
      console.debug("[SteepIn] Refresh failed:", error);
    }
  }, [selectedEmployee, isActive, refetchEntries, kioskSessionReady]);

  useEffect(() => {
    if (!kioskSessionReady) {
      prevSelectedEmpRef.current = null;
      setStatusVerificationStartedAt(0);
      return;
    }
    const empId = selectedEmployee?.id ?? null;
    if (empId && empId !== prevSelectedEmpRef.current) {
      if (isActive && navigator.onLine) {
        // Always refetch on selection so we never trust the cached snapshot
        // for actionable decisions — another device may have updated the
        // employee's status while this kiosk was idle.
        void refreshEntriesSafely({ showVerification: true });
      } else {
        setStatusVerificationStartedAt(0);
      }
    } else if (!empId) {
      setStatusVerificationStartedAt(0);
    }
    prevSelectedEmpRef.current = empId;
  }, [selectedEmployee, isActive, kioskSessionReady, refreshEntriesSafely]);

  // True only for visible verification windows, not routine background fetches.
  // This still locks actions when data could be stale, without flashing on every
  // SSE reconnect or quiet refetch.
  const isVerifyingStatus =
    isOnline &&
    !!selectedEmployee &&
    (!kioskSessionReady || (statusVerificationStartedAt > 0 &&
      (!entriesUpdatedAt || entriesUpdatedAt < statusVerificationStartedAt)));

  const handleManualEntriesRefresh = useCallback(async () => {
    setManualEntriesRefreshPending(true);
    try {
      await refreshEntriesSafely();
    } finally {
      setManualEntriesRefreshPending(false);
    }
  }, [refreshEntriesSafely]);

  const handleVisibleRefresh = useCallback(async (reason: VisibilityRefreshReason) => {
    const dataAge = entriesUpdatedAt ? Date.now() - entriesUpdatedAt : Number.POSITIVE_INFINITY;
    const showVerification =
      reason === "online" ||
      dataAge > VISIBLE_STATUS_REFRESH_MAX_AGE_MS;

    await refreshEntriesSafely({ showVerification });
  }, [entriesUpdatedAt, refreshEntriesSafely]);

  useRefreshOnVisibility({
    onVisible: handleVisibleRefresh,
    minInterval: 3000,
    enabled: isActive && !!selectedEmployee,
  });

  const { isConnected: isSyncConnected } = useEntriesSync({
    employeeId: selectedEmployee?.id ?? null,
    onConnected: () => refreshEntriesSafely(),
    onUpdateDetected: async () => {
      console.debug("[SteepIn] SSE update detected, refreshing...");
      await refreshEntriesSafely();
      if (Date.now() - lastMutationTsRef.current > 3000) {
        toast({
          title: "Status Updated",
          description: "Employee status was updated from another device",
          duration: 2000,
        });
      }
    },
    enabled: isActive && isOnline && kioskSessionReady && !!selectedEmployee,
  });

  useEffect(() => {
    if (!isActive || !ownerId || !employees || (isOnline && !kioskSessionReady)) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const syncActions = async () => {
      let conflictCount = 0;
      const count = await processQueue(ownerId, employeeIds, (_action, success, errorMessage) => {
        if (!success && errorMessage) {
          conflictCount++;
          toast({
            title: "Action Failed",
            description: errorMessage,
            variant: "destructive",
          });
        }
      }).catch(() => 0);
      if (cancelled) return;
      const pending = pendingActions(ownerId, employeeIds);
      setPendingCount(pending);
      if (pending && isOnline) timer = setTimeout(syncActions, 30000);
      if (count > 0 && conflictCount === 0) {
        toast({
          title: "Synced",
          description: `${count} queued action${count > 1 ? "s" : ""} uploaded`,
        });
      }
    };
    void syncActions();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [isActive, isOnline, ownerId, employeeIds, pendingCount, kioskSessionReady]);

  useEffect(() => {
    if (!authLoading && !isActive) {
      // When offline with cached employees, keep SteepIn open — the auth
      // server is unreachable but the device was a valid kiosk.
      if (!isOnline && hasEmployees) return;
      setLocation("/login");
    }
  }, [authLoading, isActive, isOnline, hasEmployees, setLocation]);

  // Background prefetch of entries for every employee on the kiosk roster so
  // when an employee taps their card the action screen opens with buttons
  // already enabled — no isVerifyingStatus wait. Uses a single batched
  // /api/steepin/entries/batch round trip instead of N per-employee fetches
  // (which previously caused a 13× request storm on initial mount when the
  // bootstrap was taken before SteepIn mode was activated).
  const prefetchedFor = useRef<string>("");
  useEffect(() => {
    if (!isActive || !isOnline || !kioskSessionReady || !employees || employees.length === 0) return;
    const sig = employees.map((e) => e.id).sort().join(",");
    if (sig === prefetchedFor.current) return;

    // Skip if every employee's cache is already fresh (within staleTime). This
    // covers the case where bootstrap pre-populated all entries.
    const STALE_MS = 60000;
    const now = Date.now();
    const allFresh = employees.every((emp) => {
      const state = queryClient.getQueryState([
        "/api/steepin/entries",
        emp.id.toString(),
      ]);
      return state && state.data !== undefined && now - state.dataUpdatedAt < STALE_MS;
    });
    if (allFresh) {
      prefetchedFor.current = sig;
      return;
    }

    prefetchedFor.current = sig;

    const run = async () => {
      try {
        const res = await apiRequest("GET", `/api/steepin/entries/batch?zone=${encodeURIComponent(zone)}`);
        if (!res.ok) return;
        const data = (await res.json()) as Record<string, TimeEntry[]>;
        for (const [empId, entries] of Object.entries(data)) {
          queryClient.setQueryData(
            ["/api/steepin/entries", empId],
            entries,
          );
        }
      } catch {
        // Best-effort prefetch; the per-employee endpoint is the fallback when
        // the user actually taps a card.
      }
    };
    if (typeof (window as any).requestIdleCallback === "function") {
      const id = (window as any).requestIdleCallback(() => { void run(); }, { timeout: 2000 });
      return () => (window as any).cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(() => { void run(); }, 0);
    return () => window.clearTimeout(id);
  }, [employees, isActive, isOnline, kioskSessionReady, zone]);

  useEffect(() => {
    if (!isActive || !isOnline || !ownerId || !kioskSessionReady) return;

    const deviceId = getOrCreateDeviceId();
    const deviceName = getDeviceName();

    apiRequest("POST", "/api/devices/register", { deviceId, deviceName })
      .then(async res => {
        const device = await res.json();
        if (device.canEnrollRestoreKey && device.ownerAccountId === ownerId) {
          // Don't block the clock on key storage. Failed enrollment can
          // retry the next time this device registers or reconnects.
          void enrollRestoreKey(ownerId, deviceId).catch(() => {});
        }
        const introKey = "leaflog_steepin_intro_shown";
        if (!localStorage.getItem(introKey)) {
          localStorage.setItem(introKey, "1");
          setIntroDialogOpen(true);
        }
      })
      .catch((error: Error) => {
        if (error.message.includes("Rinse supports one SteepIn device")) {
          toast({
            title: "SteepIn device limit reached",
            description: "Exit SteepIn on the current Rinse device or delete it in Settings before using another device.",
            variant: "destructive",
          });
        }
      });

    let latestCheck = 0;
    async function checkDevice() {
      const request = ++latestCheck;
      try {
        const res = await apiRequest("GET", `/api/devices/check?deviceId=${encodeURIComponent(deviceId)}`);
        if (res.ok) {
          const data = await res.json();
          if (request !== latestCheck) return;
          setDeviceLocked(!!data.isLocked);
          const next: SteepInTheme | undefined = data.steepinThemeSettings;
          if (next) {
            const current = queryClient.getQueryData<SteepInTheme>(steepInThemeKey);
            if (!current || current.mode !== next.mode || current.dayTheme !== next.dayTheme ||
              current.nightTheme !== next.nightTheme || current.dayStartHour !== next.dayStartHour ||
              current.nightStartHour !== next.nightStartHour) {
              cacheSteepInTheme(next);
              queryClient.setQueryData(steepInThemeKey, next);
            }
          }
        }
      } catch (_) {}
    }

    checkDevice();

    const startPolling = () => {
      if (lockPollRef.current) return;
      lockPollRef.current = setInterval(checkDevice, 30000);
    };
    const stopPolling = () => {
      if (lockPollRef.current) {
        clearInterval(lockPollRef.current);
        lockPollRef.current = null;
      }
    };

    if (typeof document === "undefined" || document.visibilityState === "visible") {
      startPolling();
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        // Catch up immediately on wake, then resume polling.
        checkDevice();
        startPolling();
      } else {
        stopPolling();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      latestCheck++;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      stopPolling();
    };
  }, [isActive, isOnline, ownerId, kioskSessionReady]);

  const actionMutation = useMutation({
    networkMode: "always",
    gcTime: 0,
    mutationFn: async ({ employeeId, type, passcode, notes, reClockAction, skipReClockCheck }: { employeeId: number; type: ActionType; passcode: string; notes?: string; reClockAction?: string; skipReClockCheck?: boolean }) => {
      if (!ownerId) throw new Error("Cannot identify the business for this punch.");
      const actionId = crypto.randomUUID?.() ?? Date.now() + "-" + Math.random().toString(36).slice(2);
      const now = new Date();
      try {
        if (!navigator.onLine) throw new Error("Network offline");
        const res = await apiRequest("POST", "/api/steepin/action", { deviceZone: workZone(), ownerId, actionId, employeeId, type, passcode, notes: notes || undefined, reClockAction, skipReClockCheck });
        // A dropped connection while reading the reply must retry the same ID.
        const result = await res.json();
        lastMutationTsRef.current = Date.now();
        return result;
      } catch (error) {
        if (!shouldQueueAction(error)) throw error;

        const emp = employees?.find((e) => e.id === employeeId);
        if (!emp || !await verifyOffline(ownerId, emp, passcode)) {
          throw new Error("Invalid passcode");
        }

        await addToQueue(ownerId, {
          id: actionId,
          employeeId,
          type,
          passcode,
          notes: notes || undefined,
          timestamp: now.toISOString(),
          date: localClock(now, zone).date,
          deviceZone: workZone(),
        }, !!emp.pinVersion);

        setPendingCount((c) => c + 1);
        return { _queued: true, type };
      }
    },
    // Instant optimistic UI: append the entry to the cache BEFORE the network
    // round-trip so the kiosk feels immediate. We snapshot the previous list so
    // onError can roll back, and we skip optimistic for ONLINE clock-ins
    // because the server may transform them into reClockDetected/reClockHandled
    // (delete + recreate) which our naive append would model incorrectly.
    onMutate: async (variables) => {
      const key = ["/api/steepin/entries", variables.employeeId.toString()];
      await queryClient.cancelQueries({ queryKey: key });
      const prevEntries = queryClient.getQueryData<TimeEntry[]>(key);

      const skipOptimistic = navigator.onLine && variables.type === "clock-in";
      let optimisticId: number | null = null;
      if (!skipOptimistic) {
        const now = new Date();
        optimisticId = -now.getTime();
        const optimisticEntry: TimeEntry = {
          id: optimisticId,
          employeeId: variables.employeeId,
          type: variables.type,
          timestamp: now,
          date: variables.type === "clock-in" ? localClock(now, zone).date : prevEntries?.at(-1)?.date ?? localClock(now, zone).date,
          role: null,
          notes: null,
          source: "employee",
          isUnpaid: false,
        };
        queryClient.setQueryData<TimeEntry[]>(
          key,
          (old) => [...(old || []), optimisticEntry],
        );
      }
      return { prevEntries, optimisticId, queryKey: key };
    },
    onSuccess: (data, variables, context) => {
      const key = context?.queryKey ?? ["/api/steepin/entries", variables.employeeId.toString()];

      if (data.alreadyRecorded) {
        void queryClient.invalidateQueries({ queryKey: key });
        setPasscode("");
        setPasscodeDialogOpen(false);
        setPendingAction(null);
        setNoteText("");
        return;
      }

      if (data._queued) {
        const labels: Record<ActionType, string> = {
          "clock-in": "Clocked In",
          "clock-out": "Clocked Out",
          "break-start": "Break Started",
          "break-end": "Break Ended",
        };
        toast({
          title: `${labels[variables.type]} (queued)`,
          description: `${selectedEmployee?.name} - will sync when online`,
        });
        setPasscode("");
        setPasscodeDialogOpen(false);
        setPendingAction(null);
        setNoteText("");
        return;
      }
      if (data.reClockDetected) {
        // Server didn't actually create an entry — roll back any optimistic
        // entry we might have added. (Currently we skip optimistic for online
        // clock-in so optimisticId is null here, but defensive cleanup keeps
        // the cache honest if that policy ever changes.)
        if (context?.optimisticId != null) {
          queryClient.setQueryData<TimeEntry[]>(
            key,
            (old) => (old || []).filter((e) => e.id !== context.optimisticId),
          );
        }
        setReClockData(data);
        setReClockPasscode(variables.passcode);
        setPasscodeDialogOpen(false);
        setPasscode("");
        setReClockDialogOpen(true);
        return;
      }
      if (data.reClockHandled) {
        // reClock paths don't (yet) include `entries`; fall back to invalidate.
        queryClient.invalidateQueries({ queryKey: key });
        const labels: Record<string, string> = {
          reopen: "Shift Reopened",
          "unpaid-break": "Break Recorded",
        };
        toast({
          title: labels[data.action] || "Updated",
          description: `${selectedEmployee?.name} - ${localClock(Date.now(), zone).time}`,
        });
        setPasscode("");
        setPasscodeDialogOpen(false);
        setPendingAction(null);
        setNoteText("");
        return;
      }

      // Normal success path. Prefer the authoritative `entries` list returned
      // by the server (avoids the follow-up GET round-trip). If the server is
      // older and didn't include it, fall back to: replace any optimistic with
      // the real entry, then invalidate to refetch.
      if (Array.isArray(data.entries)) {
        queryClient.setQueryData<TimeEntry[]>(key, data.entries);
      } else {
        const real: TimeEntry = {
          id: data.id ?? -Date.now(),
          employeeId: data.employeeId ?? variables.employeeId,
          type: data.type ?? variables.type,
          timestamp: data.timestamp ? new Date(data.timestamp) : new Date(),
          date: data.date ?? localClock(Date.now(), zone).date,
          role: data.role ?? null,
          notes: null,
          source: data.source ?? "employee",
          isUnpaid: data.isUnpaid ?? false,
        };
        queryClient.setQueryData<TimeEntry[]>(
          key,
          (old) => {
            const withoutOptimistic = (old || []).filter(
              (e) => context?.optimisticId == null || e.id !== context.optimisticId,
            );
            return [...withoutOptimistic, real];
          },
        );
        queryClient.invalidateQueries({ queryKey: key });
      }

      const labels: Record<ActionType, string> = {
        "clock-in": "Clocked In",
        "clock-out": "Clocked Out",
        "break-start": "Break Started",
        "break-end": "Break Ended",
      };
      const actionTimestamp = data.timestamp ? new Date(data.timestamp) : new Date();
      if (data.rounding?.message) {
        toast({
          title: data.rounding.message,
          description: `${selectedEmployee?.name}${data.rounding.shiftLabel ? ` - Shift ${data.rounding.shiftLabel}` : ` - ${punchLabel(actionTimestamp, zone)}`}`,
        });
      } else {
        toast({ title: labels[variables.type], description: `${selectedEmployee?.name} - ${punchLabel(actionTimestamp, zone)}` });
      }
      setPasscode("");
      setPasscodeDialogOpen(false);
      setPendingAction(null);
      setNoteText("");
      setReClockDialogOpen(false);
      setReClockData(null);
      setReClockPasscode("");
    },
    onError: (err: any, variables, context) => {
      // Roll back the optimistic entry first so the UI never lies on failure.
      if (context?.optimisticId != null) {
        queryClient.setQueryData(context.queryKey, context.prevEntries ?? []);
      }

      // Check if it's a conflict (409) - stale state
      const isConflict = err.message?.includes("409");
      if (isConflict) {
        toast({
          title: "Session Conflict",
          description: "Your session was updated on another device. Refreshing...",
          variant: "destructive",
        });
        // Force refresh to get current state
        if (selectedEmployee) {
          queryClient.invalidateQueries({
            queryKey: ["/api/steepin/entries", selectedEmployee.id.toString()],
          });
        }
        // 409 means the action is no longer valid — close the dialog so the
        // user is not stranded on an empty pin pad waiting to retry.
        setPasscode("");
        setPasscodeDialogOpen(false);
        setPendingAction(null);
        setNoteText("");
      } else {
        toast({ title: "Error", description: err.message, variant: "destructive" });
        // For other errors (e.g. wrong passcode), keep the dialog open and just
        // clear the entered passcode so the user can retry immediately.
        setPasscode("");
      }
    },
  });

  const exitMutation = useMutation({
    mutationFn: async () => {
      // Route through useAuth so the AuthProvider's authState is cleared atomically
      // with the server-side session. Otherwise App.tsx's `isSteepIn` stays true,
      // re-redirects /login back to /SteepIn, and we get a render loop.
      await exitSteepIn(exitUsername, exitPassword);
    },
    onSuccess: () => {
      setExitDialogOpen(false);
      setExitUsername("");
      setExitPassword("");
      toast({ title: "SteepIn Exited", description: "Successfully deactivated SteepIn mode" });
      setLocation("/login");
    },
    onError: (err: Error) => {
      toast({ title: "Exit Failed", description: err.message, variant: "destructive" });
    }
  });

  const currentShiftEntries = useMemo(() => {
    if (!entries.length) return [];
    const sorted = [...entries].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
    let lastClockInIndex = -1;
    for (let i = sorted.length - 1; i >= 0; i--) {
      if (sorted[i].type === "clock-in") {
        lastClockInIndex = i;
        break;
      }
    }
    if (lastClockInIndex === -1) return [];
    const shiftSlice = sorted.slice(lastClockInIndex);
    const clockOutIndex = shiftSlice.findIndex(e => e.type === "clock-out");
    const shiftEntries = clockOutIndex !== -1
      ? shiftSlice.slice(0, clockOutIndex + 1)
      : shiftSlice;
    return shiftEntries;
  }, [entries]);

  const isShiftActive = useMemo(() => {
    if (!currentShiftEntries.length) return false;
    return !currentShiftEntries.some(e => e.type === "clock-out");
  }, [currentShiftEntries]);

  const managerEdits = useMemo(() => {
    if (!isShiftActive || !currentShiftEntries.length) return [];
    return currentShiftEntries.filter(e => (e as any).source === "manager");
  }, [currentShiftEntries, isShiftActive]);

  const currentStatus = useMemo(() => {
    if (!isShiftActive) return "not-started";
    if (!currentShiftEntries.length) return "not-started";
    const last = currentShiftEntries[currentShiftEntries.length - 1];
    return last.type;
  }, [isShiftActive, currentShiftEntries]);

  const filteredEmployees = useMemo(() => {
    if (!employees || !Array.isArray(employees)) return [];
    const query = searchQuery.toLowerCase();
    return employees.filter((e) => {
      if (!isActiveUnarchivedEmployee(e)) return false;
      return (
        e.name.toLowerCase().includes(query) ||
        (e.role && e.role.toLowerCase().includes(query))
      );
    });
  }, [employees, searchQuery]);

  const handleSelectEmployee = useCallback((emp: Employee) => {
    setSelectedEmployee(emp);
  }, []);

  const PageSkeleton = (
    <div className={`h-[100dvh] flex items-center justify-center ${font} relative overflow-hidden`} style={{ backgroundColor: t.bg }}>
      {!classic && <BackgroundVector isDark={isDark} />}
    </div>
  );

  // Keep a single startup path: one boot shell until SteepIn is active and
  // employee data is available. Do not gate on authLoading here because
  // useAuth already provides cached SteepIn state for instant startup.
  const shouldShowBootShell = !isActive || (!hasEmployees && empsLoading);
  if (shouldShowBootShell) return PageSkeleton;

  const handleAction = (type: ActionType) => {
    if (!selectedEmployee) return;
    setNoteText("");
    setPasscode("");
    setPendingAction(type);
    setPasscodeDialogOpen(true);
  };

  const submitPasscode = (e: React.FormEvent) => {
    e.preventDefault();
    if (actionMutation.isPending || !selectedEmployee || !pendingAction || passcode.length < 4 || passcode.length > 6) return;
    actionMutation.mutate({ employeeId: selectedEmployee.id, type: pendingAction, passcode, notes: noteText.trim() || undefined });
  };

  const handleReClockChoice = (action: "new-shift" | "break" | "working") => {
    if (!selectedEmployee || !reClockData) return;
    if (action === "new-shift") {
      actionMutation.mutate({ employeeId: selectedEmployee.id, type: "clock-in", passcode: reClockPasscode, skipReClockCheck: true, notes: noteText.trim() || undefined });
    } else {
      actionMutation.mutate({ employeeId: selectedEmployee.id, type: "clock-in", passcode: reClockPasscode, reClockAction: action });
    }
  };

  const handleExitSteepIn = async (e: React.FormEvent) => {
    e.preventDefault();
    exitMutation.mutate();
  };

  if (selectedEmployee) {
    return (
      <div className={`h-[100dvh] flex flex-col ${font} relative overflow-hidden`} style={{ backgroundColor: t.bg }}>
        {!classic && <BackgroundVector isDark={isDark} />}

        <header className="flex items-center justify-between gap-1 pt-3 pb-2 px-3 sm:px-6 relative z-10 shrink-0">
          <div className="flex items-center gap-1.5 sm:gap-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSelectedEmployee(null)}
              className={`${t.buttonText} ${t.buttonHoverBg} ${t.buttonHoverText} text-base font-medium border ${t.buttonBorder} ${t.buttonBg} px-3 sm:px-6 rounded-lg transition-[background-color,color] duration-150 shadow-sm`}
              data-testid="button-steepin-back"
            >
              <ArrowLeft className="w-4 h-4" /> Back
            </Button>
            {!isOnline && (
              <div
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium ${t.offlineAmberBg} ${t.offlineAmberText} border ${t.offlineAmberBorder}`}
                data-testid="status-offline-indicator-detail"
              >
                <WifiOff className="w-3.5 h-3.5" />
                <span>Offline</span>
              </div>
            )}
          </div>
          <div className="flex items-center gap-1.5 sm:gap-3">
            <div className="text-lg font-medium tabular-nums" style={{ color: t.timeText }} data-testid="text-steepin-time">
              {liveTime}
            </div>
            {/* Live sync indicator */}
            {isOnline && isSyncConnected && (
              <div 
                className={`flex items-center gap-1.5 px-2 py-1 rounded-full text-xs font-medium border ${classic ? `${t.buttonText} ${t.buttonBorder}` : "bg-green-100 text-green-700 border-green-300"}`}
                title="Cross-device sync active"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
                Live
              </div>
            )}
            {/* Manual refresh button - only show when online */}
            {isOnline && (
              <Button
                variant="ghost"
                size="icon"
                onClick={handleManualEntriesRefresh}
                disabled={manualEntriesRefreshPending || isVerifyingStatus}
                className={`h-8 w-8 rounded-full ${t.buttonBg} ${t.buttonBorder} ${t.buttonText} ${t.buttonHoverBg} ${t.buttonHoverText} transition-[background-color,color] duration-200`}
                title={entriesUpdatedAt ? `Last updated: ${format(entriesUpdatedAt, "HH:mm:ss")}` : "Refresh"}
              >
                <RefreshCw className={`w-4 h-4 ${(manualEntriesRefreshPending || isVerifyingStatus) ? "animate-spin" : ""}`} />
              </Button>
            )}
          </div>
          <div className="hidden sm:block sm:w-20" />
        </header>

        <div className="flex-1 overflow-y-auto px-4 pb-8 pt-3 relative z-10" style={{ WebkitOverflowScrolling: "touch", overscrollBehaviorY: "contain", touchAction: "pan-y" } as React.CSSProperties}>
          <div className="w-full max-w-lg mx-auto" style={{ display: 'flex', flexDirection: 'column', gap: 'clamp(1rem, 4vh, 2rem)' }}>
            <div className="text-center">
              <h2 className="break-words" style={{ fontSize: 'clamp(1.3rem, 6vh, 2rem)', fontWeight: 500, color: t.leafNameDisplay, margin: 0 }} data-testid="text-steepin-employee-name">{selectedEmployee.name}</h2>
              <p className="break-words" style={{ fontSize: 'clamp(0.9rem, 3.5vh, 1.15rem)', fontStyle: classic ? 'normal' : 'italic', marginTop: '0.25em', color: t.leafRoleDisplay }}>{selectedEmployee.role ? selectedEmployee.role : "Loose leaf"}</p>
            </div>

            {(entriesLoading && entries.length === 0) ? (
              <div className="grid grid-cols-2" style={{ gap: 'clamp(0.5rem, 2vh, 1.5rem)' }}>
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="rounded-xl" style={{ height: 'clamp(3.5rem, 18vh, 6rem)', backgroundColor: isDark ? "rgba(35,25,20,0.2)" : "rgba(255,255,255,0.18)", border: `1.5px solid ${isDark ? "rgba(140,80,45,0.2)" : "rgba(107,130,100,0.15)"}` }} />
                ))}
              </div>
            ) : (
              <div className="space-y-3">
                {isVerifyingStatus ? (
                  <div className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-medium ${t.offlineAmberBg} ${t.offlineAmberText} border ${t.offlineAmberBorder}`}>
                    <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin" />
                    <span>Verifying current status…</span>
                  </div>
                ) : !isOnline ? (
                  <div className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-medium ${t.offlineAmberBg} ${t.offlineAmberText} border ${t.offlineAmberBorder}`}>
                    <WifiOff className="w-3.5 h-3.5 shrink-0" />
                    <span>Offline — current status unknown. All actions are available.</span>
                  </div>
                ) : !isSyncConnected && entriesUpdatedAt && Date.now() - entriesUpdatedAt > 5 * 60 * 1000 ? (
                  // Show stale data only when live sync is not connected.
                  <div className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-medium ${t.offlineAmberBg} ${t.offlineAmberText} border ${t.offlineAmberBorder}`}>
                    <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                    <span>Data may be outdated — last updated {Math.round((Date.now() - entriesUpdatedAt) / 60000)}m ago</span>
                  </div>
                ) : null}
                <div className="grid grid-cols-2" style={{ gap: 'clamp(0.5rem, 2vh, 1.5rem)' }}>
                  <Button
                    size="lg"
                    className="flex flex-col gap-2 text-base font-medium rounded-2xl transition-[transform] duration-150 hover:scale-[1.02] active:scale-[0.98] shadow-sm"
                    style={{ backgroundColor: classic ? "#41694F" : "#10B981", color: "white", height: 'clamp(3.5rem, 18vh, 6rem)' }}
                    disabled={isVerifyingStatus || (isOnline ? (currentStatus === "clock-in" || currentStatus === "break-start" || currentStatus === "break-end" || actionMutation.isPending) : actionMutation.isPending)}
                    onClick={() => handleAction("clock-in")}
                    data-testid="button-clock-in"
                  >
                    <LogIn className="w-6 h-6" />
                    Clock In
                  </Button>
                  <Button
                    size="lg"
                    className="flex flex-col gap-2 text-base font-medium rounded-2xl transition-[transform] duration-150 hover:scale-[1.02] active:scale-[0.98] shadow-sm"
                    style={{ backgroundColor: classic ? (isDark ? "#E3E7E6" : "#313739") : "#EF4444", color: classic && isDark ? "#171A1B" : "white", height: 'clamp(3.5rem, 18vh, 6rem)' }}
                    disabled={isVerifyingStatus || (isOnline ? ((currentStatus !== "clock-in" && currentStatus !== "break-end" && currentStatus !== "break-start") || actionMutation.isPending) : actionMutation.isPending)}
                    onClick={() => handleAction("clock-out")}
                    data-testid="button-clock-out"
                  >
                    <LogOut className="w-6 h-6" />
                    Clock Out
                  </Button>
                  <Button
                    size="lg"
                    variant="outline"
                    className={`flex flex-col gap-2 text-base font-medium rounded-2xl ${t.actionBtnBg} ${t.actionBtnBorder} ${t.actionBtnText} ${t.actionBtnHoverBg} ${t.actionBtnHoverBorder} transition-[transform,background-color,border-color] duration-150 hover:scale-[1.02] active:scale-[0.98] shadow-sm`}
                    style={{ height: 'clamp(3.5rem, 18vh, 6rem)' }}
                    disabled={isVerifyingStatus || (isOnline ? ((currentStatus !== "clock-in" && currentStatus !== "break-end") || actionMutation.isPending) : actionMutation.isPending)}
                    onClick={() => handleAction("break-start")}
                    data-testid="button-break-start"
                  >
                    <Coffee className="w-6 h-6" />
                    Start Break
                  </Button>
                  <Button
                    size="lg"
                    variant="outline"
                    className={`flex flex-col gap-2 text-base font-medium rounded-2xl ${t.actionBtnBg} ${t.actionBtnBorder} ${t.actionBtnText} ${t.actionBtnHoverBg} ${t.actionBtnHoverBorder} transition-[transform,background-color,border-color] duration-150 hover:scale-[1.02] active:scale-[0.98] shadow-sm`}
                    style={{ height: 'clamp(3.5rem, 18vh, 6rem)' }}
                    disabled={isVerifyingStatus || (isOnline ? (currentStatus !== "break-start" || actionMutation.isPending) : actionMutation.isPending)}
                    onClick={() => handleAction("break-end")}
                    data-testid="button-break-end"
                  >
                    <Timer className="w-6 h-6" />
                    End Break
                  </Button>
                </div>
              </div>
            )}

            {isShiftActive && currentShiftEntries.some(e => (e as any).source !== "manager" && e.type !== "shift-reopened") && (
              <div className={`${t.shiftBg} rounded-2xl p-6 border ${t.shiftBorder} shadow-sm`}>
                <h3 className="text-sm font-semibold uppercase tracking-widest mb-4" style={{ color: t.shiftLabel }} data-testid="heading-current-shift">Current Shift</h3>
                <div className="space-y-3">
                  {currentShiftEntries.filter(e => e.type !== "shift-reopened" && (e as any).source !== "manager").map((entry) => {
                    const typeLabels: Record<string, { label: string; color: string }> = {
                      "clock-in": { label: "Clock In", color: "#10B981" },
                      "clock-out": { label: "Clock Out", color: "#EF4444" },
                      "break-start": { label: "Break Start", color: "#F59E0B" },
                      "break-end": { label: "Break End", color: "#3B82F6" },
                    };
                    const info = typeLabels[entry.type] || { label: entry.type, color: "#6B7280" };
                    return (
                      <div key={entry.id} className="flex items-center justify-between text-sm" data-testid={`time-entry-${entry.id}`}>
                        <div className="flex items-center gap-3">
                          <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: classic ? t.entryTime : info.color }} />
                          <span className="font-medium" style={{ color: t.entryName }}>{info.label}</span>
                        </div>
                        <span className="font-mono" style={{ color: t.entryTime }}>
                          {punchLabel(new Date(entry.timestamp), zone)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {managerEdits.length > 0 && (
              <div className={`${t.managerBg} rounded-2xl p-6 border ${t.managerBorder} shadow-sm`}>
                <h3 className="text-sm font-semibold uppercase tracking-widest mb-4" style={{ color: t.managerLabel }} data-testid="heading-manager-edits">Live Manager Edits</h3>
                <div className="space-y-3">
                  {managerEdits.map((entry) => {
                    const typeLabels: Record<string, { label: string; color: string }> = {
                      "clock-in": { label: "Shift Start Edited", color: "#10B981" },
                      "clock-out": { label: "Shift End Added", color: "#EF4444" },
                      "break-start": { label: "Break Added", color: "#F59E0B" },
                      "break-end": { label: "Break Ended", color: "#3B82F6" },
                      "shift-reopened": { label: "Shift Reopened", color: "#8B5CF6" },
                    };
                    const info = typeLabels[entry.type] || { label: entry.type, color: "#6B7280" };
                    return (
                      <div key={entry.id} className="flex items-center justify-between text-sm" data-testid={`manager-edit-${entry.id}`}>
                        <div className="flex items-center gap-3">
                          <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: classic ? t.entryTime : info.color }} />
                          <span className="font-medium" style={{ color: t.entryName }}>{info.label}</span>
                        </div>
                        <span className="font-mono" style={{ color: t.entryTime }}>
                          {punchLabel(new Date(entry.timestamp), zone)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        <PasscodeDialog
          open={passcodeDialogOpen}
          onDismiss={() => {
            setPasscodeDialogOpen(false);
            setPendingAction(null);
            setPasscode("");
            setNoteText("");
          }}
          pending={actionMutation.isPending}
          onSubmit={submitPasscode}
          passcode={passcode}
          onPasscodeChange={setPasscode}
          note={noteText}
          onNoteChange={setNoteText}
          palette={t}
          font={font}
        />

      </div>
    );
  }

  return (
    <div className={`h-[100dvh] flex flex-col ${font} relative overflow-hidden`} style={{ backgroundColor: t.bg }}>
      {!classic && <BackgroundVector isDark={isDark} />}
      
      {((!isOnline || pendingCount > 0) || !deviceLocked) && (
        <header className="flex items-center gap-3 pt-3 pb-2 px-6 relative z-10 shrink-0">
          {(!isOnline || pendingCount > 0) && (
            <div
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium ${
                !isOnline
                  ? `${t.offlineAmberBg} ${t.offlineAmberText} border ${t.offlineAmberBorder}`
                  : `${t.offlineSyncBg} ${t.offlineSyncText} border ${t.offlineSyncBorder}`
              }`}
              data-testid="status-offline-indicator"
            >
              {!isOnline ? (
                <>
                  <WifiOff className="w-3.5 h-3.5" />
                  <span>Offline</span>
                </>
              ) : (
                <>
                  <CloudUpload className="w-3.5 h-3.5 animate-pulse" />
                  <span>Syncing {pendingCount}</span>
                </>
              )}
            </div>
          )}
          {!deviceLocked && (
            <Button
              variant="ghost"
              size="sm"
              className={`${t.exitText} ${t.exitHoverBg} ${t.exitHoverText} text-base font-medium border ${t.exitBorder} ${t.exitBg} px-4 rounded-lg transition-[background-color,color] duration-150`}
              onClick={() => setExitDialogOpen(true)}
              data-testid="button-exit-steepin-list"
            >
              Exit
            </Button>
          )}
        </header>
      )}

      <Dialog open={exitDialogOpen} onOpenChange={setExitDialogOpen}>
        <DialogContent
          className={`steepin-dialog sm:max-w-md ${font} ${t.dialogBg} ${t.pinBtnBorder}`}
          style={{ color: t.dialogTitle }}
          fixedHeader={<DialogTitle className="text-xl font-medium">Exit SteepIn</DialogTitle>}
        >
          <div className="min-h-0 overflow-y-auto p-5 space-y-4">
            <DialogDescription style={{ color: t.dialogDesc }}>
              Manager credentials are required to deactivate SteepIn mode.
            </DialogDescription>
            <form
              onSubmit={handleExitSteepIn}
              className="space-y-6"
              autoComplete="off"
              data-form-type="other"
              noValidate
            >
              <div className="sr-only" aria-hidden="true">
                <input type="text" name="user_name_login" tabIndex={-1} autoComplete="username" />
                <input type="password" name="password_login" tabIndex={-1} autoComplete="current-password" />
                <input type="email" name="email_address" tabIndex={-1} autoComplete="email" />
              </div>

              <div className="space-y-2">
                <label className="text-[10px] font-bold uppercase tracking-[0.2em] opacity-70" style={{ color: t.noteLabelColor }}>
                  {"U S E R N A M E".split("").map((char, i) => <span key={i}>{char}</span>)}
                </label>
                <Input
                  name={`u_${Math.random().toString(36).substring(7)}`}
                  value={exitUsername}
                  onChange={(e) => setExitUsername(e.target.value)}
                  placeholder="Enter manager id"
                  required
                  autoComplete="off"
                  data-lpignore="true"
                  data-1p-ignore=""
                  data-bwignore=""
                  spellCheck={false}
                  className={`${t.noteInputBg} ${t.noteInputBorder} focus:border-[#4A5D45]/50 focus:ring-1 focus:ring-[#4A5D45]/20 rounded-xl h-12`}
                  style={{ color: t.dialogTitle }}
                  onFocus={(e) => {
                    e.target.removeAttribute("readonly");
                    e.target.setAttribute("autocomplete", "off");
                  }}
                  readOnly
                />
              </div>
              <div className="space-y-2">
                <label className="text-[10px] font-bold uppercase tracking-[0.2em] opacity-70" style={{ color: t.noteLabelColor }}>
                  {"P A S S W O R D".split("").map((char, i) => <span key={i}>{char}</span>)}
                </label>
                <Input
                  type="password"
                  name={`p_${Math.random().toString(36).substring(7)}`}
                  value={exitPassword}
                  onChange={(e) => setExitPassword(e.target.value)}
                  placeholder="Enter manager key"
                  required
                  autoComplete="new-password"
                  data-lpignore="true"
                  data-1p-ignore=""
                  data-bwignore=""
                  spellCheck={false}
                  className={`${t.noteInputBg} ${t.noteInputBorder} focus:border-[#4A5D45]/50 focus:ring-1 focus:ring-[#4A5D45]/20 rounded-xl h-12`}
                  style={{ color: t.dialogTitle }}
                  onFocus={(e) => {
                    e.target.removeAttribute("readonly");
                    e.target.setAttribute("autocomplete", "new-password");
                  }}
                  readOnly
                />
              </div>
              <div className="flex justify-end gap-4 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  className="font-light" style={{ color: t.dialogDesc }}
                  onClick={() => setExitDialogOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  className={`${t.confirmBtnBg} ${t.confirmBtnHover} text-white px-8 rounded-full font-light text-lg`}
                  disabled={exitMutation.isPending}
                >
                  {exitMutation.isPending ? "Exiting..." : "Exit SteepIn"}
                </Button>
              </div>
            </form>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={introDialogOpen} onOpenChange={setIntroDialogOpen}>
        <DialogContent
          className={`steepin-dialog sm:max-w-md ${font} ${t.dialogBg} ${t.pinBtnBorder}`}
          style={{ color: t.dialogTitle }}
          fixedHeader={<DialogTitle className="text-xl font-medium">Welcome to SteepIn</DialogTitle>}
        >
          <div className="min-h-0 overflow-y-auto p-5 space-y-4">
            <DialogDescription style={{ color: t.dialogDesc }}>
              A few tips to get started
            </DialogDescription>
            <div className="space-y-4 py-2">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0" style={{ backgroundColor: classic ? t.bg : isDark ? "#2A2220" : "#F0F0E8" }}>
                  <span className="text-sm font-bold" style={{ color: t.noteLabelColor }}>1</span>
                </div>
                <div>
                  <p className="text-sm font-medium" style={{ color: t.leafNameDisplay }}>Lock this device</p>
                  <p className="text-xs mt-0.5" style={{ color: t.dialogDesc }}>In Settings, go to Location Management and lock this device to prevent employees from exiting SteepIn mode.</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0" style={{ backgroundColor: classic ? t.bg : isDark ? "#2A2220" : "#F0F0E8" }}>
                  <span className="text-sm font-bold" style={{ color: t.noteLabelColor }}>2</span>
                </div>
                <div>
                  <p className="text-sm font-medium" style={{ color: t.leafNameDisplay }}>Theme settings</p>
                  <p className="text-xs mt-0.5" style={{ color: t.dialogDesc }}>Choose Spring, Autumn, Classic Light, Classic Dark, or Auto in Settings.</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0" style={{ backgroundColor: classic ? t.bg : isDark ? "#2A2220" : "#F0F0E8" }}>
                  <span className="text-sm font-bold" style={{ color: t.noteLabelColor }}>3</span>
                </div>
                <div>
                  <p className="text-sm font-medium" style={{ color: t.leafNameDisplay }}>Works offline</p>
                  <p className="text-xs mt-0.5" style={{ color: t.dialogDesc }}>Employees can clock in/out even without internet. Actions queue up and sync automatically when reconnected.</p>
                </div>
              </div>
            </div>
            <div className="flex justify-end pt-2">
              <Button
                onClick={() => setIntroDialogOpen(false)}
                className={`${t.confirmBtnBg} ${t.confirmBtnHover} text-white px-8 rounded-full font-light text-lg`}
                data-testid="button-dismiss-intro"
              >
                Got it
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <div className="flex-1 overflow-y-auto pt-5 px-4 sm:px-12 pb-12 relative z-10" style={{ WebkitOverflowScrolling: "touch", overscrollBehaviorY: "contain", touchAction: "pan-y" } as React.CSSProperties}>
        {classic && (
          <div className="flex items-center justify-between max-w-4xl mx-auto mb-5" style={{ color: t.leafNameDisplay }}>
            <h1 className="flex items-center gap-2 text-2xl font-semibold">
              <Leaf className="size-6" style={{ color: isDark ? "#9DC1A8" : "#41694F" }} /> SteepIn
            </h1>
            <time className="text-xl font-medium tabular-nums">{liveTime}</time>
          </div>
        )}
        <div className={classic ? "relative max-w-4xl mx-auto mb-4" : "relative max-w-2xl mx-auto mb-8"}>
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5" style={{ color: t.leafRoleDisplay }} />
          <Input
            placeholder="Search by name or role..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Search by name or role"
            className={`pl-12 ${classic ? "h-12 rounded-lg text-base" : "h-14 rounded-full text-lg font-light shadow-sm"} ${t.searchBg} ${t.searchBorder} ${t.searchPlaceholder} ${t.searchFocusBg} transition-colors`}
            style={{ color: t.leafNameDisplay }}
            data-testid="input-steepin-search"
          />
        </div>
        {classic ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 max-w-4xl mx-auto">
            {filteredEmployees.map((emp) => (
              <button
                key={emp.id}
                onClick={() => handleSelectEmployee(emp)}
                className={`flex min-w-0 items-center gap-3 rounded-lg border p-4 text-left transition-colors ${t.buttonBg} ${t.buttonBorder} ${t.buttonText} ${t.buttonHoverBg}`}
                data-testid={`card-employee-${emp.id}`}
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-full font-semibold" style={{ backgroundColor: t.bg }}>
                  {emp.name.charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1 break-words">
                  <span className="block font-semibold">{emp.name}</span>
                  {emp.role && <span className="block text-sm" style={{ color: t.leafRoleDisplay }}>{emp.role}</span>}
                </span>
                <ChevronRight className="size-4 shrink-0" style={{ color: t.leafRoleDisplay }} />
              </button>
            ))}
            {!filteredEmployees.length && <p className="col-span-full py-4 text-center" style={{ color: t.leafRoleDisplay }}>No employees found.</p>}
          </div>
        ) : (
          <>
            <div className="hidden sm:grid grid-cols-2 lg:grid-cols-3 gap-6 max-w-4xl mx-auto">
              {filteredEmployees.map((emp) => (
                <EmployeeCard key={emp.id} emp={emp} onClick={handleSelectEmployee} isDark={isDark} />
              ))}
            </div>
            <div className="sm:hidden space-y-3 max-w-lg mx-auto">
              {filteredEmployees.map((emp) => (
                <EmployeeCard key={emp.id} emp={emp} onClick={handleSelectEmployee} isDark={isDark} isMobile />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
