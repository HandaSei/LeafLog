import { isSteepInThemeMode, scheduledThemes, type SteepInTheme } from "@shared/steepin-theme";

const cacheKey = "leaflog_steepin_theme";
export const steepInThemeKey = ["/api/settings/steepin-theme"] as const;
export const classicBackgrounds = { "classic-light": "#F6F7F7", "classic-dark": "#131516" };

export function readCachedSteepInTheme(): SteepInTheme {
  try {
    const data = JSON.parse(localStorage.getItem(cacheKey) || "null");
    if (isSteepInThemeMode(data?.mode)) {
      return {
        mode: data.mode,
        dayStartHour: data.dayStartHour ?? 7,
        nightStartHour: data.nightStartHour ?? 19,
        ...scheduledThemes(data),
      };
    }
  } catch {}
  return { mode: "light", dayStartHour: 7, nightStartHour: 19 };
}

export function cacheSteepInTheme(settings: SteepInTheme) {
  try {
    localStorage.setItem(cacheKey, JSON.stringify(settings));
  } catch {}
}
