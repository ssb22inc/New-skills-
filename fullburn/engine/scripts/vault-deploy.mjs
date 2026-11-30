#!/usr/bin/env node
/** Deploys the vault (H7) as the `fullburn-vault` Worker: its Durable Object
 * store, its KEK secret (minted here on first deploy, never printed), its
 * daily cron, and its workers.dev address OFF. Wiring only — the decisions are
 * vault-deploy-lib.mjs's and the final check is live-lib's
 * `vaultDeployedVerdict`. Writes nothing to disk.
 *
 *   node engine/scripts/vault-deploy.mjs --dry-run   bundle and check only
 *   node engine/scripts/vault-deploy.mjs             deploy (fullburn-vault.yml)
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { vaultDeployedVerdict } from "./live-lib.mjs";
import { VAULT_CRON, VAULT_SCRIPT, cfSucceeded, kekNeeded, migrationFor, vaultBundleRefusal, vaultMetadata } from "./vault-deploy-lib.mjs";

const WS = fileURLToPath(new URL("../../", import.meta.url));

const fail = (msg) => {
  console.error(`vault: ${msg}`);
  process.exit(1);
};

async function bundle() {
  const out = await build({
    entryPoints: [`${WS}engine/src/vault-worker.ts`],
    absWorkingDir: WS,
    bundle: true,
    format: "esm",
    platform: "neutral",
    conditions: ["workerd", "worker", "import"],
    mainFields: ["module", "main"],
    write: false,
    metafile: true,
  });
  const text = out.outputFiles[0].text;
  const refusal = vaultBundleRefusal(Object.keys(out.metafile.inputs), text);
  if (refusal) throw new Error(refusal);
  return text;
}

async function cf(path, init = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, ...(init.headers ?? {}) },
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

const errs = (r) => JSON.stringify(r.body?.errors ?? []);

async function main(argv) {
  const text = await bundle();
  const toml = await readFile(`${WS}engine/wrangler.toml`, "utf8");
  const compatibilityDate = /^compatibility_date\s*=\s*"([^"]+)"/m.exec(toml)?.[1];
  const compatibilityFlags = [...(/^compatibility_flags\s*=\s*\[([^\]]*)\]/m.exec(toml)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  if (!compatibilityDate) fail("engine/wrangler.toml declares no compatibility_date");
  if (argv.includes("--dry-run")) {
    console.log(`vault: bundle ok (${text.length} bytes), date ${compatibilityDate}, flags ${compatibilityFlags.join(",") || "none"}`);
    return;
  }
  for (const v of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]) if (!process.env[v]) fail(`${v} is not set`);

  const list = await cf(`/workers/scripts`);
  if (!cfSucceeded(list.status, list.body)) fail(`could not list the account's Workers: HTTP ${list.status} ${errs(list)}`);
  const existing = (list.body?.result ?? []).find((s) => s?.id === VAULT_SCRIPT) ?? null;
  const m = migrationFor(existing);
  if (m.refusal) fail(m.refusal);

  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(vaultMetadata({ compatibilityDate, compatibilityFlags, migrations: m.migrations }))], { type: "application/json" }));
  form.append("worker.js", new Blob([text], { type: "application/javascript+module" }), "worker.js");
  const up = await cf(`/workers/scripts/${VAULT_SCRIPT}`, { method: "PUT", body: form });
  if (!cfSucceeded(up.status, up.body)) fail(`upload refused: HTTP ${up.status} ${errs(up)}`);

  const settings = await cf(`/workers/scripts/${VAULT_SCRIPT}/settings`);
  if (!cfSucceeded(settings.status, settings.body)) fail(`could not read the vault's settings: HTTP ${settings.status} ${errs(settings)}`);
  if (kekNeeded(settings.body?.result?.bindings)) {
    // 32 random bytes from the runtime's CSPRNG, sent once, printed never.
    const kek = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");
    const put = await cf(`/workers/scripts/${VAULT_SCRIPT}/secrets`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "VAULT_KEK", text: kek, type: "secret_text" }) });
    if (!cfSucceeded(put.status, put.body)) fail(`could not store the KEK secret: HTTP ${put.status} ${errs(put)}`);
    console.log("vault: minted a new KEK (first deploy)");
  }

  const sch = await cf(`/workers/scripts/${VAULT_SCRIPT}/schedules`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify([{ cron: VAULT_CRON }]) });
  if (!cfSucceeded(sch.status, sch.body)) fail(`could not set the cron: HTTP ${sch.status} ${errs(sch)}`);
  const sub = await cf(`/workers/scripts/${VAULT_SCRIPT}/subdomain`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false, previews_enabled: false }) });
  if (!cfSucceeded(sub.status, sub.body)) fail(`could not turn the workers.dev address off: HTTP ${sub.status} ${errs(sub)}`);

  // Read everything back and judge it the way the live check will.
  const [s2, sch2, sub2] = await Promise.all([cf(`/workers/scripts/${VAULT_SCRIPT}/settings`), cf(`/workers/scripts/${VAULT_SCRIPT}/schedules`), cf(`/workers/scripts/${VAULT_SCRIPT}/subdomain`)]);
  const verdict = vaultDeployedVerdict({ bindings: s2.body?.result?.bindings, schedules: sch2.body?.result?.schedules, workersDev: sub2.body?.result?.enabled });
  if (!verdict.ok) fail(`deployed, but the read-back fails: ${verdict.observed}`);
  console.log(`vault: deployed ${VAULT_SCRIPT} — ${verdict.observed}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((e) => fail(e instanceof Error ? e.message : String(e)));
}
