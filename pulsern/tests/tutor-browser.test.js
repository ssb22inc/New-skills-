/* The AI Tutor in a real browser, on the real App, at a phone size
   (Android Chrome user agent, 390x844, touch). The real /api/ai handler
   (api/ai.js + api/_tutor.js) answers the page's requests, with the
   database and the model stood in for: an in-memory counter that behaves like
   the migration's function, and a scripted model. Nothing here touches
   production.

   Covers: the pill on a question, opening, hint -> Another hint -> Show me,
   what the server is sent (the answer is withheld until Show me), typed and
   spoken follow-ups, the daily bar and the cap, the item-change reset, Labs
   and Help still working, dragging the pill, and voice with and without
   browser support. Set TUTOR_SHOTS=/some/dir to save screenshots. */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import path from "node:path";
import fs from "node:fs";

const db = vi.hoisted(() => ({ counts: new Map(), subs: [] }));
const { getUser, rpc, from, createClient } = vi.hoisted(() => {
  const getUser = vi.fn(async (token) => (token === "test-token" ? { data: { user: { id: "student-1" } }, error: null } : { data: { user: null }, error: { message: "bad" } }));
  const rpc = vi.fn();
  const from = vi.fn();
  return { getUser, rpc, from, createClient: vi.fn(() => ({ auth: { getUser }, from, rpc })) };
});
vi.mock("@supabase/supabase-js", () => ({ createClient }));

import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import AxeBuilder from "@axe-core/playwright";
import { launchBrowser } from "../ops/browser.mjs";
import aiHandler from "../api/ai.js";

/* The moment the app is opened at: the day these tests were written against (PR #199). */
const APP_DAY = "2026-12-02T15:00:00Z";

const SHOTS = process.env.TUTOR_SHOTS || "";
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

/* The database stand-in: same contract as tutor_use_message / tutor_refund_message. */
rpc.mockImplementation(async (fn, args) => {
  const key = `${args.p_user}|${args.p_day}`;
  const n = db.counts.get(key) ?? 0;
  if (fn === "tutor_use_message") {
    if (args.p_cap < 1 || n >= args.p_cap) return { data: null, error: null };
    db.counts.set(key, n + 1); return { data: n + 1, error: null };
  }
  if (fn === "tutor_refund_message") { db.counts.set(key, Math.max(0, n - 1)); return { data: null, error: null }; }
  return { data: null, error: { message: "unknown" } };
});
from.mockImplementation((table) => {
  const rows = table === "subscriptions" ? db.subs : table === "tutor_usage" ? [...db.counts].map(([k, used]) => ({ used, user_id: k.split("|")[0], day: k.split("|")[1] })) : [];
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: rows[0] ?? null, error: null }), then: (res, rej) => Promise.resolve({ data: rows, error: null }).then(res, rej) };
  return chain;
});

const MODEL = { calls: [], leakOnce: false, fail: false };
const realFetch = globalThis.fetch;
let server, browser, base;
const seen = []; // every tutor request body the page sent, parsed

