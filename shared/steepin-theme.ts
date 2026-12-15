const modes = ["light", "dark", "auto", "classic-light", "classic-dark"] as const;
export type SteepInThemeMode = typeof modes[number];
export interface SteepInTheme {
  mode: SteepInThemeMode;
  dayStartHour: number;
  nightStartHour: number;
}

export function isSteepInThemeMode(mode: unknown): mode is SteepInThemeMode {
  return modes.some((value) => value === mode);
}

export function resolveSteepInTheme(settings: SteepInTheme, hour = new Date().getHours()) {
  const { mode, dayStartHour: day, nightStartHour: night } = settings;
  if (!isSteepInThemeMode(mode)) return "light";
  if (mode !== "auto") return mode;
  const daytime = day < night ? hour >= day && hour < night : hour >= day || hour < night;
  return daytime ? "light" : "dark";
}
