import { get as httpGet } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

/** THE DEPLOYED VAULT, EXECUTED UNDER workerd (H7, 2026-10-24). The vault
 * Worker's real modules — `VaultStoreDO` as a real Durable Object class with
 * real (in-memory) Durable Object storage, `durableCipherStore`, the
 * `EncryptedVaultBackend` and the cron's `runVaultCron` — run in the Workers
 * runtime with wrangler.toml's date and flags. What the unit suite cannot
 * show is shown here: twenty CONCURRENT compare-and-swaps on one key through
 * the runtime's object gate, of which exactly one may win.
 *
 * `[LIMITATION]` this is workerd, not Cloudflare's network: the deployed
 * Worker's bindings and cron are measured by the live check's
 * `vault-deployed` row. */

const ENGINE = fileURLToPath(new URL("../../", import.meta.url));
const WORKERD = fileURLToPath(new URL("../../../node_modules/.bin/workerd", import.meta.url));

function declared(): { date: string; flags: string[] } {
  const toml = readFileSync(join(ENGINE, "wrangler.toml"), "utf8");
  const date = /^compatibility_date\s*=\s*"([^"]+)"/m.exec(toml)?.[1] ?? "";
  const flags = [...(/^compatibility_flags\s*=\s*\[([^\]]*)\]/m.exec(toml)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
  return { date, flags };
}

const KEK = Buffer.alloc(32, 7).toString("base64");

const ENTRY = `
export { VaultStoreDO } from "./src/vault-do.ts";
import { durableCipherStore } from "./src/vault-do.ts";
import { EncryptedVaultBackend } from "./src/vault-crypto.ts";
import { kekFromEnv, runVaultCron } from "./src/vault-worker.ts";
export default {
  async fetch(_req, env) {
    try {
      const store = durableCipherStore(env.VAULT_STORE, "racer");
      const key = "vault:5:racer:4:race";
      const wins = (await Promise.all(Array.from({ length: 20 }, (_, i) => store.compareAndSwap(key, null, "v" + i)))).filter(Boolean).length;
      const { current } = await kekFromEnv(env);
      const v = new EncryptedVaultBackend(durableCipherStore(env.VAULT_STORE, "acme"), current);
      await v.put("acme", "meta-token", "workerd-secret");
      await v.unlock("acme");
      const readBack = v.read("acme", "meta-token")?.value ?? null;
      let crossRefused = false;
      try { await durableCipherStore(env.VAULT_STORE, "bolt").get("vault:4:acme:10:meta-token"); } catch (e) { crossRefused = /serves one client only/.test(String(e && e.message)); }
      const cron = await runVaultCron(env, ["acme"]);
      return Response.json({ ok: true, wins, readBack, crossRefused, cron });
    } catch (e) {
      return Response.json({ ok: false, error: (e && e.constructor && e.constructor.name) + ": " + (e && e.message) });
    }
  },
};
`;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

function getJson(url: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    httpGet(url, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d: string) => (body += d));
      res.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(e as Error);
        }
      });
    }).on("error", reject);
  });
}

describe("the vault Worker under workerd (H7)", () => {
  it("a real Durable Object store: one CAS winner of twenty, a sealed round trip, cross-client refusal, and the cron", async () => {
    const res = await build({ stdin: { contents: ENTRY, resolveDir: ENGINE, loader: "ts", sourcefile: "workerd-vault-entry.ts" }, bundle: true, format: "esm", platform: "neutral", write: false, conditions: ["workerd", "worker", "import"], mainFields: ["module", "main"], logLevel: "silent" });
    const { date, flags } = declared();
    const dir = mkdtempSync(join(tmpdir(), "workerd-vault-"));
    const port = await freePort();
    try {
      writeFileSync(join(dir, "worker.js"), res.outputFiles[0]!.text);
      writeFileSync(
        join(dir, "config.capnp"),
        `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [ (name = "main", worker = .w) ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "main") ],
);
const w :Workerd.Worker = (
  modules = [ (name = "worker", esModule = embed "worker.js") ],
  compatibilityDate = "${date}",
  compatibilityFlags = [ ${flags.map((f) => JSON.stringify(f)).join(", ")} ],
  durableObjectNamespaces = [ (className = "VaultStoreDO", uniqueKey = "fullburn-vault-test") ],
  durableObjectStorage = (inMemory = void),
  bindings = [
    (name = "VAULT_STORE", durableObjectNamespace = "VaultStoreDO"),
    (name = "VAULT_KEK", text = "${KEK}"),
  ],
);
`,
      );
      const child = spawn(WORKERD, ["serve", join(dir, "config.capnp")], { stdio: ["ignore", "pipe", "pipe"] });
      let log = "";
      child.stdout.on("data", (d) => (log += d));
      child.stderr.on("data", (d) => (log += d));
      try {
        let out: unknown = null;
        for (let i = 0; i < 100 && out === null; i++) {
          try {
            out = await getJson(`http://127.0.0.1:${port}/`);
          } catch {
            await new Promise((r) => setTimeout(r, 100));
          }
        }
        expect(out, `workerd never answered:\n${log}`).not.toBeNull();
        expect(out, JSON.stringify(out)).toEqual({ ok: true, wins: 1, readBack: "workerd-secret", crossRefused: true, cron: [{ client: "acme", resealed: 0, rotated: 0, failed: [] }] });
      } finally {
        child.kill();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
