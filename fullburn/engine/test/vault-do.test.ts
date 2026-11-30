import { describe, expect, it } from "vitest";
import { VaultError } from "../src/vault.ts";
import { EncryptedVaultBackend, importKek } from "../src/vault-crypto.ts";
import { VaultStoreDO, clientObjectName, durableCipherStore, type DurableNamespace, type DurableStorage } from "../src/vault-do.ts";
import { kekFromEnv, runVaultCron, vaultClients } from "../src/vault-worker.ts";
import worker from "../src/vault-worker.ts";

/** THE DEPLOYED VAULT'S STORE (H7, 2026-10-24): one Durable Object per client,
 * compare-and-swap writes, and a store that serves one client only. The
 * object's runtime atomicity is exercised under workerd by
 * integration/workerd-vault.test.ts; these drive the logic. */

class MemStorage implements DurableStorage {
  readonly data = new Map<string, unknown>();
  async get(key: string) {
    return this.data.get(key);
  }
  async put(key: string, value: string) {
    this.data.set(key, value);
  }
  async list({ prefix }: { prefix: string }) {
    return new Map([...this.data].filter(([k]) => k.startsWith(prefix)));
  }
}

/** A namespace that routes each name to its own object, and records names. */
function memNamespace() {
  const objects = new Map<string, { obj: VaultStoreDO; storage: MemStorage }>();
  const opened: string[] = [];
  const ns: DurableNamespace = {
    idFromName: (name) => name,
    get: (id) => {
      const name = String(id);
      opened.push(name);
      if (!objects.has(name)) {
        const storage = new MemStorage();
        objects.set(name, { obj: new VaultStoreDO({ storage }), storage });
      }
      const { obj } = objects.get(name)!;
      return { fetch: (url, init) => obj.fetch(new Request(url, init)) };
    },
  };
  return { ns, objects, opened };
}

const post = (obj: VaultStoreDO, body: unknown) => obj.fetch(new Request("https://x/op", { method: "POST", body: JSON.stringify(body) }));
const KEK_B64 = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));

describe("VaultStoreDO — one client's sealed records", () => {
  it("compare-and-swap writes only over the exact expected bytes", async () => {
    const obj = new VaultStoreDO({ storage: new MemStorage() });
    expect(await (await post(obj, { op: "cas", key: "k", expected: null, next: "a" })).json()).toEqual({ swapped: true });
    expect(await (await post(obj, { op: "cas", key: "k", expected: null, next: "b" })).json(), "wrote over a value it did not name").toEqual({ swapped: false });
    expect(await (await post(obj, { op: "cas", key: "k", expected: "x", next: "b" })).json()).toEqual({ swapped: false });
    expect(await (await post(obj, { op: "cas", key: "k", expected: "a", next: "b" })).json()).toEqual({ swapped: true });
    expect(await (await post(obj, { op: "get", key: "k" })).json()).toEqual({ value: "b" });
    expect(await (await post(obj, { op: "get", key: "none" })).json()).toEqual({ value: null });
  });

  it("refuses anything that is not one of its three operations", async () => {
    const obj = new VaultStoreDO({ storage: new MemStorage() });
    expect((await obj.fetch(new Request("https://x/op"))).status).toBe(405);
    for (const bad of [{}, { op: "delete", key: "k" }, { op: "cas", key: "k", next: "v" }, { op: "get", key: "" }, { op: "cas", key: "k", expected: null, next: "x".repeat(70_000) }, "nope"]) {
      expect((await post(obj, bad)).status, JSON.stringify(bad).slice(0, 40)).toBe(400);
    }
  });
});

