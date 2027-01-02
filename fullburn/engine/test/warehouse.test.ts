import { describe, expect, it } from "vitest";
import { DEFAULT_WAKE, WarehouseError, WarehouseUnavailableError, classifyAttempt, queryWarehouse } from "../src/warehouse.ts";

/** A SLEEPING WAREHOUSE IS A RETRY, NEVER A SILENT MISS (human instruction
 * 2026-12-04). Driven on a fake clock: no test here waits. */

const target = { url: "https://wh.example:8443/", user: "u", password: "p-secret-value" };

function scripted(script: ({ status: number; body?: string } | { throw: unknown })[]) {
  let t = 0;
  const calls: string[] = [];
  const fetchImpl = async (url: string, init: { headers: Record<string, string>; body: string }) => {
    calls.push(`${url} ${init.body} ${init.headers["authorization"]}`);
    const next = script.shift();
    if (!next) throw new Error("script exhausted");
    if ("throw" in next) throw next.throw;
    return { status: next.status, text: async () => next.body ?? "" };
  };
  const sleeps: number[] = [];
  return { fetchImpl, sleep: async (ms: number) => void (sleeps.push(ms), (t += ms)), now: () => t, calls, sleeps };
}
const net = (code?: string) => Object.assign(new TypeError("fetch failed"), code ? { cause: { code } } : {});

describe("classifying a warehouse answer", () => {
  it("200 is ok; 502/503/504 and refused/reset/timed-out connections are a cold start", () => {
    expect(classifyAttempt({ status: 200 })).toBe("ok");
    for (const s of [502, 503, 504]) expect(classifyAttempt({ status: s }), String(s)).toBe("cold-start");
    for (const c of ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"]) expect(classifyAttempt({ code: c }), c).toBe("cold-start");
    expect(classifyAttempt({}), "a network failure with no code").toBe("cold-start");
  });

  it("a wrong address, bad credentials and query errors are fatal", () => {
    expect(classifyAttempt({ code: "ENOTFOUND" })).toBe("fatal");
    expect(classifyAttempt({ code: "CERT_HAS_EXPIRED" })).toBe("fatal");
    for (const s of [400, 401, 403, 404, 500]) expect(classifyAttempt({ status: s }), String(s)).toBe("fatal");
  });
});

describe("queryWarehouse", () => {
  it("wakes a sleeping warehouse: retries a cold start with a growing delay, then returns the result", async () => {
    const s = scripted([{ throw: net("ECONNREFUSED") }, { status: 503 }, { throw: net() }, { status: 200, body: "1\n" }]);
    const r = await queryWarehouse(target, "SELECT 1", s);
    expect(r.text).toBe("1\n");
    expect(r.attempts.map((a) => a.kind)).toEqual(["cold-start", "cold-start", "cold-start", "ok"]);
    expect(s.sleeps).toEqual([2000, 4000, 8000]);
    expect(r.waitedMs).toBe(14000);
    expect(s.calls[0]).toContain(`Basic ${btoa("u:p-secret-value")}`);
  });

  it("a cold start that outlasts the window fails LOUDLY, with every attempt", async () => {
    const s = scripted(Array.from({ length: 50 }, () => ({ status: 503 })));
    const err = await queryWarehouse(target, "SELECT 1", s).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(WarehouseUnavailableError);
    const e = err as WarehouseUnavailableError;
    expect(e.attempts.length).toBeGreaterThan(3);
    expect(e.attempts.every((a) => a.kind === "cold-start")).toBe(true);
    expect(s.sleeps.reduce((t, x) => t + x, 0)).toBeLessThanOrEqual(DEFAULT_WAKE.maxWaitMs);
    expect(Math.max(...s.sleeps)).toBeLessThanOrEqual(DEFAULT_WAKE.maxDelayMs);
    expect(e.message).toMatch(/did not wake within 180 s/);
  });

  it("does not retry a fatal answer", async () => {
    for (const first of [{ status: 401 }, { throw: net("ENOTFOUND") }, { status: 500 }]) {
      const s = scripted([first, { status: 200, body: "1" }]);
      const err = await queryWarehouse(target, "SELECT 1", s).then(() => null, (e: unknown) => e);
      expect(err, JSON.stringify(first)).toBeInstanceOf(WarehouseError);
      expect(err).not.toBeInstanceOf(WarehouseUnavailableError);
      expect(s.sleeps).toEqual([]);
      expect(s.calls).toHaveLength(1);
    }
  });

  it("never puts the password or a response body in an error", async () => {
    const s = scripted([{ status: 401, body: "denied for p-secret-value" }]);
    const err = (await queryWarehouse(target, "SELECT 1", s).then(() => null, (e: unknown) => e)) as Error;
    expect(err.message).not.toContain("p-secret-value");
    expect(err.message).toContain("HTTP 401");
  });

  it("refuses an unconfigured target without calling anything", async () => {
    const s = scripted([]);
    await expect(queryWarehouse({ ...target, url: "" }, "SELECT 1", s)).rejects.toThrow(/no URL/);
    expect(s.calls).toHaveLength(0);
  });
});
