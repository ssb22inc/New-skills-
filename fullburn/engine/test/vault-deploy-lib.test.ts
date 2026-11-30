import { describe, expect, it } from "vitest";
// @ts-expect-error — plain .mjs module, typed loosely on purpose
import { VAULT_CRON, VAULT_SCRIPT, cfSucceeded, kekNeeded, migrationFor, vaultBundleRefusal, vaultMetadata } from "../scripts/vault-deploy-lib.mjs";
// @ts-expect-error — plain .mjs module, typed loosely on purpose
import { vaultDeployedVerdict } from "../scripts/live-lib.mjs";

/** THE VAULT PUBLISHER (H7, 2026-10-24): every refusal driven with input that
 * must be refused. */
describe("vault publisher decisions", () => {
  const ok = ["engine/src/vault-worker.ts", "engine/src/vault-do.ts", "engine/src/vault-crypto.ts", "engine/src/vault.ts", "config/src/caps.ts", "config/src/freeze.ts"];

  it("the bundle may hold only the vault and the caps table", () => {
    expect(vaultBundleRefusal(ok, "fine")).toBeNull();
    expect(vaultBundleRefusal([...ok, "engine/src/gateway.ts"], "fine")).toMatch(/outside the vault/);
    expect(vaultBundleRefusal(ok.filter((i) => !i.endsWith("vault-do.ts")), "fine")).toMatch(/Durable Object store/);
    expect(vaultBundleRefusal(ok, "x openrouter y")).toMatch(/must not be able to reach/);
  });

  it("creates the Durable Object class once, and refuses an unknown migration history", () => {
    expect(migrationFor(null)).toEqual({ migrations: { new_tag: "v1", new_sqlite_classes: ["VaultStoreDO"] } });
    expect(migrationFor({ id: VAULT_SCRIPT })).toEqual({ migrations: { new_tag: "v1", new_sqlite_classes: ["VaultStoreDO"] } });
    expect(migrationFor({ id: VAULT_SCRIPT, migration_tag: "v1" })).toEqual({ migrations: null });
    expect(migrationFor({ id: VAULT_SCRIPT, migration_tag: "v7" }).refusal).toMatch(/refusing to guess/);
  });

  it("keeps secrets across redeploys and mints a KEK only when none exists", () => {
    const m = vaultMetadata({ compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"], migrations: null });
    expect(m.keep_bindings).toEqual(["secret_text"]);
    expect(m.bindings).toEqual([{ type: "durable_object_namespace", name: "VAULT_STORE", class_name: "VaultStoreDO" }]);
    expect(m.migrations).toBeUndefined();
    expect(vaultMetadata({ compatibilityDate: "d", compatibilityFlags: [], migrations: { new_tag: "v1" } }).migrations).toEqual({ new_tag: "v1" });
    expect(kekNeeded([])).toBe(true);
    expect(kekNeeded([{ name: "VAULT_KEK", type: "secret_text" }])).toBe(false);
    expect(VAULT_CRON).toMatch(/^\S+ \S+ \S+ \S+ \S+$/);
  });
});

describe("a Cloudflare API call's success (2026-11-30: a 201 stopped the first deploy)", () => {
  it("any 2xx without success:false is success; anything else is not", () => {
    expect(cfSucceeded(200, { success: true })).toBe(true);
    expect(cfSucceeded(201, { success: true })).toBe(true);
    expect(cfSucceeded(201, {})).toBe(true);
    expect(cfSucceeded(200, { success: false })).toBe(false);
    for (const s of [199, 300, 404, 500, 0, NaN]) expect(cfSucceeded(s, {}), String(s)).toBe(false);
  });
});

describe("the deployed vault's verdict (publisher read-back and live check)", () => {
  const good = { bindings: [{ name: "VAULT_KEK", type: "secret_text" }, { name: "VAULT_STORE", type: "durable_object_namespace", class_name: "VaultStoreDO" }], schedules: [{ cron: "17 3 * * *" }], workersDev: false };
  it("passes only with a secret KEK, the Durable Object, a cron and no public address", () => {
    expect(vaultDeployedVerdict(good).ok).toBe(true);
    const fails: [string, object][] = [
      ["plain-text KEK", { ...good, bindings: [{ name: "VAULT_KEK", type: "plain_text" }, good.bindings[1]] }],
      ["no KEK", { ...good, bindings: [good.bindings[1]] }],
      ["wrong class", { ...good, bindings: [good.bindings[0], { name: "VAULT_STORE", type: "durable_object_namespace", class_name: "Other" }] }],
      ["no cron", { ...good, schedules: [] }],
      ["public address", { ...good, workersDev: true }],
      ["unknown address state", { ...good, workersDev: undefined }],
      ["nothing", {}],
    ];
    for (const [why, v] of fails) expect(vaultDeployedVerdict(v).ok, why).toBe(false);
  });
});
