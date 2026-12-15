import assert from "node:assert/strict";
import { test } from "node:test";
import { fixedSteepInThemes, isSteepInThemeMode, resolveSteepInTheme } from "../shared/steepin-theme";
import { steepInThemePatchSchema } from "../shared/schema";

test("all four fixed kiosk themes remain selected regardless of the hour", () => {
  for (const mode of ["classic-light", "classic-dark", "light", "dark"] as const) {
    assert(isSteepInThemeMode(mode));
    for (const hour of [0, 7, 12, 19, 23]) {
      assert.equal(resolveSteepInTheme({ mode, dayStartHour: 7, nightStartHour: 19 }, hour), mode);
    }
  }
  for (const bad of [false, null, "", "classic", "auto-dark", ["light"]]) assert(!isSteepInThemeMode(bad));
});

test("auto still switches Spring and Autumn at the device's configured hours", () => {
  assert(isSteepInThemeMode("auto"));
  const day = { mode: "auto" as const, dayStartHour: 7, nightStartHour: 19 };
  assert.equal(resolveSteepInTheme(day, 6), "dark");
  assert.equal(resolveSteepInTheme(day, 7), "light");
  assert.equal(resolveSteepInTheme(day, 19), "dark");
  assert.equal(resolveSteepInTheme({ ...day, dayStartHour: 0 }, 0), "light");
  assert.equal(resolveSteepInTheme({ ...day, nightStartHour: 3 }, 2), "light");
  assert.equal(resolveSteepInTheme({ ...day, nightStartHour: 3 }, 3), "dark");
});

test("Auto switches any pair of fixed themes at the local start hours, including midnight", () => {
  for (const dayTheme of fixedSteepInThemes) {
    for (const nightTheme of fixedSteepInThemes) {
      const auto = { mode: "auto" as const, dayTheme, nightTheme, dayStartHour: 7, nightStartHour: 19 };
      assert.equal(resolveSteepInTheme(auto, 6), nightTheme);
      assert.equal(resolveSteepInTheme(auto, 7), dayTheme);
      assert.equal(resolveSteepInTheme(auto, 18), dayTheme);
      assert.equal(resolveSteepInTheme(auto, 19), nightTheme);
      assert.equal(resolveSteepInTheme({ ...auto, nightStartHour: 0 }, 23), dayTheme);
      assert.equal(resolveSteepInTheme({ ...auto, nightStartHour: 0 }, 0), nightTheme);
      assert.equal(resolveSteepInTheme({ ...auto, nightStartHour: 2 }, 1), dayTheme);
      assert.equal(resolveSteepInTheme({ ...auto, mode: "light" }, 19), "light");
    }
  }
});

test("a missing half of the schedule uses its original default independently", () => {
  const auto = { mode: "auto" as const, dayStartHour: 7, nightStartHour: 19 };
  assert.equal(resolveSteepInTheme({ ...auto, dayTheme: "classic-light" }, 20), "dark");
  assert.equal(resolveSteepInTheme({ ...auto, nightTheme: "classic-dark" }, 10), "light");
});

test("theme updates support older payloads and forbid nested Auto or invalid hours", () => {
  const legacy = { mode: "auto", dayStartHour: 7, nightStartHour: 19 };
  assert.deepEqual(steepInThemePatchSchema.parse(legacy), legacy);
  assert.deepEqual(steepInThemePatchSchema.parse({ nightTheme: "classic-dark" }), { nightTheme: "classic-dark" });
  for (const patch of [{}, { dayTheme: "auto" }, { nightTheme: "invalid" }, { dayStartHour: -1 },
    { nightStartHour: 24 }, { nightStartHour: 3.5 }, { mode: "unknown" }]) {
    assert(!steepInThemePatchSchema.safeParse(patch).success);
  }
});
