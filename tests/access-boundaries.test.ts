import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { apiOriginGuard } from "../server/api-origin";
import { kioskEntry, kioskRoster, kioskUser } from "../server/services/kiosk-data";
import {
  insertEmployeeSchema, insertShiftSchema, registerManagerSchema,
  type Account, type Employee, type TimeEntry,
} from "../shared/schema";

test("the kiosk can display status without manager email or previously submitted notes", () => {
  const account = { username: "manager", email: "manager@example.test", password: "private" } as Account;
  assert.equal(kioskUser(account).email, null);
  assert.ok(!("password" in kioskUser(account)));
  const entry = { type: "clock-in", notes: "private message" } as TimeEntry;
  assert.deepEqual(kioskEntry(entry), { type: "clock-in", notes: null });
  assert.equal(entry.notes, "private message");
});

test("employee forms cannot set the business owner or sign-in account", () => {
  const submitted = { name: "Sam", role: "Barista", accountId: 5, ownerAccountId: 2 };
  const expected = { name: submitted.name, role: submitted.role };
  assert.deepEqual(insertEmployeeSchema.parse(submitted), expected);
  assert.deepEqual(insertEmployeeSchema.partial().parse(submitted), expected);
});

test("employee and shift patches only pass through editable submitted fields", () => {
  const employee = insertEmployeeSchema.partial();
  assert.deepEqual(employee.parse({ accessCode: "0123", schedulePosition: 2, archivedAt: null }), { accessCode: "0123" });
  assert(!employee.safeParse({ accessCode: "12ab" }).success);
  assert.deepEqual(employee.parse({ paidBreakMinutes: null }), { paidBreakMinutes: null });
  assert.deepEqual(insertShiftSchema.partial().parse({ notes: null, id: 8 }), { notes: null });
  const shift = { employeeId: "2", date: "2026-04-02", startTime: "23:00", endTime: "02:00" };
  assert.deepEqual(insertShiftSchema.parse(shift), { ...shift, employeeId: 2 });
  assert(!insertShiftSchema.safeParse({ ...shift, employeeId: "" }).success);
});

test("manager registration defaults only an omitted plan and cannot set privileged fields", () => {
  const fields = { username: "test", password: "example", email: "manager@example.test", agencyName: "Example" };
  assert.deepEqual(registerManagerSchema.parse({ ...fields, role: "admin" }), { ...fields, subscriptionTier: "rinse" });
  assert.equal(registerManagerSchema.parse({ ...fields, subscriptionTier: "gongfu" }).subscriptionTier, "gongfu");
  assert(!registerManagerSchema.safeParse({ ...fields, subscriptionTier: "ceremony" }).success);
});

test("kiosk roster includes active workers and offline fields, not personal or payroll details", () => {
  const worker = {
    id: 1, name: "Sam", status: "active", hiddenFromSteepin: false,
    role: "Barista", accessCode: "1234", paidBreakMinutes: 10,
    email: "worker@example.test", hourlyRate: "12", phone: "555", accountId: 2,
  } as Employee;
  const roster = kioskRoster([worker, { ...worker, hiddenFromSteepin: true }, { ...worker, status: "inactive" }]);
  assert.equal(roster.length, 1);
  assert.equal(roster[0].accessCode, worker.accessCode);
  assert.equal(roster[0].paidBreakMinutes, 10);
  for (const key of ["email", "hourlyRate", "phone", "accountId"]) assert.ok(!(key in roster[0]));
});

test("only trusted browser origins can reach the API with credentials", async t => {
  const app = express();
  app.set("trust proxy", 1);
  app.use("/api", apiOriginGuard({
    NODE_ENV: "production",
    REPLIT_DOMAINS: "our-app.replit.app",
    REPLIT_DEV_DOMAIN: "our-dev.replit.dev",
    ALLOWED_ORIGINS: "https://portal.example.test",
  }));
  let writes = 0;
  app.post("/api/write", (_req, res) => {
    writes++;
    res.sendStatus(204);
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise<void>(resolve => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = "http://127.0.0.1:" + address.port;
  const write = (headers: Record<string, string>) => fetch(base + "/api/write", { method: "POST", headers });
  for (const origin of ["https://unrelated.replit.dev", "https://other.replit.app", "https://leaflog.org.example.test", "null", "http://localhost:3000"]) {
    assert.equal((await write({ origin })).status, 403);
  }
  assert.equal((await write({ "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal(writes, 0);
  assert.equal((await write({})).status, 204);
  assert.equal((await write({ origin: base.replace("http:", "https:"), "X-Forwarded-Proto": "https" })).status, 204);
  for (const origin of [base, "https://leaflog.org", "https://our-app.replit.app", "https://our-dev.replit.dev",
    "capacitor://localhost", "https://localhost", "https://portal.example.test"]) {
    const res = await write({ origin });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), origin);
    assert.equal(res.headers.get("access-control-allow-credentials"), "true");
  }
  const preflight = await fetch(base + "/api/write", {
    method: "OPTIONS", headers: { origin: "https://localhost", "access-control-request-method": "POST" },
  });
  assert.equal(preflight.status, 204);
  assert.equal(writes, 9);
});
