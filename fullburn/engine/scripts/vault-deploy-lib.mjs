/** THE VAULT PUBLISHER'S DECISIONS, pure (R14-06). The runner,
 * `vault-deploy.mjs` (fullburn-vault.yml: dispatch-only, main-only, the
 * `fullburn` environment), bundles `engine/src/vault-worker.ts`, uploads it as
 * the `fullburn-vault` Worker and reads the result back; every choice it makes
 * is one of these functions, driven by engine/test/vault-deploy-lib.test.ts. */
import { VAULT_SCRIPT } from "./live-lib.mjs";

export { VAULT_SCRIPT };
export const VAULT_CRON = "17 3 * * *";
export const VAULT_MIGRATION_TAG = "v1";

/** The vault bundle may hold only the vault and the caps table it reads its
 * client list from. A gateway, a sink or anything that can reach an AI model
 * or a trace service is refused, by module and, independently, by text. */
const ALLOWED_INPUTS = /(?:^|\/)(?:engine\/src\/(?:vault|vault-crypto|vault-do|vault-worker)\.ts|config\/src\/(?:caps|freeze)\.ts)$/;
export const VAULT_FORBIDDEN_TEXT = Object.freeze(["gateway.ai.cloudflare.com", "openrouter", "/chat/completions", "api/public/otel"]);
export function vaultBundleRefusal(inputs, text) {
  const list = inputs ?? [];
  const outside = list.filter((i) => !ALLOWED_INPUTS.test(i));
  if (outside.length > 0) return `the vault bundle includes modules outside the vault: ${outside.join(", ")}`;
  if (!list.some((i) => /engine\/src\/vault-do\.ts$/.test(i))) return "the vault bundle does not include its Durable Object store";
  const hit = VAULT_FORBIDDEN_TEXT.find((t) => String(text ?? "").includes(t));
  if (hit) return `the vault bundle mentions ${hit} — it must not be able to reach an AI or tracing service`;
  return null;
}

/** Which Durable Object migration the upload carries, from the account's
 * current view of the script: a new script (or one that never had the class)
 * creates it; one already at our tag needs none; any other tag is a history
 * this publisher did not write, and it refuses rather than guess. */
export function migrationFor(existing) {
  if (!existing) return { migrations: { new_tag: VAULT_MIGRATION_TAG, new_sqlite_classes: ["VaultStoreDO"] } };
  const tag = existing.migration_tag ?? null;
  if (tag === VAULT_MIGRATION_TAG) return { migrations: null };
  if (tag === null) return { migrations: { new_tag: VAULT_MIGRATION_TAG, new_sqlite_classes: ["VaultStoreDO"] } };
  return { refusal: `the ${VAULT_SCRIPT} Worker is at Durable Object migration "${tag}", not "${VAULT_MIGRATION_TAG}" — refusing to guess its history` };
}

/** The upload's metadata. Secrets already on the script are KEPT, so a
 * redeploy never loses the KEK — losing it would make every sealed record
 * unreadable. */
export function vaultMetadata({ compatibilityDate, compatibilityFlags, migrations }) {
  const meta = {
    main_module: "worker.js",
    compatibility_date: compatibilityDate,
    compatibility_flags: compatibilityFlags,
    bindings: [{ type: "durable_object_namespace", name: "VAULT_STORE", class_name: "VaultStoreDO" }],
    keep_bindings: ["secret_text"],
  };
  return migrations ? { ...meta, migrations } : meta;
}

/** Did a Cloudflare API call succeed? Any 2xx with no `success: false`:
 * creating a secret answers 201 Created, and treating only 200 as success
 * stopped the first real deploy (2026-11-30) after the KEK was stored and
 * before the cron and the workers.dev switch-off ran. */
export function cfSucceeded(status, body) {
  return Number.isInteger(status) && status >= 200 && status < 300 && body?.success !== false;
}

/** Mint a KEK only when the script has none. Never when one exists: a second
 * KEK would replace the first and orphan every record sealed under it. */
export function kekNeeded(bindings) {
  return !(bindings ?? []).some((b) => b?.name === "VAULT_KEK");
}
