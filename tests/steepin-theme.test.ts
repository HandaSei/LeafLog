import assert from "node:assert/strict";
import { test } from "node:test";
import { isSteepInThemeMode, resolveSteepInTheme } from "../shared/steepin-theme";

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
