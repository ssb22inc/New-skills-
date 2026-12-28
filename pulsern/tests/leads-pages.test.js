/* Homepage hero, free-test upsell, and the admin leads page, adapted from
   the PulseRN zip onto this Vite app rather than a Next.js tree. */
import { describe, expect, it } from "vitest";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync, existsSync } from "node:fs";
import LandingPage from "../src/landing.jsx";

const read = (relative) => readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");

describe("homepage hero and metadata", () => {
  it("keeps the existing landing chrome and adds the 7-day pass and 20 free questions CTAs", () => {
    const landing = renderToStaticMarkup(createElement(LandingPage, { onSignIn() {}, onStart() {} }));
    expect(landing).toContain("Walk into the NCLEX-RN ready");
    expect(landing).toContain("Start Your 7-Day Free Pass");
    expect(landing).toContain("Try 20 Free Questions");
    expect(landing).toContain('href="/free-nclex-practice-test/"');
    expect(landing).toContain("Built by a working hospital RN");
    expect(landing).not.toContain("Cardiac / Neuro / Ortho");
    expect(landing).toContain("land-purpose");
    expect(landing).toContain("Why PulseRN");
    expect(landing).toContain('href="/how-it-works/"');
  });

  it("merges the zip homepage title, description, OpenGraph, and Twitter tags", () => {
    const html = read("index.html");
    expect(html).toContain("<title>PulseRN – Adaptive NCLEX-RN Prep Built by a Working RN</title>");
    expect(html).toMatch(/name="description" content="Walk into the NCLEX-RN ready/);
    expect(html).toContain('property="og:title" content="Walk into the NCLEX-RN ready—not just hoping."');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain('name="twitter:title" content="PulseRN – Adaptive NCLEX-RN Prep"');
    expect(html).toContain("Built by a working hospital RN");
    expect(html).not.toContain("Cardiac / Neuro / Ortho");
    const description = html.match(/<meta name="description" content="([^"]+)"/)[1];
    expect(description.length).toBeLessThanOrEqual(150);
  });
});

describe("free NCLEX practice test upsell", () => {
  it("renders the upsell card and posts to /api/leads", () => {
    const html = read("public/free-nclex-practice-test/index.html");
    expect(html).toContain("Want to practice harder where it actually counted?");
    expect(html).toContain("Send My Weak-Area Drill");
    expect(html).toContain("/api/leads");
    expect(read("public/free-test-upsell.js")).toContain('fetch("/api/leads"');
    expect(html).toContain("Start Your 7-Day Free Pass");
    expect(html).toContain("20 items are original educational examples");
    expect(html).toContain('name="company"');
    expect(html).toContain("Privacy policy");
    expect(html).toMatch(/store this address/i);
    expect(read("public/free-test-upsell.js")).toContain("company");
    expect(read("public/legal/index.html")).toMatch(/Free-test leads/i);
  });

  it("is written by the public-page builder so a rebuild cannot drop the card", () => {
    const builder = read("ops/build-public-pages.mjs");
    expect(builder).toContain("Want to practice harder where it actually counted?");
    expect(builder).toContain("/api/leads");
    expect(builder).toContain('name="company"');
    expect(builder).toContain('href="/legal/"');
    expect(builder).toContain("writeAdminConfig");
    expect(read("supabase/migrations/001_init.sql")).toContain("create table if not exists reviewers");
    expect(builder).toContain(".upsell button,.upsell .button{width:100%;text-align:center;margin-top:10px");
  });
});

describe("admin leads dashboard", () => {
  it("exists as a noindex PulseRN page gated in the browser against /api/leads", () => {
    expect(existsSync(new URL("../public/admin/index.html", import.meta.url))).toBe(true);
    const html = read("public/admin/index.html");
    expect(html).toMatch(/noindex/i);
    expect(html).toContain("/api/leads");
    expect(html).toContain("PulseRN Admin");
    expect(html).toContain("/admin/config.js");
    expect(html).toContain("/admin/supabase.js");
    expect(html).not.toMatch(/cdn\.jsdelivr\.net/);
    expect(html).toContain("signOut");
    expect(html).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY|RESEND_API_KEY|sb_publishable_/);
    expect(read(".gitignore")).toContain("public/admin/supabase.js");
  });

  it("copies the installed Supabase browser client into the admin folder at build time", async () => {
    const { copyAdminClient } = await import("../ops/write-admin-config.mjs");
    const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "admin-client-"));
    const outFile = join(dir, "supabase.js");
    try {
      copyAdminClient({ outFile });
      const generated = readFileSync(outFile, "utf8");
      expect(generated).toContain("supabase");
      expect(generated.length).toBeGreaterThan(1000);
      expect(generated.startsWith("var supabase=")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(read("ops/build-public-pages.mjs")).toContain("copyAdminClient");
    expect(read("public/admin/index.html")).toContain("window.supabase");
    expect(read("public/admin/index.html")).toContain("Could not load leads.");
  });

  it("writes only the public Supabase URL and anon key into the generated admin config", async () => {
    const { writeAdminConfig } = await import("../ops/write-admin-config.mjs");
    const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "admin-config-"));
    const outFile = join(dir, "config.js");
    try {
      writeAdminConfig({
        url: "https://example.supabase.co",
        anonKey: "public-anon-placeholder",
        outFile,
      });
      const generated = readFileSync(outFile, "utf8");
      expect(generated).toContain("https://example.supabase.co");
      expect(generated).toContain("public-anon-placeholder");
      expect(generated).not.toMatch(/SERVICE_ROLE|RESEND_API_KEY|re_/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes an empty admin config when the public Vite env vars are missing", async () => {
    const { writeAdminConfig } = await import("../ops/write-admin-config.mjs");
    const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "admin-config-empty-"));
    const outFile = join(dir, "config.js");
    try {
      writeAdminConfig({ url: "", anonKey: "", outFile });
      const generated = readFileSync(outFile, "utf8");
      expect(generated).toContain('"url":""');
      expect(generated).toContain('"anonKey":""');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is disallowed in robots.txt like the other private owner pages", () => {
    const robots = read("public/robots.txt");
    expect(robots).toContain("Disallow: /admin/");
  });
});

describe("env template", () => {
  it("ships placeholders only", () => {
    const example = read(".env.local.example");
    expect(example).toContain("SUPABASE_SERVICE_ROLE_KEY=your_service_role_key_here");
    expect(example).toContain("RESEND_API_KEY=your_resend_api_key_here");
    expect(example).toContain("ADMIN_EMAILS=your_admin_email@example.com");
    expect(example).not.toMatch(/sk_live|re_[A-Za-z0-9]{20,}|eyJ|@gmail\.com/i);
  });
});
