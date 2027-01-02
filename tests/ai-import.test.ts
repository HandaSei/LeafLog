import { test } from "node:test";
import assert from "node:assert/strict";
import { importBatch, matchEmployee, validateImport, type ImportBatch, type ImportRow } from "../shared/ai-import";
import { callProvider, credentials, openKey, parseScan, scanInput, sealKey } from "../server/services/ai-provider";

const connection = { provider: "openrouter", model: "openrouter/free", apiKey: "test-token" } as const;
const source = {
  kind: "schedule", week: "2026-03-23", hint: "Monday first", revision: "66bc54e0-c779-404f-8466-80be03f88cd1",
  text: "Sample, Monday, 09:00-17:00", images: [],
} as const;
const row: ImportRow = {
  employeeId: 7, date: "2026-03-28", start: "22:00", end: "06:00", role: "", notes: "", breaks: [],
};
const schedule: ImportBatch = { kind: "schedule", zone: "Europe/Rome", week: source.week, rows: [row] };
const work = (changes: Partial<ImportRow>) => validateImport({
  ...schedule, kind: "timesheets", rows: [{ ...row, ...changes }],
}, Date.parse("2026-12-01T12:00Z"));

test("match only a unique name, not a partial name, lookalike or duplicate", () => {
  const people = [{ id: 1, name: "Mary Ann" }, { id: 2, name: "Mary" }];
  assert.equal(matchEmployee("  mary  ANN ", people), 1);
  assert.equal(matchEmployee("Ann", people), 0);
  assert.equal(matchEmployee("mary", [...people, { id: 3, name: "Mary" }]), 0);
});

test("week boundaries, split and overnight shifts, malformed and overlapping times", () => {
  const next = { ...row, date: "2026-03-29", start: "05:55", end: "12:00" };
  assert.match(validateImport({ ...schedule, rows: [row, next] }).issues[1], /overlap/);
  assert.deepEqual(validateImport({ ...schedule, rows: [row, { ...next, start: "09:00" }] }).issues, {});
  assert.deepEqual(validateImport({ ...schedule, rows: [row, { ...row, employeeId: 8 }] }).issues, {});
  for (const change of [{ date: "2026-03-30" }, { date: "2026-03-32" }, { end: "25:00" }, { end: "22:00" },
    { date: "2026-03-29", start: "02:08" }, { start: "bad" }, { employeeId: 0 }]) {
    assert.ok(validateImport({ ...schedule, rows: [{ ...row, ...change }] }).issues[0]);
  }
});

test("work imports count elapsed time on both clock changes and reject uncertain endpoints", () => {
  assert.equal(work({}).windows[0].minutes, 7 * 60);
  assert.equal(work({ date: "2026-10-24" }).windows[0].minutes, 9 * 60);
  assert.ok(work({ date: "2026-10-24", end: "02:30" }).issues[0]);
  assert.ok(work({ end: "02:35" }).issues[0]);
  assert.ok(work({ date: "2027-01-01" }).issues[0]);
  assert.ok(work({ end: "" }).issues[0]);
});

test("work imports preserve overnight breaks and reject missing, overlapping or out-of-bounds times", () => {
  const b = { start: "23:55", end: "00:10", isUnpaid: true };
  const actual = work({ breaks: [b] }).times[0].breaks[0];
  assert.ok(actual.isUnpaid);
  assert.equal(+actual.to - +actual.from, 900000);
  for (const breaks of [[b, b], [{ ...b, end: "" }], [{ ...b, end: "06:00" }], [{ ...b, start: "22:00" }]]) {
    assert.ok(work({ breaks }).issues[0]);
  }
});

test("provider JSON never assigns IDs or selects an operation and incomplete responses cannot be saved", () => {
  const value = { employeeName: "Sample", employeeId: 99, date: row.date, start: row.start, end: row.end, overwrite: true };
  const decoded = parseScan("```json\n" + JSON.stringify({ rows: [value] }) + "\n```");
  assert.deepEqual(decoded.rows[0], {
    employeeName: "Sample", date: row.date, start: row.start, end: row.end, warning: "", role: "", notes: "", breaks: [],
  });
  assert.throws(() => parseScan('{"rows":[{"employeeName":"Sample"}]}'));
  assert.throws(() => parseScan('{"rows":['));
  assert.equal(importBatch.safeParse({ ...schedule, rows: [value] }).success, false);
  assert.equal(importBatch.safeParse({ ...schedule, replace: true }).success, false);
});

test("scan input rejects URLs, mixed media, invalid dates and overrides of provider configuration", () => {
  assert.ok(scanInput.safeParse(source).success);
  const image = { ...source, text: "", images: ["data:image/jpeg;base64,/9j/AAAA"] };
  assert.ok(scanInput.safeParse(image).success);
  for (const invalid of [{ ...source, text: "" }, { ...image, images: ["https://example.test/"] },
    { ...image, text: "also text" }, { ...source, week: "2026-02-31" }, { ...source, provider: "openai" },
    { ...source, text: "x".repeat(60001) }]) assert.equal(scanInput.safeParse(invalid).success, false);
  assert.equal(credentials.safeParse({ ...connection, url: "https://example.test" }).success, false);
});

test("credentials are randomized and scoped to the owner, provider and server secret", () => {
  const original = process.env.LEAFLOG_AI_SECRET;
  try {
    process.env.LEAFLOG_AI_SECRET = "test only";
    const saved = sealKey(1, connection);
    assert.notEqual(saved, sealKey(1, connection));
    assert.equal(openKey(1, "openrouter", saved), connection.apiKey);
    assert.throws(() => openKey(2, "openrouter", saved));
    assert.throws(() => openKey(1, "gemini", saved));
    process.env.LEAFLOG_AI_SECRET = "different";
    assert.throws(() => openKey(1, "openrouter", saved));
  } finally {
    if (original === undefined) delete process.env.LEAFLOG_AI_SECRET;
    else process.env.LEAFLOG_AI_SECRET = original;
  }
});

test("use the configured model with no automatic fallback, reject truncation and hide upstream errors", async t => {
  let status = 200, finish = "stop";
  const request = t.mock.method(globalThis, "fetch", async (_url: string, _init: RequestInit) =>
    status !== 200 ? new Response("sensitive provider text", { status }) :
      Response.json({ choices: [{ finish_reason: finish, message: { content: '{"rows":[]}' } }] }));
  const input = scanInput.parse(source);
  const result = await callProvider(connection, input);
  assert.deepEqual(result.rows, []);
  const [url, options] = request.mock.calls[0].arguments;
  assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(options.redirect, "error");
  assert.equal(JSON.parse(options.body as string).model, "openrouter/free");
  assert.ok(!(options.body as string).includes(connection.apiKey));
  finish = "length";
  await assert.rejects(callProvider(connection, input), /stopped early/);
  status = 401;
  await assert.rejects(callProvider(connection, input), /rejected the API key/);
  status = 429;
  await assert.rejects(callProvider(connection, input), /rate limit/);
  assert.equal(request.mock.calls.length, 4);
});
