/* Writes the public Supabase client config for /admin/.
   The publishable anon key is safe in the browser, but committing it in a new
   file trips the repository secret scan. Build and local preview generate this
   file from the same public Vite env vars the rest of the client already uses. */
import { mkdirSync, writeFileSync } from "node:fs";

export function writeAdminConfig({
  url = process.env.VITE_SUPABASE_URL || "",
  anonKey = process.env.VITE_SUPABASE_ANON_KEY || "",
  outFile = new URL("../public/admin/config.js", import.meta.url),
} = {}) {
  mkdirSync(new URL("../public/admin/", import.meta.url), { recursive: true });
  const body = `window.PULSERN_PUBLIC_CONFIG = ${JSON.stringify({ url, anonKey })};\n`;
  writeFileSync(outFile, body);
  return { url, anonKey };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  writeAdminConfig();
}
