/* AI Tutor: the rules that must hold on the server AND show on screen.
   Plain deterministic code, shared by api/_tutor.js and the app, so the
   daily cap, the limits on what a request may carry, the hint ladder and
   the "never name the answer before Show me" guard each have one home.

   The daily cap lives HERE, in one constant. The server enforces it (the
   count is stored per student per Eastern day); the screen only displays
   what the server says. */

/* Free-pass and trial students: this many tutor messages per day. Every
   send counts as one: typed, spoken, a hint, Another hint, or Show me. */
export const TUTOR_FREE_DAILY_CAP = 10;
/* Paid students are not metered on screen. This ceiling only stops a
   runaway script from spending the AI bill. */
export const TUTOR_PAID_DAILY_CAP = 100;

export const TUTOR_MODES = ["hint", "ask", "show", "usage"];
export const MAX_HINT_LEVEL = 3;

/* Bounded on purpose: short context in, short answer out (cost). */
export const TUTOR_LIMITS = Object.freeze({
  stem: 1400, option: 260, options: 12, selected: 12, rationale: 900, answer: 500,
  message: 400, turns: 4, turn: 500,
});
/* Output tokens per mode. A hint is a sentence or two. */
export const TUTOR_MAX_TOKENS = Object.freeze({ hint: 130, ask: 220, show: 360 });

export const cleanText = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const cleanList = (v, n, max) => (Array.isArray(v) ? v.slice(0, n).map((x) => cleanText(x, max)).filter(Boolean) : []);

/* A reply as plain sentences: models sometimes add markdown despite being
   told not to, and the screen shows text as written. */
