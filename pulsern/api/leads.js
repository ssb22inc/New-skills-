/* Public lead capture for the free NCLEX practice test, plus the admin
   leads list. POST is open. GET requires a confirmed reviewers-table
   member. ADMIN_EMAILS, when set, is an extra restriction, not a grant.
   An empty reviewers table denies every caller.

   Secrets stay in Vercel env vars. A missing key fails closed with a
   generic error and never echoes the secret. */
import { createHash } from "node:crypto";
import { supabaseAdmin, adminEmails } from "./_supabase-admin.js";
import { tokenFromRequest } from "./_require-user.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_SOURCES = new Set(["free_nclex_practice_test"]);
const ALLOWED_CATEGORIES = new Set([
  "Pharmacology",
  "Prioritization",
  "Dosage calculation",
  "NGN bow-tie",
]);
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX = 5;
const GLOBAL_RATE_MAX = 40;
const RESEND_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const ipHits = new Map();
const emailHits = new Map();

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function json(res, status, body) {
  return res.status(status).json(body);
}

function headerValue(req, name) {
  const raw = req?.headers?.[name] ?? req?.headers?.[name.toLowerCase()] ?? "";
  return String(Array.isArray(raw) ? raw[0] : raw).split(",")[0].trim();
}

function clientIp(req) {
  /* Vercel overwrites these platform headers, so they are the client IP.
     On Vercel, ignore a caller-supplied X-Forwarded-For. */
  const platformIp = headerValue(req, "x-vercel-forwarded-for") || headerValue(req, "x-real-ip");
  if (platformIp) return platformIp;
  if (process.env.VERCEL === "1") return "unknown";
  return req?.socket?.remoteAddress || headerValue(req, "x-forwarded-for") || "unknown";
}

function hashIp(ip) {
  return createHash("sha256").update(String(ip)).digest("hex");
}

function hitAllowed(store, key, now = Date.now()) {
  const recent = (store.get(key) ?? []).filter((stamp) => now - stamp < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX) {
    store.set(key, recent);
    return false;
  }
  recent.push(now);
  store.set(key, recent);
  return true;
}

async function durableCount(sb, sinceIso, column, value) {
  let query = sb
    .from("lead_attempts")
    .select("id", { count: "exact", head: true })
    .gte("created_at", sinceIso);
  if (column) query = query.eq(column, value);
  const { count, error } = await query;
  if (error) return { error };
  return { count: count ?? 0 };
}

async function durableAllowed(sb, ipHash, email) {
  /* Insert first, then count. Concurrent requests all record an attempt
     and then fail closed if the window is already full. */
  const { error: insertError } = await sb.from("lead_attempts").insert({
    ip_hash: ipHash,
    email,
    created_at: new Date().toISOString(),
  });
  if (insertError) return { ok: false, error: insertError };

  const sinceIso = new Date(Date.now() - RATE_WINDOW_MS).toISOString();
  const [ipResult, emailResult, globalResult] = await Promise.all([
    durableCount(sb, sinceIso, "ip_hash", ipHash),
    durableCount(sb, sinceIso, "email", email),
    durableCount(sb, sinceIso),
  ]);
  if (ipResult.error || emailResult.error || globalResult.error) {
    return { ok: false, error: ipResult.error || emailResult.error || globalResult.error };
  }
  if (ipResult.count > RATE_MAX || emailResult.count > RATE_MAX || globalResult.count > GLOBAL_RATE_MAX) {
    return { ok: false, limited: true };
  }
  return { ok: true };
}

