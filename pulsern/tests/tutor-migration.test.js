/* The tutor_usage migration, read as SQL (it was also run on a real Postgres
   engine while building: 12 calls at cap 10 gave 1..10 then none, a refund
   gives one back, a new day starts at 1, cap 0 refuses). */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";

const FILE = "supabase/migrations/20261202100000_tutor_usage.sql";
const code = readFileSync(FILE, "utf8").split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("tutor_usage migration", () => {
  it("makes one row per student per day, locked to the server", () => {
    expect(code).toMatch(/create table if not exists public\.tutor_usage/);
    expect(code).toMatch(/primary key \(user_id, day\)/);
    expect(code).toMatch(/alter table public\.tutor_usage enable row level security/);
    expect(code).not.toMatch(/create policy/i); // no client can read or write it
  });
  it("takes a message atomically, only below the cap", () => {
    expect(code).toMatch(/on conflict \(user_id, day\) do update set used = t\.used \+ 1\s+where t\.used < p_cap/);
    expect(code).toMatch(/if p_cap is null or p_cap < 1 then\s+return null/);
  });
  it("pins the search path and is callable by the service role only", () => {
    expect((code.match(/set search_path = ''/g) ?? []).length).toBe(2);
    expect(code).toMatch(/revoke all on function public\.tutor_use_message\(uuid, date, int\) from public, anon, authenticated/);
    expect(code).toMatch(/grant execute on function public\.tutor_use_message\(uuid, date, int\) to service_role/);
    expect(code).toMatch(/grant execute on function public\.tutor_refund_message\(uuid, date\) to service_role/);
    expect(code).not.toMatch(/\bto (anon|authenticated|public)\b/);
  });
  it("sorts after every earlier migration", () => {
    const files = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).sort();
    const tutorIndex = files.indexOf("20261202100000_tutor_usage.sql");
    expect(tutorIndex).toBeGreaterThan(-1);
    expect(files.slice(0, tutorIndex).every((name) => name < "20261202100000_tutor_usage.sql")).toBe(true);
  });
});
