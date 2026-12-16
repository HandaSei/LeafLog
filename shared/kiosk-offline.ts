import type { Employee } from "./schema";

export const PIN_ITERATIONS = 600_000;
export const PIN_BATCH_SIZE = 8;
export type PinVerifier = { version: string; salt: string; digest: string };
export type KioskEmployee = Pick<Employee, "id" | "name" | "role" | "color" | "status" |
  "hiddenFromSteepin" | "paidBreakMinutes" | "maxBreakMinutes"> & {
  // Only older clients and not-yet-migrated caches have accessCode.
  accessCode?: string;
  pinVersion?: string;
};