beforeAll(async () => {
  process.env.SUPABASE_URL = "https://stub.example"; process.env.SUPABASE_SERVICE_ROLE_KEY = "svc"; process.env.OPENROUTER_API_KEY = "or";
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (!String(url).includes("openrouter.ai")) return realFetch(url, init);
    const body = JSON.parse(init.body);
    const prompt = body.messages[0].content;
    MODEL.calls.push({ prompt, max: body.max_tokens });
    if (MODEL.fail) return { json: async () => ({}) };
    let text = "Think about what that finding tells you about the client's current status.";
    if (/ONE short nudge/.test(prompt)) text = "Start with the key finding in the stem. What is it telling you is happening?";
    else if (/stronger hint \(under 45/.test(prompt)) text = "Name the principle this item tests, then see which choice follows from it directly.";
    else if (/strongest hint short of the answer/.test(prompt)) text = "Two of these treat a different problem. Cross them off and decide between the rest.";
    else if (/tapped Show me/.test(prompt)) text = `The right choice is ${(/Correct answer: (.*)/.exec(prompt) || [])[1] ?? "the keyed option"}. Here is why it works and why the others do not.`;
    else if (/Student asks:/.test(prompt)) text = "Good question. Tie it back to what the stem says is happening to the client.";
    else if (/lab|Lab/.test(prompt)) text = "Preload is the stretch on the ventricle at the end of filling.";
    return { json: async () => ({ choices: [{ message: { content: text } }] }) };
  });
  server = await createServer({
    configFile: false, root: process.cwd(), mode: "tutor-browser", logLevel: "error",
    cacheDir: "node_modules/.vite-tutor-browser",
    define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("http://127.0.0.1:54321"), "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify("public-placeholder") },
    plugins: [{
      name: "tutor-test-supabase", enforce: "pre",
      resolveId(source, importer) { return (importer ?? "").includes("/src/") && /(?:^|\/)supabase\.js(?:\?.*)?$/.test(source) ? path.resolve("tests/browser/tutor-supabase-mock.js") : null; },
    }, react()],
    server: { host: "127.0.0.1", port: 0 },
    optimizeDeps: { include: ["react", "react-dom", "react-dom/client", "react/jsx-dev-runtime"] },
  });
  await server.listen();
  base = server.resolvedUrls.local[0];
  browser = await launchBrowser({ proxy: undefined });
}, 180_000);
afterAll(async () => { await browser?.close(); await server?.close(); vi.restoreAllMocks(); });

const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

const VOICE_FAKES = () => {
  window.__spoken = []; window.__cancels = 0; window.__recs = [];
  class FakeRec {
    start() { this.started = true; window.__recs.push(this); }
    abort() { this.aborted = true; this.onend?.(); }
    stop() { this.onend?.(); }
  }
  window.SpeechRecognition = FakeRec;
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: { speak: (u) => window.__spoken.push(u.text), cancel: () => { window.__cancels += 1; } } });
  window.SpeechSynthesisUtterance = function (text) { this.text = text; };
  window.__hear = (text, error) => {
    const r = window.__recs.at(-1);
    if (error) { r.onerror?.({ error }); r.onend?.(); return; }
    r.onresult?.({ results: [[{ transcript: text }]] }); r.onend?.();
  };
};
const NO_VOICE = () => {
  delete window.SpeechRecognition; delete window.webkitSpeechRecognition;
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: undefined });
  delete window.SpeechSynthesisUtterance;
};

async function openApp({ voice = "fake", day = 0 } = {}) {
  db.counts.clear();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: ANDROID, deviceScaleFactor: 2, timezoneId: "America/New_York" });
  /* The same day on every run: the app picks the day's practice items from
     the date, so a running clock gave a different first question (an
     ordering item with no option text) on another day. Time still flows
     from here, so timers and saves behave as usual. */
  await ctx.clock.setFixedTime(new Date(APP_DAY));
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(voice === "fake" ? VOICE_FAKES : NO_VOICE);
  await page.route("**/api/ai", async (route) => {
    const req = route.request();
    const body = JSON.parse(req.postData() || "{}");
    if (body.action === "tutor") seen.push({ ...body, _auth: req.headers().authorization || "" });
    const res = { code: 0, body: null };
    res.status = (c) => { res.code = c; return res; };
    res.json = (b) => { res.body = b; return res; };
    await aiHandler({ method: "POST", headers: req.headers(), body }, res);
    await route.fulfill({ status: res.code, contentType: "application/json", body: JSON.stringify(res.body) });
  });
  await page.goto(`${base}ops/product-screenshot.html`, { waitUntil: "networkidle" });
  const skip = page.getByRole("button", { name: "Skip", exact: true });
  await skip.click({ timeout: 60_000 });
  await page.getByRole("button", { name: "Practice", exact: true }).click();
  await page.getByRole("button", { name: "New questions", exact: true }).click();
  await page.locator(".stem").first().waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => document.querySelector(".lab-fab")?.dataset.x !== "", null, { timeout: 10_000 });
  await page.waitForTimeout(500);
  return { ctx, page, errors };
}
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(450); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const pill = (page) => page.locator(".lab-fab");
const dialog = (page) => page.getByRole("dialog", { name: "AI Tutor" });
const lastTutor = () => seen.at(-1);
const barText = (page) => page.locator(".tt-cap-line").innerText();

