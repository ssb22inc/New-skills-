/** THE DEPLOYED VAULT'S STORE (H7, DONE.md D-vault-live, 2026-10-24).
 *
 * `VaultStoreDO` is a Durable Object holding ONE client's sealed records — one
 * object per client, named `client:<id>` (Law 3: own Durable Object per
 * client). It implements the three operations `CipherStore` needs over the
 * object's own storage, and `compareAndSwap` is atomic because a Durable
 * Object delivers no other event while a storage operation is in flight:
 * the read and the write below have no other await between them (X5-08 —
 * Workers KV has no compare-and-swap, which is why this is not KV).
 *
 * `durableCipherStore(namespace, clientId)` is the `CipherStore` the
 * `EncryptedVaultBackend` is built on. It refuses any key or prefix that is
 * not that client's own, so a backend wired to client A's object cannot read
 * or write client B's slots — and B's records are in a different object
 * anyway. WHICH CAPABILITY THIS REMOVES: storing two tenants' ciphertext in
 * one object, and naming another tenant's slot through this store. NOT
 * removed, stated: code holding the namespace binding can open any client's
 * object by name; the binding exists only in the vault Worker.
 *
 * The objects see only ciphertext: sealing and opening happen in the Worker
 * with the KEK, which never reaches storage. */
import { VaultError } from "./vault.ts";
import { manifestKey, type CipherStore } from "./vault-crypto.ts";

/** The part of a Durable Object's storage this uses. */
export interface DurableStorage {
  get(key: string): Promise<unknown>;
  put(key: string, value: string): Promise<void>;
  list(options: { prefix: string }): Promise<Map<string, unknown>>;
}

/** The part of a Durable Object namespace binding this uses. */
export interface DurableNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(url: string, init: { method: string; headers: Record<string, string>; body: string }): Promise<Response> };
}

const MAX_KEY = 512;
const MAX_VALUE = 64 * 1024;

type Op = { op: "get"; key: string } | { op: "cas"; key: string; expected: string | null; next: string } | { op: "list"; prefix: string };

function parseOp(raw: unknown): Op | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const key = (k: unknown) => typeof k === "string" && k.length > 0 && k.length <= MAX_KEY;
  if (o["op"] === "get" && key(o["key"])) return { op: "get", key: o["key"] as string };
  if (o["op"] === "list" && key(o["prefix"])) return { op: "list", prefix: o["prefix"] as string };
  if (
    o["op"] === "cas" && key(o["key"]) &&
    (o["expected"] === null || typeof o["expected"] === "string") &&
    typeof o["next"] === "string" && o["next"].length <= MAX_VALUE
  ) {
    return { op: "cas", key: o["key"] as string, expected: o["expected"] as string | null, next: o["next"] };
  }
  return null;
}

export class VaultStoreDO {
  readonly #storage: DurableStorage;

  constructor(state: { storage: DurableStorage }) {
    this.#storage = state.storage;
  }

  async fetch(request: Request): Promise<Response> {
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (request.method !== "POST") return reply({ error: "POST only" }, 405);
    let op: Op | null = null;
    try {
      op = parseOp(await request.json());
    } catch {
      op = null;
    }
    if (!op) return reply({ error: "not a vault store operation" }, 400);
    if (op.op === "get") {
      const v = await this.#storage.get(op.key);
      return reply({ value: typeof v === "string" ? v : null });
    }
    if (op.op === "list") {
      return reply({ keys: [...(await this.#storage.list({ prefix: op.prefix })).keys()] });
    }
    // Compare-and-swap: read, compare, write — no other await in between, so
    // the object's input gate keeps every other request out (X5-08).
    const current = await this.#storage.get(op.key);
    if ((typeof current === "string" ? current : null) !== op.expected) return reply({ swapped: false });
    await this.#storage.put(op.key, op.next);
    return reply({ swapped: true });
  }
}

/** The Durable Object a client's records live in. */
export const clientObjectName = (clientId: string) => `client:${clientId.length}:${clientId}`;

export function durableCipherStore(namespace: DurableNamespace, clientId: string): CipherStore {
  if (typeof clientId !== "string" || clientId.length === 0) throw new VaultError("a vault store requires a clientId");
  const own = `vault:${clientId.length}:${clientId}:`;
  const manifest = manifestKey(clientId);
  const mine = (key: string) => typeof key === "string" && (key.startsWith(own) || key === manifest);
  const stub = namespace.get(namespace.idFromName(clientObjectName(clientId)));
  const call = async (body: Op): Promise<Record<string, unknown>> => {
    const res = await stub.fetch("https://vault-store/op", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new VaultError(`the vault store refused the operation (HTTP ${res.status})`);
    return (await res.json()) as Record<string, unknown>;
  };
  const refuse = (what: string) => {
    throw new VaultError(`${what} is not ${clientId}'s — a vault store serves one client only`);
  };
  return {
    async get(key) {
      if (!mine(key)) refuse(`key "${key}"`);
      const r = await call({ op: "get", key });
      return typeof r["value"] === "string" ? r["value"] : null;
    },
    async compareAndSwap(key, expected, next) {
      if (!mine(key)) refuse(`key "${key}"`);
      return (await call({ op: "cas", key, expected, next }))["swapped"] === true;
    },
    async list(prefix) {
      if (!prefix.startsWith(own)) refuse(`prefix "${prefix}"`);
      const r = await call({ op: "list", prefix });
      return Array.isArray(r["keys"]) ? (r["keys"] as unknown[]).filter((k): k is string => typeof k === "string") : [];
    },
  };
}