export function plainReply(text) {
  return String(text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*`]+/g, "")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*[-•][ \t]+/gm, "")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function capFor(paid) {
  return paid ? TUTOR_PAID_DAILY_CAP : TUTOR_FREE_DAILY_CAP;
}

/* What the screen shows: { used, cap, left, paid }. Paid students get no bar. */
export function usageView(used, paid) {
  const cap = capFor(paid);
  const u = Math.max(0, Math.min(cap, Number.isFinite(used) ? Math.trunc(used) : 0));
  return { used: u, cap, left: cap - u, paid: !!paid };
}

export const capLine = (u) => `${u.left} of ${u.cap} free messages left today`;

/* The question as the server accepts it. The correct answer and the
   rationale are kept ONLY when the student has answered or asked for
   Show me; before that they are dropped here even if a client sent them,
   so they can never reach the prompt. `guard` (the key's words) is never
   put in a prompt: it is only what a reply is checked against. */
export function cleanQuestion(raw, { mode }) {
  if (!raw || typeof raw !== "object") return null;
  const L = TUTOR_LIMITS;
  const stem = cleanText(raw.stem, L.stem);
  if (!stem) return null;
  const answered = raw.answered === true;
  const reveal = answered || mode === "show";
  return {
    kind: ["question", "case", "card"].includes(raw.kind) ? raw.kind : "question",
    type: cleanText(raw.type, 20),
    stem,
    options: cleanList(raw.options, L.options, L.option),
    selected: cleanList(raw.selected, L.selected, L.option),
    answered,
    answer: reveal ? cleanText(raw.answer, L.answer) : "",
    rationale: reveal ? cleanText(raw.rationale, L.rationale) : "",
    guard: reveal ? [] : cleanList(raw.guard, 8, L.answer),
  };
}

export function cleanTurns(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-TUTOR_LIMITS.turns)
    .map((t) => ({ who: t?.who === "tutor" ? "tutor" : "student", text: cleanText(t?.text, TUTOR_LIMITS.turn) }))
    .filter((t) => t.text);
}

const VOICE = `You are the PulseRN AI Tutor, a calm, confident NCLEX-RN coach. Speak directly to the student in plain, natural sentences. Plain text only: no markdown, no asterisks, no bullet lists, no headers. Never apologize, never hedge, and never add warnings about your own accuracy. Never promise or predict a pass. Never say or imply that anyone reviewed your answer. Educational exam prep only: no real-world dosing or treatment instructions.`;

const LADDER = [
  "Give ONE short nudge (one or two sentences, under 35 words): point the student at the key finding in the stem and the concept to think about. Do not name any answer option.",
  "Give a stronger hint (under 45 words): name the principle or physiology that decides this item and what it implies, in general terms. Do not name or point to the correct option.",
  "Give the strongest hint short of the answer (under 60 words): rule out the clearly wrong choice or choices by quoting their words and say why, and leave the student with the final decision between the rest. Never state or point to the correct option.",
];

export function buildTutorPrompt({ mode, level = 1, q, message = "", turns = [] }) {
  const lines = [VOICE, ""];
  if (q) {
    lines.push(`The student is on this ${q.kind === "case" ? "case study step" : q.kind === "card" ? "flashcard" : "practice question"}:`);
    lines.push(`Question: ${q.stem}`);
    if (q.options.length) lines.push("Options (the student sees them unlettered, so refer to a choice by its words):", ...q.options.map((o) => `- ${o}`));
    if (q.selected.length) lines.push(`The student's current pick: ${q.selected.join("; ")}`);
    if (q.answered) lines.push("The student has answered this item.");
    if (q.answer) lines.push(`Correct answer: ${q.answer}`);
    if (q.rationale) lines.push(`Textbook rationale: ${q.rationale}`);
    lines.push("");
  } else {
    lines.push("The student is not on a question right now. Answer as a general NCLEX-RN tutor.", "");
  }
  const noAnswer = q && !q.answer;
  if (turns.length) {
    lines.push("Conversation so far:", ...turns.map((t) => `${t.who === "tutor" ? "Tutor" : "Student"}: ${t.text}`), "");
  }
  if (mode === "hint") {
    const step = Math.min(MAX_HINT_LEVEL, Math.max(1, level | 0)) - 1;
    lines.push(level > 1 ? `The student asked for another hint (hint ${step + 1} of ${MAX_HINT_LEVEL}), so it must be stronger than the earlier ones.` : "The student asked for a hint.");
    lines.push(LADDER[step]);
    if (noAnswer) lines.push("The student has not answered yet. Never state or point to the correct answer.");
  } else if (mode === "show") {
    lines.push("The student tapped Show me. Start with the correct answer in one short sentence, then explain why it is right and why the tempting wrong choice is wrong, in plain everyday language. Under 110 words. End with one short memory trick drawn from the clinical content.");
  } else {
    lines.push(`Student asks: ${message}`);
    if (q && !q.answer) lines.push("The student has not answered yet. Coach them toward the reasoning in under 70 words and NEVER state or point to the correct answer or option; if they ask for the answer, tell them to tap Show me.");
    else lines.push("Answer in under 90 words, staying inside the clinical content of this item.");
  }
  return lines.join("\n");
}

const norm = (s) => ` ${String(s).toLowerCase().replace(/[^a-z0-9.%/ ]+/g, " ").replace(/\s+/g, " ").trim()} `;

/* True when a reply names the key. Used on every reply that is not an
   explicit Show me and not after the student answered. Checks the key's own
   words and phrasing like "the correct answer is". Cautious on purpose: a false
   alarm only swaps in a safe hint. */
export function leaksAnswer(text, { guard = [] } = {}) {
  const t = String(text ?? "");
  if (/\b(the )?(correct|right|best) (answer|option|choice|response) (is|would be|:)/i.test(t)) return true;
  if (/\bthe answer is\b/i.test(t) || /\banswer\s*:\s*\S/i.test(t)) return true;
  const n = norm(t);
  for (const g of guard) {
    const k = norm(g).trim();
    if ((k.length >= 3 || /^\d{2}$/.test(k)) && n.includes(` ${k} `)) return true;
  }
  return false;
}

export const SAFE_HINTS = [
  "Look at the key finding in the stem and ask what it tells you is happening in the body. Then ask which choice deals with that first.",
  "Name the principle this item is testing, then decide which choice follows from it directly. Cross off any choice that treats a different problem.",
  "Check each choice against what is most urgent for this client right now. Two usually address something else, which leaves you a real decision between the rest.",
];
export const safeHint = (level = 1) => SAFE_HINTS[Math.min(MAX_HINT_LEVEL, Math.max(1, level | 0)) - 1];
