import { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useHistoryState } from "wouter/use-browser-location";

export function useScheduleFullscreenActive() {
  const [path] = useLocation();
  const state = useHistoryState<{ scheduleFullscreen?: boolean } | null>();
  return path === "/schedule" && !!state?.scheduleFullscreen;
}

export function useScheduleFullscreen() {
  const fullscreen = useScheduleFullscreenActive();
  const [, navigate] = useLocation();
  const ownsFullscreen = useRef(false);

  useEffect(() => {
    if (!fullscreen) return;
    const handleChange = () => {
      if (ownsFullscreen.current && !document.fullscreenElement) {
        ownsFullscreen.current = false;
        window.history.back();
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.fullscreenElement) return;
      if (!document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) {
        window.history.back();
      }
    };
    document.addEventListener("fullscreenchange", handleChange);
    window.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("fullscreenchange", handleChange);
      window.removeEventListener("keydown", handleEscape);
      if (ownsFullscreen.current && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      }
      ownsFullscreen.current = false;
    };
  }, [fullscreen]);

  function toggleFullscreen() {
    if (fullscreen) {
      window.history.back();
      return;
    }
    // A real history entry lets the phone's Back button restore the normal view.
    navigate(window.location.pathname + window.location.search, { state: { scheduleFullscreen: true } });
    // Keep Radix portals inside the fullscreen element. The compact layout also
    // works in WebViews or browsers that decline native fullscreen.
    if (document.fullscreenEnabled && !document.fullscreenElement && document.documentElement.requestFullscreen) {
      ownsFullscreen.current = true;
      void document.documentElement.requestFullscreen().catch(() => {
        ownsFullscreen.current = false;
      });
    }
  }

  return { fullscreen, toggleFullscreen };
}
