/* The AI Tutor on the server: the daily cap is enforced here, counted before
   the model is called, shared across devices and concurrent requests, reset
   by the Eastern day, and the hint rules hold even when the model misbehaves.
   The store is an in-memory stand-in with the same contract as the database
   function (api/_tutor.js, migration 20261202100000_tutor_usage.sql). */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { getUser, rpc, from, createClient } = vi.hoisted(() => {
  const getUser = vi.fn();
  const rpc = vi.fn();
  const from = vi.fn();
  const createClient = vi.fn(() => ({ auth: { getUser }, from, rpc }));
  return { getUser, rpc, from, createClient };
});
vi.mock("@supabase/supabase-js", () => ({ createClient }));

import { runTutor } from "../api/_tutor.js";
import aiHandler from "../api/ai.js";
import { TUTOR_FREE_DAILY_CAP, TUTOR_PAID_DAILY_CAP } from "../src/tutor-core.js";
import { quotaDay } from "../api/_speak.js";

const user = { id: "student-1" };

function memoryStore({ paid = false, failTake = false } = {}) {
  const rows = new Map();
  return {
    rows,
    async paid() { return paid; },
    async used(uid, day) { return rows.get(`${uid}|${day}`) ?? 0; },
    async take(uid, day, cap) {
      if (failTake) throw new Error("db down");
      const k = `${uid}|${day}`; const n = rows.get(k) ?? 0;
      if (cap < 1 || n >= cap) return null;
      rows.set(k, n + 1); return n + 1;
    },
    async give(uid, day) { const k = `${uid}|${day}`; rows.set(k, Math.max(0, (rows.get(k) ?? 0) - 1)); },
  };
}

const q = {
  kind: "question", type: "mc", stem: "Which finding is expected with hypokalemia?",
  options: ["Muscle weakness", "Hyperreflexia", "Hypertension"], selected: [], answered: false,
  answer: "Muscle weakness", rationale: "Low potassium weakens muscles.", guard: ["Muscle weakness"],
};
const NOON = Date.parse("2026-12-02T17:00:00Z");