describe("durableCipherStore — a store serves one client, in that client's own object", () => {
  it("opens the client's own object and refuses every other client's key", async () => {
    const { ns, opened } = memNamespace();
    const store = durableCipherStore(ns, "acme");
    expect(opened).toEqual([clientObjectName("acme")]);
    await expect(store.get("vault:5:other:3:key")).rejects.toThrow(VaultError);
    await expect(store.compareAndSwap("vault:5:other:3:key", null, "x")).rejects.toThrow(/serves one client only/);
    await expect(store.list("vault:")).rejects.toThrow(/serves one client only/);
    await expect(store.get("vault-manifest:5:other")).rejects.toThrow(/serves one client only/);
    expect(() => durableCipherStore(ns, "")).toThrow(VaultError);
  });

  it("an encrypted vault round-trips through it, and two clients' records live in two objects", async () => {
    const { ns, objects } = memNamespace();
    const kek = await importKek("kek-1", Uint8Array.from(atob(KEK_B64), (c) => c.charCodeAt(0)));
    const a = new EncryptedVaultBackend(durableCipherStore(ns, "acme"), kek);
    const b = new EncryptedVaultBackend(durableCipherStore(ns, "bolt"), kek);
    await a.put("acme", "meta-token", "secret-a");
    await b.put("bolt", "meta-token", "secret-b");
    await a.unlock("acme");
    expect(a.read("acme", "meta-token")?.value).toBe("secret-a");
    const acmeRaw = [...objects.get(clientObjectName("acme"))!.storage.data.values()].join(" ");
    expect(acmeRaw, "plaintext reached storage").not.toContain("secret-a");
    expect(acmeRaw, "another client's record is in this object").not.toContain("bolt");
    expect([...objects.keys()].sort()).toEqual([clientObjectName("acme"), clientObjectName("bolt")].sort());
  });
});

describe("the vault Worker", () => {
  it("has no public surface", async () => {
    expect((await worker.fetch()).status).toBe(404);
  });

  it("serves only real clients, never test fixtures", () => {
    expect(vaultClients().length).toBeGreaterThan(0);
    expect(vaultClients().every((c) => !c.startsWith("fixture-"))).toBe(true);
  });

  it("refuses to run without its KEK or its store, and refuses a KEK that is not 32 bytes", async () => {
    const { ns } = memNamespace();
    await expect(runVaultCron({ VAULT_STORE: ns }, ["acme"])).rejects.toThrow(/no VAULT_KEK/);
    await expect(runVaultCron({ VAULT_KEK: KEK_B64 }, ["acme"])).rejects.toThrow(/no VAULT_STORE/);
    await expect(kekFromEnv({ VAULT_KEK: btoa("short") })).rejects.toThrow(/32 bytes/);
    await expect(kekFromEnv({ VAULT_KEK: "%%%" })).rejects.toThrow(/base64/);
  });

  it("a KEK rotation: the cron re-seals under the new key while the old one is VAULT_KEK_PREVIOUS, then the old key can go", async () => {
    const { ns } = memNamespace();
    const OLD_B64 = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
    const { current: old } = await kekFromEnv({ VAULT_KEK: OLD_B64 });
    await new EncryptedVaultBackend(durableCipherStore(ns, "acme"), old).put("acme", "meta-token", "v1");
    // Without the old key the cron cannot open the record: it refuses rather than lose it.
    await expect(runVaultCron({ VAULT_KEK: KEK_B64, VAULT_STORE: ns }, ["acme"])).rejects.toThrow(/unknown key/);
    const report = await runVaultCron({ VAULT_KEK: KEK_B64, VAULT_KEK_PREVIOUS: OLD_B64, VAULT_STORE: ns }, ["acme"]);
    expect(report).toEqual([{ client: "acme", resealed: 1, rotated: 0, failed: [] }]);
    // Re-sealed under the new key: readable with it alone.
    const { current } = await kekFromEnv({ VAULT_KEK: KEK_B64 });
    expect(current.id).not.toBe(old.id);
    const v = new EncryptedVaultBackend(durableCipherStore(ns, "acme"), current);
    await v.unlock("acme");
    expect(v.read("acme", "meta-token")?.value).toBe("v1");
    expect(await runVaultCron({ VAULT_KEK: KEK_B64, VAULT_STORE: ns }, ["acme"])).toEqual([{ client: "acme", resealed: 0, rotated: 0, failed: [] }]);
    await expect(kekFromEnv({ VAULT_KEK: KEK_B64, VAULT_KEK_PREVIOUS: KEK_B64 })).rejects.toThrow(/same key/);
  });
});