function asBoundedInt(value, min, max) {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

async function resendRequest(path, payload) {
  const key = process.env.RESEND_API_KEY;
  const response = await fetch(`https://api.resend.com${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    const error = new Error(`Resend ${path} failed (${response.status})`);
    error.detail = detail.slice(0, 200);
    throw error;
  }
  return response;
}

async function handlePost(req, res) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const resendApiKey = process.env.RESEND_API_KEY;
  if (!supabaseUrl || !serviceRoleKey || !resendApiKey) {
    console.error("Missing required env vars for /api/leads");
    return json(res, 500, { error: "Server configuration error" });
  }

  const sb = supabaseAdmin();
  if (!sb) return json(res, 500, { error: "Server configuration error" });

  const ip = clientIp(req);
  if (!hitAllowed(ipHits, ip)) {
    return json(res, 429, { error: "Please wait before requesting another drill." });
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  if (String(body.company ?? "").trim()) {
    return json(res, 200, { ok: true });
  }

  const email = String(body.email ?? "").trim().toLowerCase();
  const sourceRaw = String(body.source ?? "free_nclex_practice_test").trim();
  const source = ALLOWED_SOURCES.has(sourceRaw) ? sourceRaw : "free_nclex_practice_test";
  const total = body.total == null ? null : asBoundedInt(body.total, 1, 20);
  const score = body.score == null ? null : asBoundedInt(body.score, 0, total ?? 20);
  const missedCategories = Array.isArray(body.missedCategories)
    ? [...new Set(body.missedCategories.map((c) => String(c).trim()).filter((c) => ALLOWED_CATEGORIES.has(c)))].slice(0, 4)
    : [];

  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    return json(res, 400, { error: "Please enter a valid email address." });
  }
  if ((body.score != null && score == null) || (body.total != null && total == null) || (score != null && total != null && score > total)) {
    return json(res, 400, { error: "Please enter a valid free-test score." });
  }
  if (!hitAllowed(emailHits, email)) {
    return json(res, 429, { error: "Please wait before requesting another drill." });
  }

  const rate = await durableAllowed(sb, hashIp(ip), email);
  if (rate.error) {
    console.error("Lead rate-limit store error:", rate.error.message || rate.error);
    return json(res, 500, { error: "Could not save your request." });
  }
  if (rate.limited) {
    return json(res, 429, { error: "Please wait before requesting another drill." });
  }

  const existing = await sb.from("leads").select("email, updated_at").eq("email", email).maybeSingle();
  const lastUpdated = existing?.data?.updated_at ? Date.parse(existing.data.updated_at) : 0;
  const recentlySent = Number.isFinite(lastUpdated) && Date.now() - lastUpdated < RESEND_COOLDOWN_MS;

  const { error: dbError } = await sb
    .from("leads")
    .upsert(
      {
        email,
        source,
        score,
        total,
        missed_categories: missedCategories,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "email" },
    );

  if (dbError) {
    console.error("Supabase lead upsert error:", dbError.message || dbError);
    return json(res, 500, { error: "Could not save your request." });
  }

  if (recentlySent) return json(res, 200, { ok: true });

  const audienceId = process.env.RESEND_AUDIENCE_ID;
  if (audienceId) {
    try {
      await resendRequest(`/audiences/${audienceId}/contacts`, {
        email,
        unsubscribed: false,
      });
    } catch (contactErr) {
      console.warn("Resend contact sync warning:", contactErr.message || contactErr);
    }
  }

  const focusList = missedCategories.length > 0
    ? escapeHtml(missedCategories.join(", "))
    : "Prioritization, Pharmacology, and NGN Bow-Tie items";
  const scoreLine = score !== null && total !== null
    ? `You scored <strong>${escapeHtml(score)} / ${escapeHtml(total)}</strong> on the free NCLEX practice set.`
    : "Thanks for taking the free NCLEX practice set.";
  const fromAddress = process.env.RESEND_FROM_EMAIL || "PulseRN <sheldon@pulsern.app>";

  try {
    await resendRequest("/emails", {
      from: fromAddress,
      to: [email],
      subject: "Day 1: Closing your weak areas before test day",
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0f172a; line-height: 1.6; max-width: 560px; margin: 0 auto;">
          <p>${scoreLine}</p>
          <p>Based on what you missed, here are your highest-leverage review areas for Day 1:</p>
          <p style="background: #f1f5f9; border-radius: 8px; padding: 12px 16px; font-weight: 600;">
            ${focusList}
          </p>
          <p>As a working hospital RN, my rule is simple: don&apos;t memorize textbook facts—practice choosing the <strong>safest bedside answer</strong> under pressure.</p>
          <p><strong>Today&apos;s quick win:</strong> Jump into a short targeted round inside your full adaptive plan.</p>
          <p style="margin: 24px 0;">
            <a href="https://www.pulsern.app/app/?utm_source=email&utm_medium=day1_lead" style="background: #0e7c6b; color: #ffffff; text-decoration: none; padding: 12px 20px; border-radius: 8px; font-weight: 600; display: inline-block;">
              Start Your 7-Day Free Pass
            </a>
          </p>
          <p style="font-size: 13px; color: #64748b;">
            — PulseRN<br/>
            Built by a working hospital RN • No card, no auto-renew
          </p>
        </div>
      `,
    });
  } catch (emailErr) {
    console.error("Resend email error:", emailErr.message || emailErr);
    return json(res, 500, { error: "Could not send your drill right now." });
  }

  return json(res, 200, { ok: true });
}

async function handleGet(req, res) {
  const sb = supabaseAdmin();
  if (!sb) return json(res, 500, { error: "Server configuration error" });

  const token = tokenFromRequest(req);
  if (!token) return json(res, 401, { error: "Sign in first" });

  const { data, error } = await sb.auth.getUser(token);
  const user = data?.user;
  const email = user?.email?.toLowerCase() ?? "";
  if (error || !user?.id || !email) return json(res, 401, { error: "Sign in first" });
  if (!user.email_confirmed_at) return json(res, 404, { error: "Not found" });

  /* public.reviewers is created by supabase/migrations/001_init.sql and is
     the same owner gate used by /api/users and /api/health. */
  const { data: reviewer, error: reviewerError } = await sb
    .from("reviewers")
    .select("user_id")
    .eq("user_id", user.id)
    .maybeSingle();
  if (reviewerError) {
    console.error("Reviewer lookup error:", reviewerError.message || reviewerError);
    return json(res, 500, { error: "Could not load leads." });
  }
  if (!reviewer) return json(res, 404, { error: "Not found" });

  const allowed = adminEmails();
  if (allowed.length && !allowed.includes(email)) return json(res, 404, { error: "Not found" });

  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const [{ data: leads, error: leadsError }, countResult, recentResult] = await Promise.all([
    sb.from("leads")
      .select("id, email, source, score, total, missed_categories, created_at")
      .order("created_at", { ascending: false })
      .limit(100),
    sb.from("leads").select("id", { count: "exact", head: true }),
    sb.from("leads").select("id", { count: "exact", head: true }).gte("created_at", sevenDaysAgo),
  ]);

  if (leadsError || countResult?.error || recentResult?.error) {
    console.error("Supabase leads read error:", leadsError?.message || countResult?.error?.message || recentResult?.error?.message);
    return json(res, 500, { error: "Could not load leads." });
  }

  const rows = leads ?? [];
  return json(res, 200, {
    leads: rows,
    totalLeads: countResult?.count ?? rows.length,
    recentLeads: recentResult?.count ?? rows.filter((lead) => lead.created_at >= sevenDaysAgo).length,
  });
}

export default async function handler(req, res) {
  try {
    if (req.method === "POST") return await handlePost(req, res);
    if (req.method === "GET") return await handleGet(req, res);
    return json(res, 405, { error: "GET or POST only" });
  } catch (err) {
    console.error("Lead route error:", err?.message || err);
    return json(res, 500, { error: "Unexpected server error." });
  }
}