describe("daily cap", () => {
  it("lets exactly 10 messages through, then answers 429 without calling the model", async () => {
    const store = memoryStore(); const ask = vi.fn(async () => "Think about what low potassium does to muscles.");
    for (let i = 0; i < TUTOR_FREE_DAILY_CAP; i++) {
      const r = await runTutor({ body: { mode: "hint", level: 1, question: q }, user, store, ask, now: NOON });
      expect(r.status).toBe(200);
      expect(r.body.usage).toMatchObject({ used: i + 1, cap: 10, left: 9 - i });
    }
    expect(ask).toHaveBeenCalledTimes(10);
    const over = await runTutor({ body: { mode: "hint", level: 1, question: q }, user, store, ask, now: NOON });
    expect(over.status).toBe(429);
    expect(over.body.usage.left).toBe(0);
    expect(ask).toHaveBeenCalledTimes(10);
  });

  it("counts every kind of message once: hint, Another hint, Show me, typed", async () => {
    const store = memoryStore(); const ask = vi.fn(async () => "A short reply.");
    await runTutor({ body: { mode: "hint", level: 1, question: q }, user, store, ask, now: NOON });
    await runTutor({ body: { mode: "hint", level: 2, question: q }, user, store, ask, now: NOON });
    await runTutor({ body: { mode: "show", question: q }, user, store, ask, now: NOON });
    const last = await runTutor({ body: { mode: "ask", message: "why?", question: q }, user, store, ask, now: NOON });
    expect(last.body.usage.used).toBe(4);
  });

  it("holds under concurrent requests", async () => {
    const store = memoryStore(); const ask = async () => "ok";
    const results = await Promise.all(Array.from({ length: 25 }, () => runTutor({ body: { mode: "hint", question: q }, user, store, ask, now: NOON })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(10);
    expect(results.filter((r) => r.status === 429)).toHaveLength(15);
  });

  it("is per student and resets on the next Eastern day", async () => {
    const store = memoryStore(); const ask = async () => "ok";
    for (let i = 0; i < 10; i++) await runTutor({ body: { mode: "hint", question: q }, user, store, ask, now: NOON });
    expect((await runTutor({ body: { mode: "hint", question: q }, user, store, ask, now: NOON })).status).toBe(429);
    expect((await runTutor({ body: { mode: "hint", question: q }, user: { id: "other" }, store, ask, now: NOON })).status).toBe(200);
    // 04:59Z on Dec 3 is still Dec 2 in Eastern; 05:00Z is the new day
    expect(quotaDay(Date.parse("2026-12-03T04:59:00Z"))).toBe("2026-12-02");
    const justBefore = await runTutor({ body: { mode: "hint", question: q }, user, store, ask, now: Date.parse("2026-12-03T04:59:00Z") });
    expect(justBefore.status).toBe(429);
    const nextDay = await runTutor({ body: { mode: "hint", question: q }, user, store, ask, now: Date.parse("2026-12-03T05:00:00Z") });
    expect(nextDay.status).toBe(200);
    expect(nextDay.body.usage.used).toBe(1);
  });

  it("gives paid students the higher ceiling and no free bar", async () => {
    const store = memoryStore({ paid: true });
    const r = await runTutor({ body: { mode: "hint", question: q }, user, store, ask: async () => "ok", now: NOON });
    expect(r.body.usage).toMatchObject({ paid: true, cap: TUTOR_PAID_DAILY_CAP });
    for (let i = 0; i < 20; i++) await runTutor({ body: { mode: "hint", question: q }, user, store, ask: async () => "ok", now: NOON });
    expect((await runTutor({ body: { mode: "hint", question: q }, user, store, ask: async () => "ok", now: NOON })).status).toBe(200);
  });

  it("reading the count does not use a message", async () => {
    const store = memoryStore(); const ask = vi.fn();
    const r = await runTutor({ body: { mode: "usage" }, user, store, ask, now: NOON });
    expect(r.status).toBe(200);
    expect(r.body.usage).toMatchObject({ used: 0, left: 10 });
    expect(ask).not.toHaveBeenCalled();
    expect(store.rows.size).toBe(0);
  });

  it("gives the message back when the model fails, and spends nothing when it cannot count", async () => {
    const store = memoryStore();
    const r = await runTutor({ body: { mode: "hint", question: q }, user, store, ask: async () => "", now: NOON });
    expect(r.status).toBe(502);
    expect(await store.used(user.id, quotaDay(NOON))).toBe(0);
    const ask = vi.fn(async () => "ok");
    const down = await runTutor({ body: { mode: "hint", question: q }, user, store: memoryStore({ failTake: true }), ask, now: NOON });
    expect(down.status).toBe(503);
    expect(ask).not.toHaveBeenCalled();
  });

  it("refuses bad requests without using a message", async () => {
    const store = memoryStore(); const ask = vi.fn();
    expect((await runTutor({ body: { mode: "nope" }, user, store, ask })).status).toBe(400);
    expect((await runTutor({ body: { mode: "hint" }, user, store, ask })).status).toBe(400);
    expect((await runTutor({ body: { mode: "ask", message: "  " }, user, store, ask })).status).toBe(400);
    expect(ask).not.toHaveBeenCalled();
    expect(store.rows.size).toBe(0);
  });
});

describe("hints first", () => {
  it("never puts the answer or rationale in the prompt before Show me, even if the client sends them", async () => {
    const prompts = [];
    const ask = async (_p, prompt) => { prompts.push(prompt); return "Think about what potassium does for nerves and muscles."; };
    for (const mode of ["hint", "ask"]) {
      await runTutor({ body: { mode, level: 2, message: "help", question: q }, user, store: memoryStore(), ask, now: NOON });
    }
    for (const p of prompts) {
      expect(p).not.toContain("Correct answer:");
      expect(p).not.toContain("weakens muscles");
    }
    const shown = [];
    await runTutor({ body: { mode: "show", question: q }, user, store: memoryStore(), ask: async (_p, prompt) => { shown.push(prompt); return "Muscle weakness is right."; }, now: NOON });
    expect(shown[0]).toContain("Correct answer: Muscle weakness");
  });

  it("answers a leaking hint once more, then falls back to a safe hint", async () => {
    const replies = ["The answer is muscle weakness.", "It is muscle weakness, since potassium is low."];
    const ask = vi.fn(async () => replies.shift() ?? "muscle weakness");
    const r = await runTutor({ body: { mode: "hint", level: 1, question: q }, user, store: memoryStore(), ask, now: NOON });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(r.status).toBe(200);
    expect(r.body.text).not.toMatch(/muscle weakness/i);
    expect(r.body.usage.used).toBe(1); // still one message
  });

  it("uses the clean second draft when the retry behaves", async () => {
    const replies = ["The correct answer is muscle weakness.", "Picture what low potassium does to the way muscles fire."];
    const r = await runTutor({ body: { mode: "hint", question: q }, user, store: memoryStore(), ask: async () => replies.shift(), now: NOON });
    expect(r.body.text).toBe("Picture what low potassium does to the way muscles fire.");
  });

  it("lets Show me and post-answer replies name the answer", async () => {
    const r = await runTutor({ body: { mode: "show", question: q }, user, store: memoryStore(), ask: async () => "The answer is muscle weakness because...", now: NOON });
    expect(r.body.text).toMatch(/muscle weakness/);
    const after = await runTutor({ body: { mode: "ask", message: "why", question: { ...q, answered: true } }, user, store: memoryStore(), ask: async () => "Muscle weakness, because...", now: NOON });
    expect(after.body.text).toMatch(/Muscle weakness/);
  });

  it("keeps outputs short: a token budget per mode", async () => {
    const budgets = [];
    const ask = async (_p, _prompt, max) => { budgets.push(max); return "ok"; };
    for (const mode of ["hint", "ask", "show"]) await runTutor({ body: { mode, message: "m", question: q }, user, store: memoryStore(), ask, now: NOON });
    expect(budgets).toEqual([130, 220, 360]);
  });
});

describe("/api/ai tutor door", () => {
  const ENV = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "OPENROUTER_API_KEY"];
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  let fetchSpy;
  const res = () => { const r = { code: 0, body: null }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
  const call = async (body, headers = {}) => { const r = res(); await aiHandler({ method: "POST", headers, body }, r); return r; };

  beforeEach(() => {
    process.env.SUPABASE_URL = "https://stub.example"; process.env.SUPABASE_SERVICE_ROLE_KEY = "svc"; process.env.OPENROUTER_API_KEY = "or";
    getUser.mockReset(); rpc.mockReset(); from.mockReset();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ json: async () => ({ choices: [{ message: { content: "Picture what low potassium does to muscles." } }] }) });
  });
  afterEach(() => { fetchSpy.mockRestore(); for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

  it("answers an anonymous caller 401 and never counts or calls the model", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { message: "no" } });
    for (const headers of [{}, { authorization: "Bearer bad" }]) {
      const r = await call({ action: "tutor", mode: "hint", question: q }, headers);
      expect(r.code).toBe(401);
    }
    expect(rpc).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("serves a signed-in student, counting through the database function", async () => {
    getUser.mockResolvedValue({ data: { user }, error: null });
    from.mockReturnValue({ select: () => ({ eq: async () => ({ data: [{ plan: "pass1", expires_at: new Date(Date.now() + 86400000).toISOString(), exams_granted: 0 }], error: null }) }) });
    rpc.mockResolvedValue({ data: 3, error: null });
    const r = await call({ action: "tutor", mode: "hint", question: q }, { authorization: "Bearer good" });
    expect(r.code).toBe(200);
    expect(r.body.usage).toMatchObject({ used: 3, cap: 10, left: 7, paid: false });
    expect(rpc).toHaveBeenCalledWith("tutor_use_message", expect.objectContaining({ p_user: "student-1", p_cap: 10 }));
    const sent = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(sent.max_tokens).toBe(130);
  });

  it("answers 429 at the cap through the real handler", async () => {
    getUser.mockResolvedValue({ data: { user }, error: null });
    from.mockReturnValue({ select: () => ({ eq: async () => ({ data: [], error: null }) }) });
    rpc.mockResolvedValue({ data: null, error: null });
    const r = await call({ action: "tutor", mode: "hint", question: q }, { authorization: "Bearer good" });
    expect(r.code).toBe(429);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("leaves the plain prompt path as it was", async () => {
    getUser.mockResolvedValue({ data: { user }, error: null });
    const r = await call({ provider: "claude", prompt: "hello" }, { authorization: "Bearer good" });
    expect(r.code).toBe(200);
    expect(r.body.text).toMatch(/potassium/);
  });
});
