/** THE WAREHOUSE QUERY PATH (ClickHouse over HTTPS, ENGINE_BUILD §2.1;
 * human instruction 2026-12-04: "A warehouse that sleeps cannot be allowed to
 * produce a silent missed reconciliation.").
 *
 * ClickHouse Cloud idles a service that has gone unused, and wakes it on the
 * next connection. Until it is up, connections are refused, reset or time out,
 * or the endpoint answers 502/503/504. That is a COLD START, and it is retried
 * — with a doubling delay, inside a bounded wake window — never skipped.
 *
 * Everything else is FATAL and not retried: an unknown host (the address is
 * wrong), 401/403 (the credentials are), or any other answer (a query error).
 * Retrying those would only delay the failure.
 *
 * WHICH CAPABILITY THIS REMOVES: a warehouse read that ends in neither a
 * result nor an error. Every call returns the result or throws, and a cold
 * start that outlasts the window throws `WarehouseUnavailableError` carrying
 * every attempt — so the nightly reconciliation (Phase 2, which must read
 * through this function) records a loud failure, never a quiet gap. NOT
 * covered, stated: the reconciliation job itself does not exist yet; this is
 * the path it is required to use.
 *
 * No error message carries a credential or a response body: status codes and
 * network codes only. */

export interface WarehouseTarget {
  readonly url: string;
  readonly user: string;
  readonly password: string;
}

export interface WakePolicy {
  /** Total time a cold start may take before the read fails loudly. */
  readonly maxWaitMs: number;
  readonly firstDelayMs: number;
  readonly maxDelayMs: number;
}

/** ClickHouse Cloud documents wake-up in seconds to tens of seconds; three
 * minutes leaves room for a slow wake without hiding a dead service. */
export const DEFAULT_WAKE: WakePolicy = Object.freeze({ maxWaitMs: 180_000, firstDelayMs: 2_000, maxDelayMs: 20_000 });

export type Attempt = { readonly status: number | null; readonly code: string | null; readonly kind: "ok" | "cold-start" | "fatal" };

/** Network failures that mean "not up yet". `fetch failed` with no code at
 * all is counted here too: it is a network-level failure, and a bounded retry
 * of it costs only the window. */
const COLD_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

export function classifyAttempt(outcome: { status?: number | null; code?: string | null }): Attempt["kind"] {
  const status = typeof outcome.status === "number" ? outcome.status : null;
  if (status !== null) {
    if (status === 200) return "ok";
    if (status === 502 || status === 503 || status === 504) return "cold-start";
    return "fatal";
  }
  const code = outcome.code ?? null;
  if (code === null) return "cold-start";
  return COLD_CODES.has(code) ? "cold-start" : "fatal";
}

export class WarehouseError extends Error {
  readonly attempts: readonly Attempt[];
  constructor(message: string, attempts: readonly Attempt[]) {
    super(message);
    this.name = new.target.name;
    this.attempts = attempts;
  }
}

/** A cold start that outlasted the wake window. Loud by type, so a caller
 * cannot mistake it for an empty result. */
export class WarehouseUnavailableError extends WarehouseError {}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; text(): Promise<string> }>;

const describe = (a: Attempt) => (a.status !== null ? `HTTP ${a.status}` : a.code ?? "network failure");

export async function queryWarehouse(
  target: WarehouseTarget,
  sql: string,
  opts: { fetchImpl?: Fetch; sleep?: (ms: number) => Promise<void>; now?: () => number; policy?: WakePolicy } = {},
): Promise<{ text: string; attempts: readonly Attempt[]; waitedMs: number }> {
  if (!target.url) throw new WarehouseError("the warehouse has no URL configured", []);
  const fetchImpl: Fetch = opts.fetchImpl ?? ((u, i) => fetch(u, i));
  const sleep = opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? (() => Date.now());
  const policy = opts.policy ?? DEFAULT_WAKE;
  const auth = `Basic ${btoa(`${target.user}:${target.password}`)}`;
  const attempts: Attempt[] = [];
  const started = now();
  let delay = policy.firstDelayMs;
  for (;;) {
    let status: number | null = null;
    let code: string | null = null;
    let text = "";
    try {
      const res = await fetchImpl(target.url, { method: "POST", headers: { authorization: auth }, body: sql });
      status = res.status;
      if (status === 200) text = await res.text();
    } catch (e) {
      const c = (e as { cause?: { code?: unknown }; code?: unknown })?.cause?.code ?? (e as { code?: unknown })?.code;
      code = typeof c === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(c) ? c : null;
    }
    const kind = classifyAttempt({ status, code });
    const attempt: Attempt = Object.freeze({ status, code, kind });
    attempts.push(attempt);
    if (kind === "ok") return { text, attempts, waitedMs: now() - started };
    if (kind === "fatal") throw new WarehouseError(`the warehouse refused the query: ${describe(attempt)} — not a cold start, not retried`, attempts);
    const waited = now() - started;
    if (waited + delay > policy.maxWaitMs) {
      throw new WarehouseUnavailableError(`the warehouse did not wake within ${Math.round(policy.maxWaitMs / 1000)} s: ${attempts.length} attempts, last ${describe(attempt)}`, attempts);
    }
    await sleep(delay);
    delay = Math.min(delay * 2, policy.maxDelayMs);
  }
}