async function openTutor(page) {
  await pill(page).click();
  await dialog(page).waitFor();
  await page.getByPlaceholder("Ask AI Tutor").waitFor();
  await page.waitForFunction(() => /free messages left today/.test(document.querySelector(".tt-cap-line")?.textContent ?? ""), null, { timeout: 10_000 });
}

describe("AI Tutor, on the real app at phone size", () => {
  it("shows the AI Tutor pill on a question, with the icon, a 44px+ target, and opens the tutor tab first", async () => {
    const { ctx, page, errors } = await openApp();
    try {
      const label = await pill(page).getAttribute("aria-label");
      expect(label).toMatch(/AI Tutor/);
      const box = await pill(page).boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(await pill(page).locator("svg").count()).toBe(1);
      await shot(page, "01-button-on-question.png");
      await openTutor(page);
      expect(await page.getByRole("tab", { name: "AI Tutor" }).getAttribute("aria-selected")).toBe("true");
      expect(await page.getByRole("tab").allInnerTexts()).toEqual(["AI Tutor", "Labs", "Help"]);
      expect(await barText(page)).toBe("10 of 10 free messages left today");
      await shot(page, "02-tutor-open.png");
      expect(errors).toEqual([]);
    } finally { await ctx.close(); }
  }, 180_000);

  it("hint first, Another hint gets stronger, Show me explains; the answer is withheld until Show me", async () => {
    const { ctx, page } = await openApp();
    try {
      seen.length = 0; MODEL.calls.length = 0;
      // pick an answer option on screen first so the tutor sees the pick
      await page.keyboard.press("Escape").catch(() => {});
      await openTutor(page);
      // no reply, no answer yet
      expect(await page.locator(".tt-msg.tutor:not(.tt-typing)").count()).toBe(0);
      await page.getByRole("button", { name: "Give me a hint" }).click();
      await page.locator(".tt-msg.tutor.hint").first().waitFor();
      expect(await barText(page)).toBe("9 of 10 free messages left today");
      const first = lastTutor();
      expect(first.mode).toBe("hint"); expect(first.level).toBe(1);
      expect(first.question.stem.length).toBeGreaterThan(10);
      expect(first.question.options.length).toBeGreaterThan(1);
      expect(first.question.answer).toBeUndefined();
      expect(first.question.rationale).toBeUndefined();
      expect(first.question.guard.length).toBeGreaterThan(0);
      expect(first._auth).toBe("Bearer test-token");
      // the prompt the model saw has no key in it
      expect(MODEL.calls.at(-1).prompt).not.toContain("Correct answer:");

      await page.getByRole("button", { name: "Another hint" }).click();
      await page.waitForFunction(() => document.querySelectorAll(".tt-msg.tutor:not(.tt-typing)").length === 2);
      expect(lastTutor().level).toBe(2);
      await page.getByRole("button", { name: "Another hint" }).click();
      await page.waitForFunction(() => document.querySelectorAll(".tt-msg.tutor:not(.tt-typing)").length === 3);
      expect(lastTutor().level).toBe(3);
      expect(await barText(page)).toBe("7 of 10 free messages left today");
      expect(await page.getByRole("button", { name: "Another hint" }).isDisabled()).toBe(true);
      expect(await page.getByText("That was the strongest hint").isVisible()).toBe(true);
      await shot(page, "03-tutor-hints-7-of-10.png");
      const bar = page.getByRole("progressbar");
      expect(await bar.getAttribute("aria-valuenow")).toBe("7");
      expect(await bar.getAttribute("aria-valuemax")).toBe("10");

      await page.getByRole("button", { name: "Show me" }).click();
      await page.waitForFunction(() => [...document.querySelectorAll(".tt-tag")].some((n) => n.textContent === "Explanation"));
      const shown = lastTutor();
      expect(shown.mode).toBe("show");
      expect(typeof shown.question.answer).toBe("string");
      expect(shown.question.answer.length).toBeGreaterThan(0);
      expect(shown.question.guard).toBeUndefined();
      expect(MODEL.calls.at(-1).prompt).toContain("Correct answer:");
      expect(await barText(page)).toBe("6 of 10 free messages left today");
      expect(await page.getByRole("button", { name: "Show me" }).isDisabled()).toBe(true);
      await shot(page, "04-tutor-show-me.png");
      // every tutor reply stays short: the server asked the model for a bounded answer
      expect(MODEL.calls.map((c) => c.max)).toEqual([130, 130, 130, 360]);
    } finally { await ctx.close(); }
  }, 180_000);

  it("sees the student's pick, and after Check answer the tutor may explain freely", async () => {
    const { ctx, page } = await openApp();
    try {
      seen.length = 0;
      await page.locator(".opt").first().click();
      const picked = (await page.locator(".opt.picked .opt-text").first().innerText()).trim();
      await openTutor(page);
      await page.getByPlaceholder("Ask AI Tutor").fill("Why not the others?");
      await page.getByRole("button", { name: "Send" }).click();
      await page.locator(".tt-msg.you").waitFor();
      await page.waitForFunction(() => document.querySelectorAll(".tt-msg.tutor:not(.tt-typing)").length === 1);
      const before = lastTutor();
      expect(before.mode).toBe("ask");
      expect(before.question.selected).toContain(picked);
      expect(before.question.answered).toBe(false);
      expect(before.question.answer).toBeUndefined();
      expect(await barText(page)).toBe("9 of 10 free messages left today");
      await page.getByRole("button", { name: "Close AI Tutor" }).click();
      await page.getByRole("button", { name: "Check answer" }).click();
      await page.locator(".fb-head, .rationale").first().waitFor();
      await pill(page).click();
      await dialog(page).waitFor();
      await page.getByPlaceholder("Ask AI Tutor").fill("Explain it simply");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelectorAll(".tt-msg.tutor:not(.tt-typing)").length === 2);
      const after = lastTutor();
      expect(after.question.answered).toBe(true);
      expect(after.question.answer.length).toBeGreaterThan(0);
      expect(after.question.rationale.length).toBeGreaterThan(0);
    } finally { await ctx.close(); }
  }, 180_000);

  it("enforces the daily cap on the server, shows the cap-reached state, and keeps Labs open", async () => {
    const { ctx, page } = await openApp();
    try {
      seen.length = 0; MODEL.calls.length = 0;
      await openTutor(page);
      const input = page.getByPlaceholder("Ask AI Tutor");
      for (let i = 0; i < 7; i++) {
        await input.fill(`Question number ${i + 1}`);
        await page.keyboard.press("Enter");
        await page.waitForFunction((n) => document.querySelectorAll(".tt-msg.tutor:not(.tt-typing)").length === n, i + 1);
      }
      expect(await barText(page)).toBe("3 of 10 free messages left today");
      await shot(page, "05-cap-low-3-of-10.png");
      await page.getByRole("button", { name: "Give me a hint" }).click();
      await page.getByRole("button", { name: "Show me" }).click();
      await page.waitForFunction(() => document.querySelectorAll(".tt-msg.tutor:not(.tt-typing)").length === 9);
      await input.fill("One more");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelectorAll(".tt-msg.tutor:not(.tt-typing)").length === 10);
      expect(await barText(page)).toBe("0 of 10 free messages left today");
      expect(await page.locator(".tt-capped").isVisible()).toBe(true);
      expect(await input.isDisabled()).toBe(true);
      expect(await page.getByRole("button", { name: "Show me" }).isDisabled()).toBe(true);
      await shot(page, "06-cap-reached.png");
      expect(MODEL.calls).toHaveLength(10);

      // the server, not the page, holds the line: a direct request is refused too
      const direct = await page.evaluate(async () => {
        const r = await fetch("/api/ai", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" }, body: JSON.stringify({ action: "tutor", mode: "ask", message: "bypass", question: null }) });
        return { status: r.status, body: await r.json() };
      });
      expect(direct.status).toBe(429);
      expect(MODEL.calls).toHaveLength(10);
      // and a second page for the same student sees the same count (shared, not per tab)
      const p2 = await ctx.newPage();
      await p2.route("**/api/ai", async (route) => {
        const body = JSON.parse(route.request().postData() || "{}");
        const res = { code: 0, body: null }; res.status = (c) => { res.code = c; return res; }; res.json = (b) => { res.body = b; return res; };
        await aiHandler({ method: "POST", headers: route.request().headers(), body }, res);
        await route.fulfill({ status: res.code, contentType: "application/json", body: JSON.stringify(res.body) });
      });
      await p2.goto(`${base}ops/product-screenshot.html`);
      const usage = await p2.evaluate(async () => (await (await fetch("/api/ai", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" }, body: JSON.stringify({ action: "tutor", mode: "usage" }) })).json()).usage);
      expect(usage).toMatchObject({ used: 10, left: 0, cap: 10 });

      // Labs is still there
      await page.getByRole("tab", { name: "Labs" }).click();
      await page.getByPlaceholder(/Search a lab value/).fill("potassium");
      expect(await page.locator(".lp-row").count()).toBeGreaterThan(0);
    } finally { await ctx.close(); }
  }, 240_000);

  it("a message that fails does not use one, and an anonymous request is refused", async () => {
    const { ctx, page } = await openApp();
    try {
      await openTutor(page);
      MODEL.fail = true;
      await page.getByRole("button", { name: "Give me a hint" }).click();
      await page.getByRole("alert").waitFor({ timeout: 30_000 });
      MODEL.fail = false;
      expect(await page.getByRole("alert").innerText()).toMatch(/didn't use a message/);
      expect([...db.counts.values()].reduce((a, b) => a + b, 0)).toBe(0);
      const anon = await page.evaluate(async () => (await fetch("/api/ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "tutor", mode: "hint", question: { stem: "x" } }) })).status);
      expect(anon).toBe(401);
    } finally { MODEL.fail = false; await ctx.close(); }
  }, 240_000);

  it("starts a fresh thread on the next question", async () => {
    const { ctx, page } = await openApp();
    try {
      await openTutor(page);
      await page.getByRole("button", { name: "Give me a hint" }).click();
      await page.locator(".tt-msg.tutor:not(.tt-typing)").first().waitFor();
      const stem1 = await page.evaluate(() => window.__stem = document.querySelector(".stem")?.textContent);
      await page.getByRole("button", { name: "Close AI Tutor" }).click();
      await page.locator(".opt").first().click();
      await page.getByRole("button", { name: "Check answer" }).click();
      await page.getByRole("button", { name: /Next question|Continue/ }).click();
      await page.waitForFunction((s) => document.querySelector(".stem")?.textContent !== s, stem1);
      await pill(page).click();
      await dialog(page).waitFor();
      expect(await page.locator(".tt-msg").count()).toBe(0);
      expect(await page.getByRole("button", { name: "Give me a hint" }).isEnabled()).toBe(true);
    } finally { await ctx.close(); }
  }, 240_000);

  it("keeps Labs: ranges, search, AI lookup, and Help chat all still work", async () => {
    const { ctx, page } = await openApp();
    try {
      await openTutor(page);
      await page.getByRole("tab", { name: "Labs" }).click();
      await page.getByRole("tabpanel", { name: "Labs" }).waitFor();
      expect(await page.locator(".lp-group-btn").count()).toBeGreaterThan(3);
      await page.getByRole("button", { name: /Electrolytes/ }).click();
      expect(await page.locator(".lp-row").count()).toBeGreaterThan(0);
      await shot(page, "07-labs-tab.png");
      const search = page.getByPlaceholder(/Search a lab value/);
      await search.fill("potassium");
      expect(await page.locator(".lp-row mark").count()).toBeGreaterThan(0);
      await search.fill("what is preload");
      await page.getByRole("button", { name: /Ask AI/ }).click();
      await page.locator(".lp-ai").waitFor();
      expect(await page.locator(".lp-ai-text").innerText()).toMatch(/Preload/);
      // the lab lookup is not a tutor message: nothing was counted
      expect([...db.counts.values()].reduce((a, b) => a + b, 0)).toBe(0);
      await page.getByRole("tab", { name: "Help" }).click();
      await page.getByPlaceholder("Type a question…").fill("How does readiness work?");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.locator(".chat-msg.ai").first().waitFor();
      // the ☰ menu's Lab values reference still opens Labs directly
      await page.getByRole("button", { name: "Close AI Tutor" }).click();
      await page.getByRole("button", { name: "Menu" }).click();
      await page.getByRole("button", { name: /Lab values reference/ }).click();
      await page.getByRole("tabpanel", { name: "Labs" }).waitFor();
      expect(await page.getByRole("tab", { name: "Labs" }).getAttribute("aria-selected")).toBe("true");
    } finally { await ctx.close(); }
  }, 240_000);

  it("drags like the old button and remembers its spot; keyboard arrows move it", async () => {
    const { ctx, page } = await openApp();
    try {
      // wait until the pill has stopped moving (a slow runner is still gliding it into place)
      let before = await pill(page).boundingBox();
      for (let i = 0; i < 40; i++) {
        await page.waitForTimeout(150);
        const now = await pill(page).boundingBox();
        const still = Math.abs(now.x - before.x) < 0.5 && Math.abs(now.y - before.y) < 0.5;
        before = now;
        if (still && i > 2) break;
      }
      // the pill may be tucked partly off screen on a long page: grab its on-screen part
      const L = Math.max(before.x, 0), R = Math.min(before.x + before.width, 390), T = Math.max(before.y, 0), B = Math.min(before.y + before.height, 844);
      const from = { x: (L + R) / 2, y: (T + B) / 2 };
      expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest(".lab-fab") !== null, [from.x, from.y])).toBe(true);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      const dy = from.y < 422 ? 220 : -160; // toward the middle of the screen, wherever the pill settled
      await page.mouse.move(from.x - 90, from.y + dy, { steps: 12 });
      // follows the finger (poll: a slow runner paints the move a few frames late)
      await page.waitForFunction((y0) => Math.abs(document.querySelector(".lab-fab").getBoundingClientRect().y - y0) > 100, before.y, { timeout: 5_000 }).catch(async (e) => {
        throw new Error(`pill did not follow the drag: before=${JSON.stringify(before)} now=${JSON.stringify(await pill(page).boundingBox())} class=${await pill(page).getAttribute("class")} ${e.message}`);
      });
      expect(await pill(page).evaluate((el) => el.classList.contains("dragging"))).toBe(true);
      await page.mouse.up();
      await page.waitForTimeout(500);
      const after = await pill(page).boundingBox();
      expect(await page.locator(".toolkit.open").count()).toBe(0); // a drag is not a tap
      const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("pulsern-labfab-v1")));
      expect(["left", "right"]).toContain(stored.side);
      await pill(page).focus();
      await page.keyboard.press("ArrowUp");
      await page.waitForTimeout(500);
      const up = await pill(page).boundingBox();
      expect(up.y).toBeLessThanOrEqual(after.y);
      await shot(page, "08-button-dragged.png");
    } finally { await ctx.close(); }
  }, 180_000);

  it("never covers an answer option or a control, and falls back to the round icon when the pill cannot fit", async () => {
    const { ctx, page } = await openApp();
    try {
      const fab = await pill(page).boundingBox();
      const rects = await page.evaluate(() => [...document.querySelectorAll("main button, main .stem, nav.tabs, header.top")].map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
      const hit = rects.filter((r) => fab.x < r.x + r.w - 0.5 && fab.x + fab.width > r.x + 0.5 && fab.y < r.y + r.h - 0.5 && fab.y + fab.height > r.y + 0.5);
      expect(hit).toEqual([]);
      const compact = await pill(page).evaluate((el) => !el.classList.contains("pill"));
      const text = await pill(page).innerText();
      expect(compact ? text.trim() : text.trim()).toBe(compact ? "" : "AI Tutor");
    } finally { await ctx.close(); }
  }, 180_000);

  it("voice: mic fills the box, speaker reads a reply on demand only, both stop on close", async () => {
    const { ctx, page } = await openApp({ voice: "fake" });
    try {
      await openTutor(page);
      await page.getByRole("button", { name: "Give me a hint" }).click();
      await page.locator(".tt-msg.tutor:not(.tt-typing)").first().waitFor();
      // off by default: nothing was read aloud
      expect(await page.evaluate(() => window.__spoken.length)).toBe(0);
      const speaker = page.getByRole("button", { name: "Read this reply aloud" });
      await speaker.click();
      const spoken = await page.evaluate(() => window.__spoken);
      expect(spoken).toHaveLength(1);
      expect(spoken[0]).toBe(await page.locator(".tt-msg.tutor:not(.tt-typing) .tt-text").first().innerText());
      expect(await page.getByRole("button", { name: "Stop reading aloud" }).getAttribute("aria-pressed")).toBe("true");
      await page.getByRole("button", { name: "Stop reading aloud" }).click();
      expect(await page.evaluate(() => window.__cancels)).toBeGreaterThan(0);

      const mic = page.getByRole("button", { name: "Ask by voice" });
      const mb = await mic.boundingBox();
      expect(mb.width).toBeGreaterThanOrEqual(44); expect(mb.height).toBeGreaterThanOrEqual(44);
      await mic.click();
      await page.getByText("Listening…").waitFor();
      await shot(page, "09-voice-listening.png");
      await page.evaluate(() => window.__hear("why is potassium important"));
      await page.waitForFunction(() => document.querySelector(".tt-input, textarea, input[placeholder='Ask AI Tutor']")?.value === "why is potassium important", null, { timeout: 5_000 });
      expect(await page.getByPlaceholder("Ask AI Tutor").inputValue()).toBe("why is potassium important");
      await page.getByText("Listening…").waitFor({ state: "detached", timeout: 5_000 });
      const beforeUsed = await barText(page);
      await page.getByRole("button", { name: "Send" }).click();
      await page.waitForFunction(() => document.querySelectorAll(".tt-msg.tutor:not(.tt-typing)").length === 2);
      expect(lastTutor().message).toBe("why is potassium important");
      expect(await barText(page)).not.toBe(beforeUsed); // a spoken question counts as one message
      // mic errors are plain words
      await mic.click();
      await page.evaluate(() => window.__hear("", "not-allowed"));
      expect(await page.getByRole("alert").innerText()).toMatch(/microphone is blocked/i);
      // closing the panel stops the voice
      await page.getByRole("button", { name: "Read this reply aloud" }).first().click();
      const c1 = await page.evaluate(() => window.__cancels);
      await page.getByRole("button", { name: "Close AI Tutor" }).click();
      expect(await page.evaluate(() => window.__cancels)).toBeGreaterThan(c1);
    } finally { await ctx.close(); }
  }, 240_000);

  it("voice: with no browser support the mic and speaker are simply absent and typing still works", async () => {
    const { ctx, page, errors } = await openApp({ voice: "none" });
    try {
      await openTutor(page);
      await page.getByRole("button", { name: "Give me a hint" }).click();
      await page.locator(".tt-msg.tutor:not(.tt-typing)").first().waitFor();
      expect(await page.getByRole("button", { name: "Ask by voice" }).count()).toBe(0);
      expect(await page.getByRole("button", { name: /Read this reply aloud/ }).count()).toBe(0);
      await page.getByPlaceholder("Ask AI Tutor").fill("still typing");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelectorAll(".tt-msg.tutor:not(.tt-typing)").length === 2);
      await shot(page, "10-no-voice-support.png");
      expect(errors).toEqual([]);
    } finally { await ctx.close(); }
  }, 240_000);

  it("is reachable from the keyboard: tabs arrow-key, Escape closes and focus returns to the pill", async () => {
    const { ctx, page } = await openApp();
    try {
      await pill(page).focus();
      await page.keyboard.press("Enter");
      await dialog(page).waitFor();
      await page.getByRole("tab", { name: "AI Tutor" }).focus();
      await page.keyboard.press("ArrowRight");
      expect(await page.getByRole("tab", { name: "Labs" }).getAttribute("aria-selected")).toBe("true");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(400);
      expect(await page.locator(".toolkit.open").count()).toBe(0);
      expect(await page.evaluate(() => document.activeElement?.classList.contains("lab-fab"))).toBe(true);
    } finally { await ctx.close(); }
  }, 180_000);

  it("has no serious accessibility violations on the tutor, Labs and Help tabs, in light and night mode", async () => {
    const { ctx, page } = await openApp();
    try {
      await openTutor(page);
      await page.getByRole("button", { name: "Give me a hint" }).click();
      await page.locator(".tt-msg.tutor:not(.tt-typing)").first().waitFor();
      await page.waitForTimeout(450);
      const bad = async (label) => {
        const r = await new AxeBuilder({ page }).include(".toolkit.open").analyze();
        return r.violations.filter((v) => ["serious", "critical"].includes(v.impact)).map((v) => `${label}: ${v.id} ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
      };
      const found = [];
      found.push(...await bad("light tutor"));
      await page.getByRole("tab", { name: "Labs" }).click(); found.push(...await bad("light labs"));
      await page.getByRole("tab", { name: "Help" }).click(); found.push(...await bad("light help"));
      await page.evaluate(() => { document.querySelector(".app").dataset.theme = "dim"; });
      await page.getByRole("tab", { name: "AI Tutor" }).click();
      await page.waitForTimeout(450);
      await shot(page, "11-tutor-night-mode.png");
      found.push(...await bad("night tutor"));
      await page.getByRole("tab", { name: "Labs" }).click(); found.push(...await bad("night labs"));
      expect(found).toEqual([]);
    } finally { await ctx.close(); }
  }, 240_000);

  it("lifts the sheet above the on-screen keyboard so the question box stays visible", async () => {
    const { ctx, page } = await openApp();
    try {
      await page.evaluate(() => {
        const vv = new EventTarget(); vv.height = window.innerHeight; vv.offsetTop = 0; vv.width = window.innerWidth;
        Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
        window.__vv = vv;
      });
      await pill(page).click();
      await dialog(page).waitFor();
      await page.waitForTimeout(450);
      expect(await page.evaluate(() => document.querySelector(".toolkit").style.getPropertyValue("--tk-kb"))).toBe("0px");
      await page.evaluate(() => { window.__vv.height = 500; window.__vv.dispatchEvent(new Event("resize")); });
      await page.waitForTimeout(100);
      const kb = await page.evaluate(() => document.querySelector(".toolkit").style.getPropertyValue("--tk-kb"));
      expect(kb).toBe(`${844 - 500}px`);
      const box = await page.locator(".toolkit").boundingBox();
      expect(box.y + box.height).toBeLessThanOrEqual(500 + 1); // the sheet ends where the keyboard starts
      await page.evaluate(() => { window.__vv.height = window.innerHeight; window.__vv.dispatchEvent(new Event("resize")); });
    } finally { await ctx.close(); }
  }, 180_000);
  it("also reads the card on Flashcards and the step on a Case Study", async () => {
    const { ctx, page, errors } = await openApp();
    try {
      // Flashcards: the front is the question and the back is withheld until the card is flipped
      await page.getByRole("button", { name: "Cards", exact: true }).click();
      await page.getByRole("button", { name: "Leave round", exact: true }).click();
      await page.getByRole("button", { name: "Show answer" }).waitFor({ timeout: 30_000 });
      await openTutor(page);
      seen.length = 0;
      await page.getByRole("button", { name: "Give me a hint" }).click();
      await page.locator(".tt-msg.tutor.hint").first().waitFor();
      expect(lastTutor().question.kind).toBe("card");
      expect(lastTutor().question.stem.length).toBeGreaterThan(3);
      expect(lastTutor().question.answer).toBeUndefined();
      await page.getByRole("button", { name: "Close AI Tutor" }).click();
      await page.getByRole("button", { name: "Show answer" }).click();
      await openTutor(page);
      await page.getByPlaceholder("Ask AI Tutor").fill("Help me remember this");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelectorAll(".tt-msg.tutor:not(.tt-typing)").length >= 2);
      expect(lastTutor().question.answered).toBe(true);
      expect(lastTutor().question.answer.length).toBeGreaterThan(0);
      // Case Study: begin a case, reach a question step, the tutor sees the step
      await page.getByRole("button", { name: "Close AI Tutor" }).click();
      await page.getByRole("button", { name: "Cases", exact: true }).click();
      await page.getByRole("button", { name: "Leave round", exact: true }).click();
      await page.getByRole("button", { name: /Open case/ }).first().click();
      await page.getByRole("button", { name: "Begin case →" }).click();
      await page.locator(".opt").first().waitFor({ timeout: 30_000 });
      await openTutor(page);
      seen.length = 0;
      await page.getByRole("button", { name: "Give me a hint" }).click();
      await page.locator(".tt-msg.tutor.hint").first().waitFor();
      expect(lastTutor().question.kind).toBe("case");
      expect(lastTutor().question.options.length).toBeGreaterThan(1);
      expect(lastTutor().question.answer).toBeUndefined();
      expect(errors).toEqual([]);
    } finally { await ctx.close(); }
  }, 180_000);
});
