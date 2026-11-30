/** THE VAULT WORKER (`fullburn-vault`, H7, 2026-10-24). It has no public
 * surface: `fetch` answers 404 to everything, and the deploy turns its
 * workers.dev address off. It holds the KEK as a secret binding (`VAULT_KEK`,
 * 32 random bytes, base64, minted at first deploy and never printed; during a
 * KEK rotation the retired key sits in `VAULT_KEK_PREVIOUS` until the cron has
 * re-sealed everything under the new one), one Durable Object per client
 * (`VAULT_STORE`, class `VaultStoreDO`), and a daily cron that, for every
 * real client, re-seals records under the current KEK (`rekey`) and runs
 * `rotateDue`.
 *
 * `[LIMITATION]` the rotation POLICIES are empty: no provider account exists
 * yet to issue a replacement credential (H10+), so `rotateDue` has nothing it
 * may rotate. The cron runs the mechanism; it rotates no credential today. */
import { CAPS_TABLE, FIXTURE_CLIENT_PREFIX } from "@fullburn/config/caps";
import { VaultError } from "./vault.ts";
import { EncryptedVaultBackend, importKek, type RotationPolicy, type SecretIssuer } from "./vault-crypto.ts";
import { durableCipherStore, type DurableNamespace } from "./vault-do.ts";

export { VaultStoreDO } from "./vault-do.ts";

export interface VaultEnv {
  readonly VAULT_KEK?: string;
  readonly VAULT_KEK_PREVIOUS?: string;
  readonly VAULT_STORE?: DurableNamespace;
}

/** Secret name → how old it may get. Empty until providers exist (H10+). */
export const ROTATION_POLICIES: Readonly<Record<string, RotationPolicy>> = Object.freeze({});

/** No provider can mint a replacement yet; a policy added before an issuer is
 * a failed rotation that leaves the old secret in service, by design. */
const noIssuer: SecretIssuer = async (_clientId, name) => {
  throw new VaultError(`no issuer is configured for "${name}"`);
};

/** The clients the cron serves: every real client in the caps table, never a
 * test fixture. */
export const vaultClients = (): string[] => Object.keys(CAPS_TABLE).filter((c) => !c.startsWith(FIXTURE_CLIENT_PREFIX));

/** A KEK's id is its own fingerprint, so a new key never shares an id with
 * the one it replaces — a fixed id would let a record sealed under the old key
 * be opened with the new one and fail, or be skipped by `rekey`. */
async function kekFrom(raw: string, what: string) {
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  } catch {
    throw new VaultError(`${what} is not base64`);
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const id = `kek-${[...digest.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  return importKek(id, bytes);
}

export async function kekFromEnv(env: VaultEnv) {
  const raw = env.VAULT_KEK;
  if (typeof raw !== "string" || raw.length === 0) throw new VaultError("the vault has no VAULT_KEK secret — refusing (fail closed)");
  const current = await kekFrom(raw, "VAULT_KEK");
  const previous = typeof env.VAULT_KEK_PREVIOUS === "string" && env.VAULT_KEK_PREVIOUS.length > 0 ? [await kekFrom(env.VAULT_KEK_PREVIOUS, "VAULT_KEK_PREVIOUS")] : [];
  if (previous.some((k) => k.id === current.id)) throw new VaultError("VAULT_KEK_PREVIOUS is the same key as VAULT_KEK");
  return { current, previous };
}

export interface CronReport {
  readonly client: string;
  readonly resealed: number;
  readonly rotated: number;
  readonly failed: readonly string[];
}

export async function runVaultCron(env: VaultEnv, clients: readonly string[] = vaultClients()): Promise<CronReport[]> {
  if (!env.VAULT_STORE) throw new VaultError("the vault has no VAULT_STORE binding — refusing (fail closed)");
  const { current, previous } = await kekFromEnv(env);
  const out: CronReport[] = [];
  for (const client of clients) {
    const backend = new EncryptedVaultBackend(durableCipherStore(env.VAULT_STORE, client), current, { previous });
    const resealed = await backend.rekey(client);
    const r = await backend.rotateDue(client, ROTATION_POLICIES, noIssuer);
    out.push(Object.freeze({ client, resealed, rotated: r.rotated.length, failed: r.failed }));
  }
  return out;
}

export default {
  async fetch(): Promise<Response> {
    return new Response("not found", { status: 404 });
  },
  async scheduled(_event: unknown, env: VaultEnv, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    // Names and counts only — never a value (§15).
    ctx.waitUntil(runVaultCron(env).then((r) => console.log(`vault cron: ${JSON.stringify(r)}`)));
  },
};
