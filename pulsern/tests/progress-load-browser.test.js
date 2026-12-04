/* REVIEW-2 M2 + M6 in a real browser, on the real App component:
   - M6: a Supabase read error shows a retry state; nothing is upserted over
     the account until a read succeeds, and the trial is not merged.
   - M2: trial answers on this device auto-merge only into a brand-new
     account created after the trial; an existing account is asked
     ("Add ... to this account?"), Discard merges nothing, Add merges once,
     and the device copy is removed either way. */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { launchBrowser } from "../ops/browser.mjs";
import { todayStr } from "../src/dates.js";
import { QUESTIONS } from "../src/App.jsx";
import { NGN_SAMPLES, CALC_SAMPLES, COVERAGE_SAMPLES } from "../src/ngn-samples.js";

/* Answer whatever item the round shows, the way a student would: tap the
   choices in turn until Check answer is available (one tap for a single
   answer or select-all-that-apply, every item for an ordering question).
   Which item comes first depends on the day, so the tests do not assume one. */
async function pickFirstChoice(page) {
  const check = page.getByRole("button", { name: "Check answer" });
  await page.locator(".opts .opt").first().waitFor({ timeout: 30_000 });
  const opts = page.locator(".opts .opt");
  const n = await opts.count();
  for (let i = 0; i < n; i++) {
    await opts.nth(i).click();
    if (await check.isEnabled()) return;
  }
}

const STUB = `
const offline = { data: null, error: { message: "offline" } };
const q = new Proxy({}, { get(_t, p) { if (p === "then") return (res) => Promise.resolve(offline).then(res); return () => q; } });
const cases = new Proxy({}, { get(_t, p) {
  if (p === "then") return (res) => Promise.resolve(window.__casesOk ? { data: [], error: null } : offline).then(res);
  return () => cases;
} });
const questions = new Proxy({}, { get(_t, p) {
  if (p === "range") return (from) => { (window.__questionRanges ||= []).push(from); return questions; };
  if (p === "then") return (res) => {
    const script = window.__questionPages;
    if (!Array.isArray(script)) return Promise.resolve(offline).then(res);
    if (window.__holdCatalog) {
      const held = window.__holdCatalog;
      window.__holdCatalog = null;
      return held.then(() => {
        const page = script[window.__questionPageIndex || 0] || { data: null, error: { message: "page failed" } };
        window.__questionPageIndex = (window.__questionPageIndex || 0) + 1;
        return Promise.resolve(page).then(res);
      });
    }
    const page = script[window.__questionPageIndex || 0] || { data: null, error: { message: "page failed" } };
    window.__questionPageIndex = (window.__questionPageIndex || 0) + 1;
    return Promise.resolve(page).then(res);
  };
  return () => questions;
} });
const progress = new Proxy({}, { get(_t, p) {
  if (p === "then") return (res) => Promise.resolve(window.__readError ? { data: null, error: { message: "network" } } : window.__nullBlob ? { data: { blob: null, revision: window.__revision || 0 }, error: null } : window.__row ? { data: { blob: window.__row, revision: window.__revision || 0 }, error: null } : { data: null, error: null }).then(res);
  if (p === "delete") { window.__deletes = (window.__deletes || 0) + 1; window.__row = null; window.__hasRow = false; window.__revision = 0; return () => progress; }
  if (p === "update" || p === "insert" || p === "upsert") return (row) => {
    const kind = p;
    const filters = [];
    let aborted = false;
    const thenable = {
      eq(col, val) { filters.push([col, val]); return thenable; },
      select() { return thenable; },
      abortSignal(signal) {
        if (signal?.aborted) aborted = true;
        else signal?.addEventListener?.("abort", () => { aborted = true; });
        return thenable;
      },
      then(onFulfilled, onRejected) {
        const run = (async () => {
          let releaseAfter = null;
          if (window.__holdNextSave) {
            window.__holdNextSave = false;
            releaseAfter = new Promise((resolve) => { window.__releaseSave = resolve; });
          }
          if (window.__stallSave || (window.__stallSaves || 0) > 0) {
            if ((window.__stallSaves || 0) > 0) window.__stallSaves -= 1;
            await new Promise((resolve, reject) => {
              const timer = setTimeout(resolve, 20000);
              const poll = setInterval(() => {
                if (!aborted) return;
                clearInterval(poll);
                clearTimeout(timer);
                const err = new Error("aborted");
                err.code = "aborted";
                reject(err);
              }, 20);
            });
          }
          if (aborted) {
            const err = new Error("aborted");
            err.code = "aborted";
            throw err;
          }
          const expected = filters.find((pair) => pair[0] === "revision")?.[1];
          const current = window.__revision || 0;
          if (typeof window.__hasRow !== "boolean") window.__hasRow = !!window.__row;
          const exists = window.__hasRow;
          if (kind === "insert") {
            if (exists) return { data: [], error: { code: "23505", message: "duplicate" } };
            window.__hasRow = true;
            window.__revision = 1;
            window.__row = row.blob;
            (window.__upserts ||= []).push(row.blob);
            return { data: [{ revision: 1 }], error: null };
          }
          if (!exists || expected !== current) return { data: [], error: null };
          window.__hasRow = true;
          window.__revision = current + 1;
          window.__row = row.blob;
          /* A reset keeps the row and advances its revision (tombstone). */
          if (kind === "update" && row.legacy_hold === true) { window.__deletes = (window.__deletes || 0) + 1; (window.__tombstones ||= []).push({ blob: row.blob, revision: window.__revision }); }
          else (window.__upserts ||= []).push(row.blob);
          const result = { data: [{ revision: window.__revision }], error: null };
          if (releaseAfter) await releaseAfter;
          return result;
        })();
        return run.then(onFulfilled, onRejected);
      },
    };
    return thenable;
  };
  return () => progress;
} });
const parked = new Proxy({}, { get(_t, p) {
  if (p === "then") return (res) => Promise.resolve({ data: window.__pendingRows || [], error: null }).then(res);
  if (p === "delete") { window.__pendingDeletes = (window.__pendingDeletes || 0) + 1; window.__pendingRows = []; return () => parked; }
  return () => parked;
} });
export const supabase = {
  auth: {
    getSession: async () => ({ data: { session: window.__session || null } }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signOut: async () => { window.__signOuts = (window.__signOuts || 0) + 1; return { error: null }; },
  },
  from: (t) => (t === "progress" ? progress : t === "progress_pending_merge" ? parked : t === "questions" ? questions : t === "case_studies" ? cases : q),
  rpc: () => q,
};`;
const supabaseStub = {
  name: "progress-load-test-supabase",
  enforce: "pre",
  resolveId(source, importer) { return (importer ?? "").includes("/src/") && /(^|\/)supabase\.js$/.test(source) ? "\0supabase-stub" : null; },
  load(id) { return id === "\0supabase-stub" ? STUB : null; },
};

