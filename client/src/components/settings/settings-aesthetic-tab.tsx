import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { TabsContent } from "@/components/ui/tabs";
import { Clock as ClockIcon, Moon, Palette, Sun, Square } from "lucide-react";
import { isFixedSteepInTheme, scheduledThemes, type SteepInTheme } from "@shared/steepin-theme";

const themes = [
  { value: "light", label: "Spring", icon: Sun, desc: "Bright & fresh" },
  { value: "dark", label: "Autumn", icon: Moon, desc: "Warm & earthy" },
  { value: "classic-light", label: "Classic Light", icon: Square, desc: "White & soft grey" },
  { value: "classic-dark", label: "Classic Dark", icon: Square, desc: "Charcoal & grey" },
] as const;
const themeOptions = [...themes, { value: "auto", label: "Auto", icon: ClockIcon, desc: "Day & night" }] as const;
const periods = [
  { id: "day", label: "Day", icon: Sun, themeKey: "dayTheme", hourKey: "dayStartHour", otherHour: "nightStartHour" },
  { id: "night", label: "Night", icon: Moon, themeKey: "nightTheme", hourKey: "nightStartHour", otherHour: "dayStartHour" },
] as const;

interface SettingsAestheticTabProps {
  managerTheme: string;
  setManagerTheme: (theme: "light" | "dark") => void;
  theme: SteepInTheme;
  disabled: boolean;
  updateTheme: (changes: Partial<SteepInTheme>) => void;
}

export function SettingsAestheticTab({
  managerTheme,
  setManagerTheme,
  theme,
  disabled,
  updateTheme,
}: SettingsAestheticTabProps) {
  const themeMode = theme.mode;
  const scheduled = scheduledThemes(theme);
  return (
    <TabsContent value="aesthetic" className="space-y-6 mt-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center gap-2">
            <Palette className="w-4 h-4 text-violet-600" />
            <div>
              <CardTitle className="text-base">Manager Theme</CardTitle>
              <CardDescription className="text-xs mt-0.5">
                Choose the appearance for the manager dashboard
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            {[
              { value: "light", label: "Spring", icon: Sun, desc: "Bright & fresh" },
              { value: "dark", label: "Autumn", icon: Moon, desc: "Warm & earthy" },
            ].map((opt) => (
              <button
                key={opt.value}
                onClick={() => setManagerTheme(opt.value as "light" | "dark")}
                className={`flex flex-col items-center gap-1.5 p-3 rounded-lg border-2 transition-colors ${
                  managerTheme === opt.value
                    ? "border-violet-500 bg-violet-50 dark:bg-violet-950/30"
                    : "border-muted hover:border-violet-300"
                }`}
                data-testid={`button-manager-theme-${opt.value}`}
              >
                <opt.icon className={`w-5 h-5 ${managerTheme === opt.value ? "text-violet-600" : "text-muted-foreground"}`} />
                <span className={`text-sm font-medium ${managerTheme === opt.value ? "text-violet-700 dark:text-violet-300" : ""}`}>{opt.label}</span>
                <span className="text-[10px] text-muted-foreground">{opt.desc}</span>
              </button>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center gap-2">
            <Palette className="w-4 h-4 text-violet-600" />
            <div>
              <CardTitle className="text-base">SteepIn Theme</CardTitle>
              <CardDescription className="text-xs mt-0.5">
                Control the kiosk appearance for all devices
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
            {themeOptions.map((opt) => (
              <button
                key={opt.value}
                aria-pressed={themeMode === opt.value}
                disabled={disabled}
                onClick={() => updateTheme({ mode: opt.value })}
                className={`flex flex-col items-center justify-center gap-1.5 p-2 rounded-lg border-2 transition-colors last:col-span-2 lg:last:col-span-1 ${
                  themeMode === opt.value
                    ? "border-violet-500 bg-violet-50 dark:bg-violet-950/30"
                    : "border-muted hover:border-violet-300"
                }`}
                data-testid={`button-theme-${opt.value}`}
              >
                <opt.icon
                  className={`w-5 h-5 ${themeMode === opt.value ? "text-violet-600" : "text-muted-foreground"}`}
                  fill={opt.value === "classic-dark" ? "#202324" : opt.value === "classic-light" ? "#ffffff" : "none"}
                />
                <span className={`text-sm font-medium ${themeMode === opt.value ? "text-violet-700 dark:text-violet-300" : ""}`}>{opt.label}</span>
                <span className="text-[10px] text-muted-foreground">{opt.desc}</span>
              </button>
            ))}
          </div>

          {themeMode === "auto" && (
            <div className="space-y-3 border-t pt-3">
              {periods.map(({ id, label, icon: Icon, themeKey, hourKey, otherHour }) => (
                <div key={id} className="grid grid-cols-[minmax(0,1fr)_5.5rem] gap-2 sm:grid-cols-[minmax(0,1fr)_8rem]">
                  <div className="space-y-1">
                    <Label htmlFor={`steepin-${id}-theme`} className="flex items-center gap-1.5 text-xs">
                      <Icon className="size-3.5 text-muted-foreground" /> {label} theme
                    </Label>
                    <Select
                      value={scheduled[themeKey]}
                      disabled={disabled}
                      onValueChange={(value) => {
                        if (isFixedSteepInTheme(value)) updateTheme({ [themeKey]: value });
                      }}
                    >
                      <SelectTrigger id={`steepin-${id}-theme`} className="px-2" data-testid={`select-${id}-theme`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {themes.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`steepin-${id}-start`} className="block text-xs">
                      <span className="sr-only">{label} </span>Starts at
                    </Label>
                    <Select
                      value={String(theme[hourKey])}
                      disabled={disabled}
                      onValueChange={(value) => updateTheme({ [hourKey]: Number(value) })}
                    >
                      <SelectTrigger id={`steepin-${id}-start`} className="px-2" data-testid={`select-${id}-start`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Array.from({ length: 24 }, (_, hour) => (
                          <SelectItem key={hour} value={String(hour)} disabled={hour === theme[otherHour]}>
                            {String(hour).padStart(2, "0")}:00
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              ))}
              <p className="text-xs text-muted-foreground">Times are local to each SteepIn device.</p>
            </div>
          )}
        </CardContent>
      </Card>
    </TabsContent>
  );
}
