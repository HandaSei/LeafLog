export const fixedSteepInThemes = ["light", "dark", "classic-light", "classic-dark"] as const;
export type FixedSteepInTheme = typeof fixedSteepInThemes[number];
export type SteepInThemeMode = FixedSteepInTheme | "auto";
export interface SteepInTheme {
  mode: SteepInThemeMode;
  dayStartHour: number;
  nightStartHour: number;
  dayTheme?: FixedSteepInTheme;
  nightTheme?: FixedSteepInTheme;
}

export function isFixedSteepInTheme(value: unknown): value is FixedSteepInTheme {
  return fixedSteepInThemes.some((theme) => theme === value);
}

export function isSteepInThemeMode(mode: unknown): mode is SteepInThemeMode {
  return mode === "auto" || isFixedSteepInTheme(mode);
}

// Older kiosks and accounts have only a mode and two local start hours.
export function scheduledThemes(settings: { dayTheme?: unknown; nightTheme?: unknown }) {
  return {
    dayTheme: isFixedSteepInTheme(settings.dayTheme) ? settings.dayTheme : "light",
    nightTheme: isFixedSteepInTheme(settings.nightTheme) ? settings.nightTheme : "dark",
  } as const;
}

export function resolveSteepInTheme(settings: SteepInTheme, hour = new Date().getHours()) {
  const { mode, dayStartHour: day, nightStartHour: night } = settings;
  if (!isSteepInThemeMode(mode)) return "light";
  if (mode !== "auto") return mode;
  const daytime = day < night ? hour >= day && hour < night : hour >= day || hour < night;
  const { dayTheme, nightTheme } = scheduledThemes(settings);
  return daytime ? dayTheme : nightTheme;
}