let server, browser, base;
beforeAll(async () => {
  server = await createServer({
    configFile: false, root: process.cwd(), plugins: [supabaseStub, react()], logLevel: "silent",
    cacheDir: "node_modules/.vite-progress-load-test", // own dep cache: parallel suites re-optimizing a shared cache can 504 this page
    server: { port: 0, host: "127.0.0.1" },
    optimizeDeps: { include: ["react", "react-dom", "react-dom/client", "react/jsx-dev-runtime"] },
  });
  await server.listen();
  base = server.resolvedUrls.local[0];
  browser = await launchBrowser({ proxy: undefined });
}, 120_000);
afterAll(async () => { await browser?.close(); await server?.close(); });

const NOW = Date.now();
const guest = (startedAt) => ({ v: 1, startedAt, lastAt: startedAt + 60_000, day: null, log: [
  { id: 1, cat: "Pharmacology", diff: 2, correct: true }, { id: 2, cat: "Management of Care", diff: 1, correct: false },
], xp: 20, run: 0, bestRun: 1, ability: null, missSchedule: {} });
const existingRow = { theme: "light", tourSeen: true, xp: 500, bestRun: 7, log: Array.from({ length: 30 }, (_, i) => ({ id: 1000 + i, cat: "Pharmacology", diff: 1, correct: true })), streak: { count: 20, lastDay: "2020-01-01", shield: true } };

