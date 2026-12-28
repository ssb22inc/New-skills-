/* Public lead capture for the free NCLEX practice test, plus the admin
   leads list. POST is open. GET is limited to ADMIN_EMAILS.

   Secrets stay in Vercel env vars. A missing key fails closed with a
   generic error and never echoes the secret. */
import { supabaseAdmin, adminEmails } from "./_supabase-admin.js";
import { tokenFromRequest } from "./_require-user.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const email = String(body.email ?? "").trim().toLowerCase();
  const source = String(body.source ?? "free_nclex_practice_test").trim().slice(0, 64);
  const score = typeof body.score === "number" && Number.isFinite(body.score) ? body.score : null;
  const total = typeof body.total === "number" && Number.isFinite(body.total) ? body.total : null;
  const missedCategories = Array.isArray(body.missedCategories)
    ? body.missedCategories.map((c) => String(c).trim()).filter(Boolean).slice(0, 10)
    : [];

  if (!email || !EMAIL_RE.test(email)) {
    return json(res, 400, { error: "Please enter a valid email address." });
  }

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
    ? `You scored <strong>${score} / ${total}</strong> on the free NCLEX practice set.`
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
  const email = data?.user?.email?.toLowerCase() ?? "";
  if (error || !email) return json(res, 401, { error: "Sign in first" });

  const allowed = adminEmails();
  if (!allowed.length) return json(res, 500, { error: "Server configuration error" });
  if (!allowed.includes(email)) return json(res, 404, { error: "Not found" });

  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data: leads, error: leadsError } = await sb
    .from("leads")
    .select("id, email, source, score, total, missed_categories, created_at")
    .order("created_at", { ascending: false })
    .limit(100);

  if (leadsError) {
    console.error("Supabase leads read error:", leadsError.message || leadsError);
    return json(res, 500, { error: "Could not load leads." });
  }

  const rows = leads ?? [];
  return json(res, 200, {
    leads: rows,
    totalLeads: rows.length,
    recentLeads: rows.filter((lead) => lead.created_at >= sevenDaysAgo).length,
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
