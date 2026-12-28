/* Lead capture and the admin leads list.
   POST /api/leads is public. GET /api/leads is admin-only. Secrets stay
   server-side; a missing key must fail closed without echoing the value. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeSupabase, fakeRes } from "./helpers/fake-supabase.js";

let db;
vi.mock("@supabase/supabase-js", () => ({ createClient: () => db }));

const ENV_KEYS = [
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "RESEND_API_KEY",
  "RESEND_FROM_EMAIL",
  "RESEND_AUDIENCE_ID",
  "ADMIN_EMAILS",
];

const savedEnv = {};

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  process.env.SUPABASE_URL = "http://supabase.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-for-tests";
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.RESEND_FROM_EMAIL = "PulseRN <sheldon@pulsern.app>";
  process.env.RESEND_AUDIENCE_ID = "aud_test";
  process.env.ADMIN_EMAILS = "owner@pulsern.app, other-admin@pulsern.app";
  db = fakeSupabase(
    { leads: [], lead_attempts: [], reviewers: [{ user_id: "u-admin" }] },
    {
      users: {
        "t-admin": { id: "u-admin", email: "Owner@PulseRN.app", email_confirmed_at: "2026-01-01T00:00:00.000Z" },
        "t-student": { id: "u-student", email: "student@example.com", email_confirmed_at: "2026-01-01T00:00:00.000Z" },
        "t-listed": { id: "u-listed", email: "other-admin@pulsern.app", email_confirmed_at: "2026-01-01T00:00:00.000Z" },
      },
      unique: { leads: [["email"]] },
    },
  );
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ id: "email_1" }),
    text: async () => "",
  })));
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function call(method, { body, token, headers } = {}) {
  const { default: handler } = await import("../api/leads.js");
  const res = fakeRes();
  await handler({
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body,
  }, res);
  return res;
}

describe("POST /api/leads", () => {
  it("rejects an invalid email without writing a row or calling Resend", async () => {
    const res = await call("POST", { body: { email: "not-an-email", score: 12, total: 20 } });
    expect(res.code).toBe(400);
    expect(res.body.error).toMatch(/valid email/i);
    const rows = (await db.from("leads").select()).data;
    expect(rows).toEqual([]);
    expect((await db.from("lead_attempts").select()).data).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("drops a filled honeypot without writing a row or calling Resend", async () => {
    const res = await call("POST", {
      body: { email: "bot@example.com", company: "Acme", score: 12, total: 20 },
    });
    expect(res.code).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect((await db.from("leads").select()).data).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("allows five valid posts from one IP and blocks the sixth", async () => {
    for (let i = 1; i <= 5; i += 1) {
      const res = await call("POST", {
        body: { email: `ok-${i}@example.com`, score: 10, total: 20 },
        headers: { "x-forwarded-for": "203.0.113.8" },
      });
      expect(res.code).toBe(200);
    }
    const blocked = await call("POST", {
      body: { email: "ok-6@example.com", score: 10, total: 20 },
      headers: { "x-forwarded-for": "203.0.113.8" },
    });
    expect(blocked.code).toBe(429);
    expect((await db.from("leads").select()).data).toHaveLength(5);
  });

  it("rejects an oversized email before recording a durable attempt", async () => {
    const res = await call("POST", {
      body: { email: `${"a".repeat(250)}@example.com`, score: 10, total: 20 },
    });
    expect(res.code).toBe(400);
    expect((await db.from("leads").select()).data).toEqual([]);
    expect((await db.from("lead_attempts").select()).data).toEqual([]);
  });

  it("rate-limits a sixth request from the same IP using stored attempts", async () => {
    const { createHash } = await import("node:crypto");
    const ipHash = createHash("sha256").update("203.0.113.9").digest("hex");
    const now = new Date().toISOString();
    db = fakeSupabase(
      {
        leads: [],
        lead_attempts: Array.from({ length: 5 }, (_, i) => ({
          id: `a-${i}`,
          ip_hash: ipHash,
          email: `prior-${i}@example.com`,
          created_at: now,
        })),
      },
      { unique: { leads: [["email"]] } },
    );
    const blocked = await call("POST", {
      body: { email: "fresh@example.com", score: 10, total: 20 },
      headers: { "x-forwarded-for": "203.0.113.9" },
    });
    expect(blocked.code).toBe(429);
    expect((await db.from("leads").select()).data).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rate-limits by the Vercel client IP even when X-Forwarded-For is spoofed", async () => {
    const { createHash } = await import("node:crypto");
    const ipHash = createHash("sha256").update("198.51.100.44").digest("hex");
    const now = new Date().toISOString();
    db = fakeSupabase(
      {
        leads: [],
        lead_attempts: Array.from({ length: 5 }, (_, i) => ({
          id: `v-${i}`,
          ip_hash: ipHash,
          email: `prior-${i}@example.com`,
          created_at: now,
        })),
      },
      { unique: { leads: [["email"]] } },
    );
    const blocked = await call("POST", {
      body: { email: "spoof@example.com", score: 10, total: 20 },
      headers: {
        "x-vercel-forwarded-for": "198.51.100.44",
        "x-forwarded-for": "203.0.113.99",
      },
    });
    expect(blocked.code).toBe(429);
    expect((await db.from("leads").select()).data).toEqual([]);
  });

  it("stops a burst of unique emails with a site-wide attempt cap", async () => {
    const now = new Date().toISOString();
    db = fakeSupabase(
      {
        leads: [],
        lead_attempts: Array.from({ length: 40 }, (_, i) => ({
          id: `g-${i}`,
          ip_hash: `hash-${i}`,
          email: `burst-${i}@example.com`,
          created_at: now,
        })),
      },
      { unique: { leads: [["email"]] } },
    );
    const blocked = await call("POST", {
      body: { email: "another-burst@example.com", score: 10, total: 20 },
      headers: { "x-vercel-forwarded-for": "203.0.113.50" },
    });
    expect(blocked.code).toBe(429);
    expect((await db.from("leads").select()).data).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("saves a valid lead, syncs Resend, and never returns secrets", async () => {
    const res = await call("POST", {
      body: {
        email: " Student@Example.COM ",
        source: "free_nclex_practice_test",
        score: 14,
        total: 20,
        missedCategories: ["Pharmacology", "NGN bow-tie"],
      },
    });
    expect(res.code).toBe(200);
    expect(res.body).toEqual({ ok: true });
    const dumped = JSON.stringify(res.body);
    expect(dumped).not.toMatch(/service-role-for-tests|re_test_key|SUPABASE_SERVICE_ROLE_KEY|RESEND_API_KEY/);

    const rows = (await db.from("leads").select()).data;
    expect(rows).toHaveLength(1);
    expect(rows[0].email).toBe("student@example.com");
    expect(rows[0].score).toBe(14);
    expect(rows[0].total).toBe(20);
    expect(rows[0].missed_categories).toEqual(["Pharmacology", "NGN bow-tie"]);

    const urls = fetch.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes("api.resend.com"))).toBe(true);
  });

  it("rejects an out-of-range score without writing a row", async () => {
    const res = await call("POST", { body: { email: "ok@example.com", score: 99, total: 20 } });
    expect(res.code).toBe(400);
    expect((await db.from("leads").select()).data).toEqual([]);
    expect((await db.from("lead_attempts").select()).data).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not send another Day 1 email for a lead updated in the last day", async () => {
    db = fakeSupabase(
      {
        leads: [{
          email: "student@example.com",
          source: "free_nclex_practice_test",
          score: 10,
          total: 20,
          missed_categories: [],
          updated_at: new Date().toISOString(),
        }],
        lead_attempts: [],
      },
      { unique: { leads: [["email"]] } },
    );
    const res = await call("POST", {
      body: { email: "student@example.com", score: 14, total: 20, missedCategories: ["Pharmacology"] },
    });
    expect(res.code).toBe(200);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fails closed when required env vars are missing and does not leak their names' values", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.RESEND_API_KEY;
    const res = await call("POST", { body: { email: "ok@example.com" } });
    expect(res.code).toBe(500);
    expect(res.body.error).toMatch(/configuration/i);
    expect(JSON.stringify(res.body)).not.toMatch(/service-role|re_test|your_/);
    expect((await db.from("leads").select()).data).toEqual([]);
  });
});

describe("GET /api/leads", () => {
  beforeEach(async () => {
    db = fakeSupabase(
      {
        leads: [{
          id: "lead-1",
          email: "student@example.com",
          source: "free_nclex_practice_test",
          score: 14,
          total: 20,
          missed_categories: ["Pharmacology"],
          created_at: "2026-12-27T12:00:00.000Z",
        }],
        reviewers: [{ user_id: "u-admin" }],
      },
      {
        users: {
          "t-admin": { id: "u-admin", email: "Owner@PulseRN.app", email_confirmed_at: "2026-01-01T00:00:00.000Z" },
          "t-student": { id: "u-student", email: "student@example.com", email_confirmed_at: "2026-01-01T00:00:00.000Z" },
          "t-listed": { id: "u-listed", email: "other-admin@pulsern.app", email_confirmed_at: "2026-01-01T00:00:00.000Z" },
        },
      },
    );
  });

  it("blocks unauthenticated callers", async () => {
    const res = await call("GET");
    expect(res.code).toBe(401);
    expect(res.body.leads).toBeUndefined();
  });

  it("blocks a signed-in non-admin", async () => {
    const res = await call("GET", { token: "t-student" });
    expect(res.code).toBe(404);
    expect(res.body.leads).toBeUndefined();
  });

  it("returns recent leads to a reviewers-table admin", async () => {
    const res = await call("GET", { token: "t-admin" });
    expect(res.code).toBe(200);
    expect(res.body.leads).toHaveLength(1);
    expect(res.body.leads[0].email).toBe("student@example.com");
    expect(JSON.stringify(res.body)).not.toMatch(/service-role-for-tests|re_test_key/);
  });

  it("blocks an ADMIN_EMAILS account that is not in the reviewers table", async () => {
    const res = await call("GET", { token: "t-listed" });
    expect(res.code).toBe(404);
    expect(res.body.leads).toBeUndefined();
  });

  it("blocks every signed-in account when the reviewers table is empty", async () => {
    db = fakeSupabase(
      { leads: [], reviewers: [] },
      {
        users: {
          "t-admin": { id: "u-admin", email: "Owner@PulseRN.app", email_confirmed_at: "2026-01-01T00:00:00.000Z" },
        },
      },
    );
    const res = await call("GET", { token: "t-admin" });
    expect(res.code).toBe(404);
    expect(res.body.leads).toBeUndefined();
  });
});