async function open({ session, row = null, readError = false, guestData = null, nullBlob = false, oldBackup = false, stallSave = false, pendingKey = false, questionPages = null, casesOk = false, holdCatalog = false }) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/api/**", (r) => r.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  await page.addInitScript(({ session, row, readError, guestData, nullBlob, oldBackup, stallSave, pendingKey, questionPages, casesOk, holdCatalog }) => {
    if (oldBackup && !sessionStorage.getItem("backupSeeded")) { localStorage.setItem("pulsern-progress-backup-v1", JSON.stringify([{ userId: "someone-else", raw: "{}" }])); sessionStorage.setItem("backupSeeded", "1"); }
    if (pendingKey) localStorage.setItem("pulsern-pending-progress-v1:leftover", JSON.stringify({ log: [{ id: 1, correct: true }] }));
    window.__session = session; window.__row = row; window.__readError = readError; window.__nullBlob = nullBlob; window.__upserts = []; window.__stallSave = stallSave; window.__questionPages = questionPages; window.__questionPageIndex = 0; window.__casesOk = casesOk;
    if (holdCatalog) window.__holdCatalog = new Promise((resolve) => { window.__releaseCatalog = resolve; });
    if (guestData && !sessionStorage.getItem("seeded")) { localStorage.setItem("pulsern-guest-v1", JSON.stringify(guestData)); sessionStorage.setItem("seeded", "1"); }
  }, { session, row, readError, guestData, nullBlob, oldBackup, stallSave, pendingKey, questionPages, casesOk, holdCatalog });
  await page.goto(`${base}ops/product-screenshot.html`, { waitUntil: "networkidle" });
  return { ctx, page, errors };
}
const sessionFor = (createdAt) => ({ access_token: "t", user: { id: "u1", created_at: new Date(createdAt).toISOString() } });

describe("M6: a failed progress read never overwrites the account", () => {
  it("shows a retry state, blocks autosave and the trial merge, then loads on retry", async () => {
    const { ctx, page, errors } = await open({ session: sessionFor(NOW - 90 * 86400000), row: existingRow, readError: true, guestData: guest(NOW - 3600_000) });
    try {
      await page.getByRole("heading", { name: "We couldn't load your progress" }).waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1500);
      expect(await page.evaluate(() => window.__upserts.length)).toBe(0);
      expect(await page.evaluate(() => localStorage.getItem("pulsern-guest-v1"))).not.toBeNull();
      await page.evaluate(() => { window.__readError = false; });
      await page.getByRole("button", { name: "Try again" }).click();
      await page.getByText("This account already has progress, so your practice answers weren't added.").waitFor({ timeout: 15_000 });
      expect(await page.evaluate(() => localStorage.getItem("pulsern-guest-v1"))).not.toBeNull();
      await page.waitForTimeout(800);
      const saved = await page.evaluate(() => window.__upserts.at(-1));
      expect(saved.xp).toBe(500);
      expect(saved.log).toHaveLength(30);
      expect(errors).toEqual([]);
    } finally { await ctx.close(); }
  }, 120_000);
});

describe("M2: trial answers and an existing account", () => {
  it("a returning account keeps the trial until Discard practice answers", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row: existingRow, guestData: guest(NOW - 3600_000) });
    try {
      await page.getByText("This account already has progress, so your practice answers weren't added.").waitFor({ timeout: 30_000 });
      expect(await page.evaluate(() => localStorage.getItem("pulsern-guest-v1"))).not.toBeNull();
      const saved = await page.evaluate(() => window.__upserts.at(-1));
      expect(saved.log).toHaveLength(30);
      expect(saved.xp).toBe(500);
      expect(saved.streak.count).toBe(20);
      await page.getByRole("button", { name: "Discard practice answers" }).click();
      await page.waitForFunction(() => localStorage.getItem("pulsern-guest-v1") === null);
    } finally { await ctx.close(); }
  }, 120_000);

  it("a returning account keeps its rows and does not add trial XP", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row: existingRow, guestData: guest(NOW - 3600_000) });
    try {
      await page.getByText("This account already has progress, so your practice answers weren't added.").waitFor({ timeout: 30_000 });
      await page.waitForTimeout(800);
      const saved = await page.evaluate(() => window.__upserts.at(-1));
      expect(saved.log).toHaveLength(30);
      expect(saved.xp).toBe(500);
      expect(saved.missSchedule?.["builtin:2"]).toBeUndefined();
      expect(await page.evaluate(() => localStorage.getItem("pulsern-guest-v1"))).not.toBeNull();
    } finally { await ctx.close(); }
  }, 120_000);

  it("a brand-new account created from the trial merges without asking", async () => {
    const started = NOW - 600_000;
    const { ctx, page } = await open({ session: sessionFor(started + 120_000), row: null, guestData: guest(started) });
    try {
      await page.getByText("Your trial answers are in your account").waitFor({ timeout: 30_000 });
      expect(await page.getByRole("heading", { name: /trial answers to this account\?/ }).count()).toBe(0);
      await page.waitForTimeout(800);
      const saved = await page.evaluate(() => window.__upserts.at(-1));
      expect(saved.log.map((l) => l.key)).toEqual(["builtin:1", "builtin:2"]);
    } finally { await ctx.close(); }
  }, 120_000);

  it("an older account with no saved answers still imports the trial", async () => {
    const started = NOW - 600_000;
    const row = { theme: "light", tourSeen: true, xp: 0, bestRun: 0, log: [], streak: { count: 0, lastDay: null, shield: true } };
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row, guestData: guest(started) });
    try {
      await page.getByText("Your trial answers are in your account").waitFor({ timeout: 30_000 });
      expect(await page.getByText("This account already has progress").count()).toBe(0);
      await page.waitForTimeout(800);
      const saved = await page.evaluate(() => window.__upserts.at(-1));
      expect(saved.log.map((l) => l.key)).toEqual(["builtin:1", "builtin:2"]);
    } finally { await ctx.close(); }
  }, 120_000);
});

describe("N1: a saved row the app cannot open", () => {
  it("is not blamed on the connection, never overwritten or copied to the device, and can be studied without saving", async () => {
    const { ctx, page, errors } = await open({ session: sessionFor(NOW - 90 * 86400000), nullBlob: true, guestData: guest(NOW - 3600_000), oldBackup: true });
    try {
      await page.getByRole("heading", { name: "Your saved progress couldn't be opened" }).waitFor({ timeout: 30_000 });
      expect(await page.getByText("This isn't a connection problem").count()).toBe(1);
      expect(await page.getByRole("button", { name: "Try again" }).count()).toBe(0);
      // R4-2: nothing written to the device, and an old backup from an earlier build is gone
      expect(await page.evaluate(() => localStorage.getItem("pulsern-progress-backup-v1"))).toBeNull();
      expect(await page.getByText(/copy is kept/).count()).toBe(0);
      await page.getByRole("button", { name: "Study without saving" }).click();
      await page.getByRole("heading", { name: "This session isn't being saved" }).waitFor();
      expect(await page.locator(".tour-card").count()).toBe(0); // no first-run tour over a student whose data we could not read
      await page.getByRole("button", { name: "Start today's round" }).first().waitFor();
      await page.waitForTimeout(1500);
      expect(await page.evaluate(() => window.__upserts.length)).toBe(0);
      // R4-1: Stats offers no Reset while not saving, so nothing can delete the unreadable row
      await page.getByRole("button", { name: "Stats", exact: true }).click();
      await page.getByText("Reset is off while this session isn't being saved").waitFor();
      expect(await page.getByRole("button", { name: /Reset all progress/ }).count()).toBe(0);
      expect(await page.getByRole("button", { name: /erase everything/ }).count()).toBe(0);
      expect(await page.evaluate(() => window.__deletes || 0)).toBe(0);
      expect(await page.evaluate(() => window.__upserts.length)).toBe(0);
      // the trial is neither merged nor offered into an account we cannot read
      expect(await page.getByRole("heading", { name: /trial answers to this account\?/ }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally { await ctx.close(); }
  }, 120_000);

  it("a network error keeps the retry copy about the connection", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row: existingRow, readError: true });
    try {
      await page.getByRole("heading", { name: "We couldn't load your progress" }).waitFor({ timeout: 30_000 });
      expect(await page.getByText(/couldn't reach the server/).count()).toBe(1);
    } finally { await ctx.close(); }
  }, 120_000);
});

describe("N2: every sign-out path forgets the trial on this device", () => {
  const trialKey = (page) => page.evaluate(() => localStorage.getItem("pulsern-guest-v1"));
  const signOuts = (page) => page.evaluate(() => window.__signOuts || 0);

  it("from the read-error screen", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row: existingRow, readError: true, guestData: guest(NOW - 3600_000) });
    try {
      await page.getByRole("heading", { name: "We couldn't load your progress" }).waitFor({ timeout: 30_000 });
      expect(await trialKey(page)).not.toBeNull();
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.waitForFunction(() => (window.__signOuts || 0) === 1);
      expect(await trialKey(page)).toBeNull();
    } finally { await ctx.close(); }
  }, 120_000);

  it("from the unreadable-progress screen", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), nullBlob: true, guestData: guest(NOW - 3600_000) });
    try {
      await page.getByRole("heading", { name: "Your saved progress couldn't be opened" }).waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.waitForFunction(() => (window.__signOuts || 0) === 1);
      expect(await trialKey(page)).toBeNull();
    } finally { await ctx.close(); }
  }, 120_000);

  it("from the menu", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row: existingRow, guestData: guest(NOW - 3600_000) });
    try {
      await page.getByText("This account already has progress, so your practice answers weren't added.").waitFor({ timeout: 30_000 });
      expect(await trialKey(page)).not.toBeNull();
      await page.locator("header .menu-btn").click();
      await page.getByRole("button", { name: /Sign out/ }).first().click();
      await page.waitForFunction(() => (window.__signOuts || 0) === 1);
      expect(await trialKey(page)).toBeNull();
    } finally { await ctx.close(); }
  }, 120_000);

  it("from Stats", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row: existingRow, guestData: guest(NOW - 3600_000) });
    try {
      await page.getByText("This account already has progress, so your practice answers weren't added.").waitFor({ timeout: 30_000 });
      expect(await trialKey(page)).not.toBeNull();
      await page.getByRole("button", { name: "Stats", exact: true }).click();
      await page.getByRole("button", { name: "Sign out", exact: true }).click();
      await page.waitForFunction(() => (window.__signOuts || 0) === 1);
      expect(await trialKey(page)).toBeNull();
      expect(await signOuts(page)).toBe(1);
    } finally { await ctx.close(); }
  }, 120_000);
});

describe("REVIEW-4", () => {
  it("R4-2: an old device backup is removed on a normal load too", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row: existingRow, oldBackup: true });
    try {
      await page.getByRole("button", { name: "Stats", exact: true }).waitFor({ timeout: 30_000 });
      await page.waitForFunction(() => localStorage.getItem("pulsern-progress-backup-v1") === null);
    } finally { await ctx.close(); }
  }, 120_000);

  it("R4-2: sign-out removes an old device backup", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row: existingRow, readError: true, oldBackup: true });
    try {
      await page.getByRole("heading", { name: "We couldn't load your progress" }).waitFor({ timeout: 30_000 });
      await page.evaluate(() => localStorage.setItem("pulsern-progress-backup-v1", "[]")); // put back after the load-time clear
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.waitForFunction(() => (window.__signOuts || 0) === 1);
      expect(await page.evaluate(() => localStorage.getItem("pulsern-progress-backup-v1"))).toBeNull();
    } finally { await ctx.close(); }
  }, 120_000);

  it("R4-1: Reset still works when progress loaded normally", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row: existingRow });
    try {
      await page.getByRole("button", { name: "Stats", exact: true }).click({ timeout: 30_000 });
      await page.getByRole("button", { name: /Reset all progress/ }).click();
      await page.getByRole("button", { name: /Yes, erase everything/ }).click();
      await page.waitForFunction(() => (window.__deletes || 0) === 1);
      await page.getByRole("button", { name: "Practice", exact: true }).click();
      await page.getByRole("button", { name: /New questions/ }).click();
      await pickFirstChoice(page);
      await page.getByRole("button", { name: "Check answer" }).click();
      await page.waitForFunction(() => (window.__upserts || []).some((blob) => Array.isArray(blob.log) && blob.log.length === 1));
    } finally { await ctx.close(); }
  }, 120_000);
});

describe("sign-out waits, then asks before leaving a stalled save", () => {
  it("does not sign out until Sign out anyway, and a leftover journal is already gone", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row: existingRow, stallSave: true, pendingKey: true });
    try {
      await page.getByRole("button", { name: "Stats", exact: true }).waitFor({ timeout: 30_000 });
      expect(await page.evaluate(() => localStorage.getItem("pulsern-pending-progress-v1:leftover"))).toBeNull();
      await page.locator("header .menu-btn").click();
      await page.getByRole("button", { name: /Sign out/ }).first().click();
      await page.getByRole("heading", { name: "Still saving your progress." }).waitFor({ timeout: 15_000 });
      expect(await page.evaluate(() => window.__signOuts || 0)).toBe(0);
      await page.getByRole("button", { name: "Sign out anyway" }).click();
      await page.waitForFunction(() => (window.__signOuts || 0) === 1);
      const keys = await page.evaluate(() => Object.keys(localStorage));
      expect(keys.some((key) => key.startsWith("pulsern-pending-progress-v1"))).toBe(false);
    } finally { await ctx.close(); }
  }, 120_000);
});

describe("Today leaves an unresolved due miss and continues", () => {
  it("Leave unresolved serves a new question instead of the same card", async () => {
    const row = {
      theme: "light", tourSeen: true, xp: 40, bestRun: 1,
      log: [
        { id: 7, unclassified: true, key: null, cat: "Pharmacology", diff: 2, correct: false },
        { id: 1001, cat: "Pharmacology", diff: 1, correct: true },
      ],
      streak: { count: 2, lastDay: "2020-01-01", shield: true },
      missSchedule: { 7: { interval: 1, due: "2020-01-02" } },
      fcNew: { day: todayStr(), count: 20 },
      srsMap: {},
    };
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row });
    try {
      await page.getByRole("button", { name: /Start today's round/ }).click({ timeout: 30_000 });
      await page.getByRole("heading", { name: "Which question was this?" }).waitFor({ timeout: 15_000 });
      await page.getByRole("button", { name: "Leave unresolved" }).click();
      await page.getByRole("button", { name: "Check answer" }).waitFor({ timeout: 15_000 });
      expect(await page.getByRole("heading", { name: "Which question was this?" }).count()).toBe(0);
      expect(await page.getByText("Loading a question").count()).toBe(0);
    } finally { await ctx.close(); }
  }, 120_000);

  it("Leave unresolved ends the round when no new question remains", async () => {
    const seen = [...QUESTIONS, ...NGN_SAMPLES, ...CALC_SAMPLES, ...COVERAGE_SAMPLES].map((q) => ({
      id: q.id, source: "builtin", key: `builtin:${q.id}`, cat: q.cat, diff: q.diff || 1, correct: true,
    }));
    const row = {
      theme: "light", tourSeen: true, xp: 40, bestRun: 1,
      log: [...seen, { id: 7, unclassified: true, key: null, cat: "Pharmacology", diff: 2, correct: false }],
      streak: { count: 2, lastDay: "2020-01-01", shield: true },
      missSchedule: { 7: { interval: 1, due: "2020-01-02" } },
      fcNew: { day: todayStr(), count: 20 },
      srsMap: {},
    };
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row });
    try {
      await page.getByRole("button", { name: /Start today's round/ }).click({ timeout: 30_000 });
      await page.getByRole("heading", { name: "Which question was this?" }).waitFor({ timeout: 15_000 });
      await page.getByRole("button", { name: "Leave unresolved" }).click();
      await page.getByRole("button", { name: "Back to Today" }).waitFor({ timeout: 15_000 });
      expect(await page.getByRole("heading", { name: "Which question was this?" }).count()).toBe(0);
    } finally { await ctx.close(); }
  }, 120_000);
});

describe("Review misses can open an unresolved card again in the same screen", () => {
  it("Leave unresolved does not hide the card from the next Review misses sitting", async () => {
    const row = {
      theme: "light", tourSeen: true, xp: 40, bestRun: 1,
      log: [
        { id: 7, unclassified: true, key: null, cat: "Pharmacology", diff: 2, correct: false },
        { id: 1001, source: "bank", key: "bank:1001", cat: "Pharmacology", diff: 1, correct: true },
      ],
      streak: { count: 2, lastDay: "2020-01-01", shield: true },
      missSchedule: { 7: { interval: 1, due: "2020-01-02" } },
      fcNew: { day: todayStr(), count: 20 },
      srsMap: {},
    };
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row });
    try {
      await page.getByRole("button", { name: "Practice", exact: true }).click({ timeout: 30_000 });
      await page.getByRole("button", { name: /Review misses/ }).click();
      await page.getByRole("heading", { name: "Which question was this?" }).waitFor({ timeout: 15_000 });
      await page.getByRole("button", { name: "Leave unresolved" }).click();
      await page.getByRole("button", { name: /Review misses/ }).click();
      await page.getByRole("heading", { name: "Which question was this?" }).waitFor({ timeout: 15_000 });
    } finally { await ctx.close(); }
  }, 120_000);
});

describe("a failed catalog page keeps a saved bank miss visible", () => {
  const partialStem = "Partial catalog stem that must stay hidden from the student.";
  const loadedStem = "Loaded bank miss stem for question 2500 now.";
  const valid = (id, stem) => ({
    id, cat: "Pharmacology", diff: 1, type: "mc", stem,
    options: ["Alpha choice", "Beta choice", "Gamma choice"], answer: 0,
    rationale: "A rationale long enough to pass the catalog validator for this row.",
    elo_rating: 1200,
  });
  const row = {
    theme: "light", tourSeen: true, xp: 10, bestRun: 1,
    log: [{ id: 2500, source: "bank", key: "bank:2500", cat: "Pharmacology", diff: 1, correct: false }],
    streak: { count: 1, lastDay: "2020-01-01", shield: true },
    fcNew: { day: todayStr(), count: 20 },
    srsMap: {},
  };
  const failedPages = [
    { data: Array.from({ length: 1000 }, (_, i) => valid(i + 1, partialStem)), error: null },
    { data: null, error: { message: "page failed" } },
  ];

  it("requests the failing second page and does not install the first page", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row, questionPages: failedPages, casesOk: true });
    try {
      await page.getByRole("heading", { name: "The question catalog didn't load" }).waitFor({ timeout: 30_000 });
      expect(await page.evaluate(() => window.__questionRanges || [])).toContain(1000);
      await page.getByRole("button", { name: "Practice", exact: true }).click();
      await page.getByRole("button", { name: /New questions/ }).click();
      await page.getByRole("button", { name: "Check answer" }).waitFor({ timeout: 15_000 });
      expect(await page.getByText(partialStem).count()).toBe(0);
    } finally { await ctx.close(); }
  }, 120_000);

  it("opens the saved miss after Retry replaces the placeholder", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row, questionPages: failedPages, casesOk: true });
    try {
      await page.getByRole("heading", { name: "The question catalog didn't load" }).waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: "Practice", exact: true }).click();
      await page.getByRole("button", { name: /Review misses/ }).click();
      await page.getByRole("heading", { name: "This question didn't load" }).waitFor({ timeout: 15_000 });
      await page.evaluate((full) => {
        window.__questionPages = [full];
        window.__questionPageIndex = 0;
        window.__casesOk = true;
      }, { data: [valid(2500, loadedStem)], error: null });
      await page.getByRole("button", { name: "Retry" }).first().click();
      await page.getByText(loadedStem).waitFor({ timeout: 15_000 });
      await page.getByRole("radio", { name: /Alpha choice/ }).click();
      await page.getByRole("button", { name: "Check answer" }).click();
      await page.getByText(/CORRECT|INCORRECT/).first().waitFor({ timeout: 15_000 });
    } finally { await ctx.close(); }
  }, 120_000);
});

describe("a stalled save does not block the next one", () => {
  it("shows that the latest answers are not saved, then a later try persists them", async () => {
    const row = {
      theme: "light", tourSeen: true, xp: 0, bestRun: 0, log: [],
      streak: { count: 0, lastDay: null, shield: true },
      fcNew: { day: todayStr(), count: 20 },
      srsMap: {},
    };
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row });
    try {
      await page.getByRole("button", { name: /Start today's round/ }).waitFor({ timeout: 30_000 });
      await page.waitForFunction(() => (window.__upserts || []).length >= 1);
      const before = await page.evaluate(() => window.__upserts.length);
      await page.evaluate(() => { window.__stallSaves = 1; });
      await page.getByRole("button", { name: /Start today's round/ }).click();
      await pickFirstChoice(page);
      await page.getByRole("button", { name: "Check answer" }).click();
      await page.getByRole("heading", { name: "Your latest answers aren't saved yet" }).waitFor({ timeout: 20_000 });
      expect(await page.evaluate(() => window.__upserts.length)).toBe(before);
      await page.evaluate(() => { window.__stallSaves = 0; window.__stallSave = false; });
      await page.getByRole("button", { name: "Try again" }).click();
      await page.waitForFunction((n) => (window.__upserts || []).length > n, before);
      const saved = await page.evaluate(() => window.__upserts.at(-1));
      expect(saved.log.length).toBe(1);
      expect(saved.log[0].correct === true || saved.log[0].correct === false).toBe(true);
    } finally { await ctx.close(); }
  }, 120_000);

  it("does not open another page while a save is still unfinished", async () => {
    const row = {
      theme: "light", tourSeen: true, xp: 0, bestRun: 0, log: [],
      streak: { count: 0, lastDay: null, shield: true },
      fcNew: { day: todayStr(), count: 20 },
      srsMap: {},
    };
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row });
    try {
      await page.getByRole("button", { name: /Start today's round/ }).waitFor({ timeout: 30_000 });
      await page.evaluate(() => { window.__stallSaves = 1; });
      await page.getByRole("button", { name: /Start today's round/ }).click();
      await pickFirstChoice(page);
      await page.getByRole("button", { name: "Check answer" }).click();
      await page.getByRole("button", { name: "Menu" }).click();
      await page.getByRole("button", { name: /Meet the RN behind PulseRN/ }).click();
      await page.getByRole("heading", { name: "Your latest answers aren't saved yet" }).waitFor({ timeout: 20_000 });
      expect(page.url()).not.toContain("/about/");
      expect(await page.getByRole("button", { name: "Menu" }).count()).toBe(1);
    } finally { await ctx.close(); }
  }, 120_000);
});

describe("a loaded catalog that omits a saved miss can be left", () => {
  it("Leave for now continues without deleting the miss", async () => {
    const row = {
      theme: "light", tourSeen: true, xp: 10, bestRun: 1,
      log: [{ id: 2500, source: "bank", key: "bank:2500", cat: "Pharmacology", diff: 1, correct: false }],
      streak: { count: 1, lastDay: "2020-01-01", shield: true },
      fcNew: { day: todayStr(), count: 20 },
      srsMap: {},
    };
    const questionPages = [{
      data: [{
        id: 1, cat: "Pharmacology", diff: 1, type: "mc",
        stem: "A different loaded question that is not the saved miss.",
        options: ["Alpha choice", "Beta choice", "Gamma choice"], answer: 0,
        rationale: "A rationale long enough to pass the catalog validator for this row.",
        elo_rating: 1200,
      }],
      error: null,
    }];
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row, questionPages, casesOk: true });
    try {
      await page.getByRole("button", { name: "Practice", exact: true }).click({ timeout: 30_000 });
      await page.getByRole("button", { name: /Review misses/ }).click();
      await page.getByRole("heading", { name: "This question didn't load" }).waitFor({ timeout: 15_000 });
      await page.getByRole("button", { name: "Leave for now" }).click();
      await page.getByRole("button", { name: /Review misses/ }).waitFor({ timeout: 15_000 });
      expect(await page.getByRole("heading", { name: "This question didn't load" }).count()).toBe(0);
      const saved = await page.evaluate(() => window.__upserts.at(-1));
      expect(saved.log.some((item) => item.key === "bank:2500" && item.correct === false)).toBe(true);
    } finally { await ctx.close(); }
  }, 120_000);
});

describe("reset survives a save that finishes late", () => {
  it("a new answer persists after a pre-reset write responds", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row: existingRow });
    try {
      await page.getByRole("button", { name: "Stats", exact: true }).waitFor({ timeout: 30_000 });
      await page.waitForFunction(() => (window.__upserts || []).length >= 1);
      await page.getByRole("button", { name: "Menu" }).click();
      await page.evaluate(() => { window.__holdNextSave = true; });
      await page.getByRole("button", { name: /Night mode/ }).click();
      await page.getByRole("button", { name: /Settings & Stats/ }).click();
      await page.getByRole("button", { name: /Reset all progress/ }).click();
      await page.getByRole("button", { name: /Yes, erase everything/ }).click();
      await page.waitForFunction(() => (window.__deletes || 0) >= 1);
      await page.evaluate(() => { if (window.__releaseSave) window.__releaseSave(); });
      await page.getByRole("button", { name: "Practice", exact: true }).click();
      await page.getByRole("button", { name: /New questions/ }).click();
      await pickFirstChoice(page);
      await page.getByRole("button", { name: "Check answer" }).click();
      await page.waitForFunction(() => (window.__upserts || []).some((blob) => Array.isArray(blob.log) && blob.log.length === 1));
    } finally { await ctx.close(); }
  }, 120_000);
});

describe("reset keeps the row and advances its revision (Astra, PR #184 review, finding 1)", () => {
  it("never deletes the row, so a stale device cannot match the replacement revision", async () => {
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row: existingRow });
    try {
      await page.getByRole("button", { name: "Stats", exact: true }).click({ timeout: 30_000 });
      const before = await page.evaluate(() => window.__revision || 0);
      await page.getByRole("button", { name: /Reset all progress/ }).click();
      await page.getByRole("button", { name: /Yes, erase everything/ }).click();
      await page.waitForFunction(() => (window.__tombstones || []).length === 1);
      const tomb = await page.evaluate(() => window.__tombstones[0]);
      expect(tomb.revision).toBe(before + 1);
      expect(tomb.blob).toEqual({ resetGeneration: 1 });
      /* the row still exists: a delete would have cleared it */
      expect(await page.evaluate(() => window.__hasRow)).toBe(true);
      await page.getByRole("button", { name: "Practice", exact: true }).click();
      await page.getByRole("button", { name: /New questions/ }).click();
      await pickFirstChoice(page);
      await page.getByRole("button", { name: "Check answer" }).click();
      await page.waitForFunction(() => (window.__upserts || []).some((blob) => Array.isArray(blob.log) && blob.log.length === 1 && blob.resetGeneration === 1));
      /* the next save went on top of the reset revision, never back to 1 */
      expect(await page.evaluate(() => window.__revision)).toBeGreaterThan(before + 1);
    } finally { await ctx.close(); }
  }, 120_000);
});

