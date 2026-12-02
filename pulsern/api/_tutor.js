// The AI Tutor, reached through /api/ai with { action: "tutor", ... }.
// Same sign-in door as every other AI call (api/ai.js checks it first, so an
// anonymous caller gets 401 before anything here runs).
//
// What this file owns:
//   * the daily message cap, enforced HERE per student per Eastern day with an
//     atomic counter in the database (supabase migration tutor_usage). Every
//     message counts once, whatever it was: typed, spoken, a hint, Another
//     hint, or Show me. The count is taken BEFORE the model is called, and
//     given back if the model fails, so the cap cannot be raced past and a
//     student is not charged for our outage.
//   * the hints-first rule: before the student answers, the correct answer
//     and rationale are not in the prompt unless the request is Show me, and
//     every other reply is checked for the key's words; a leak is asked again
//     once, then replaced with a safe hint.
//   * bounded input and output (src/tutor-core.js) so each message stays cheap.
// Nothing here is read from the browser's say-so except the question text the
// student is looking at.
import { createClient } from '@supabase/supabase-js';
import { computeEntitlement } from '../src/pricing.js';
import { quotaDay } from './_speak.js';
import {
  TUTOR_MODES, TUTOR_MAX_TOKENS, MAX_HINT_LEVEL, cleanQuestion, cleanTurns, cleanText,
  buildTutorPrompt, leaksAnswer, safeHint, capFor, usageView, plainReply, TUTOR_LIMITS,
} from '../src/tutor-core.js';

const HOLD_REPLY = "I can't answer that one directly yet. Tell me what you think the question is asking, and I'll help you reason it through. Or tap Show me for the full explanation.";

export function supabaseTutorStore(env = process.env) {
  const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  return {
    async paid(userId) {
      const { data, error } = await sb.from('subscriptions').select('plan, starts_at, expires_at, exams_granted').eq('user_id', userId);
      if (error) throw new Error('entitlement read failed');
      return computeEntitlement(data ?? [], []).status === 'active';
    },
    async used(userId, day) {
      const { data, error } = await sb.from('tutor_usage').select('used').eq('user_id', userId).eq('day', day).maybeSingle();
      if (error) throw new Error('usage read failed');
      return data?.used ?? 0;
    },
    // The new count, or null when the student is already at the cap.
    async take(userId, day, cap) {
      const { data, error } = await sb.rpc('tutor_use_message', { p_user: userId, p_day: day, p_cap: cap });
      if (error) throw new Error('usage write failed');
      return Number.isInteger(data) ? data : null;
    },
    async give(userId, day) {
      await sb.rpc('tutor_refund_message', { p_user: userId, p_day: day });
    },
  };
}

export async function runTutor({ body, user, store, ask, now = Date.now() }) {
  const mode = TUTOR_MODES.includes(body?.mode) ? body.mode : null;
  if (!mode) return { status: 400, body: { error: 'Bad mode' } };
  const level = Math.min(MAX_HINT_LEVEL, Math.max(1, Number.parseInt(body.level, 10) || 1));
  const message = cleanText(body.message, TUTOR_LIMITS.message);
  const q = cleanQuestion(body.question, { mode });
  if ((mode === 'hint' || mode === 'show') && !q) return { status: 400, body: { error: 'Open the tutor from a question' } };
  if (mode === 'ask' && !message) return { status: 400, body: { error: 'Say what you want to ask' } };

  const day = quotaDay(now);
  let paid = false;
  try { paid = await store.paid(user.id); } catch { paid = false; } // unknown plan: the stricter cap
  const cap = capFor(paid);

  if (mode === 'usage') {
    try { return { status: 200, body: { usage: usageView(await store.used(user.id, day), paid) } }; }
    catch { return { status: 503, body: { error: 'Tutor unavailable' } }; }
  }

  let taken;
  try { taken = await store.take(user.id, day, cap); }
  catch { return { status: 503, body: { error: 'Tutor unavailable' } }; } // cannot count: spend nothing
  if (taken == null) return { status: 429, body: { error: 'cap', usage: usageView(cap, paid) } };

  const give = async () => { try { await store.give(user.id, day); } catch { /* the cap stays one lower than it should: fail safe */ } };
  const prompt = buildTutorPrompt({ mode, level, q, message, turns: cleanTurns(body.turns) });
  const maxTokens = TUTOR_MAX_TOKENS[mode];
  const provider = typeof body.provider === 'string' ? body.provider : 'claude';
  let text = '';
  try { text = plainReply(await ask(provider, prompt, maxTokens)).slice(0, 1600); } catch { text = ''; }
  if (!text) { await give(); return { status: 502, body: { error: 'Upstream failed' } }; }

  // Hints first: until the student has answered (or asked Show me), a reply
  // must not name the key.
  if (q && mode !== 'show' && !q.answer) {
    if (leaksAnswer(text, q)) {
      let again = '';
      try { again = plainReply(await ask(provider, `${prompt}\n\nYour last draft named or pointed to the correct answer. Write it again without naming, quoting, or pointing to the correct option.`, maxTokens)).slice(0, 1600); } catch { again = ''; }
      text = again && !leaksAnswer(again, q) ? again : (mode === 'hint' ? safeHint(level) : HOLD_REPLY);
    }
  }
  return { status: 200, body: { text, usage: usageView(taken, paid) } };
}