describe("an open unresolved card learns a late catalog candidate", () => {
  it("shows the bank question when the catalog arrives without leaving the card", async () => {
    const row = {
      theme: "light", tourSeen: true, xp: 10, bestRun: 1,
      log: [{ id: 7, unclassified: true, cat: "Management of Care", diff: 1, correct: false }],
      streak: { count: 1, lastDay: "2020-01-01", shield: true },
      missSchedule: { 7: { interval: 1, due: "2020-01-02" } },
      fcNew: { day: todayStr(), count: 20 },
      srsMap: {},
    };
    const questionPages = [{
      data: [{
        id: 7, cat: "Management of Care", diff: 1, type: "mc",
        stem: "Shared bank stem for the late catalog question seven.",
        options: ["Alpha choice", "Beta choice", "Gamma choice"], answer: 0,
        rationale: "A rationale long enough to pass the catalog validator for this row.",
        elo_rating: 1200,
      }],
      error: null,
    }];
    const { ctx, page } = await open({ session: sessionFor(NOW - 90 * 86400000), row, questionPages, casesOk: true, holdCatalog: true });
    try {
      await page.getByRole("button", { name: "Practice", exact: true }).click({ timeout: 30_000 });
      await page.getByRole("button", { name: /Review misses/ }).click();
      await page.getByRole("heading", { name: "Which question was this?" }).waitFor({ timeout: 15_000 });
      expect(await page.getByRole("button", { name: /Shared bank stem/ }).count()).toBe(0);
      await page.evaluate(() => { window.__releaseCatalog(); });
      await page.getByRole("button", { name: /Shared bank stem/ }).waitFor({ timeout: 15_000 });
      expect(await page.getByRole("heading", { name: "Which question was this?" }).count()).toBe(1);
    } finally { await ctx.close(); }
  }, 120_000);
});
