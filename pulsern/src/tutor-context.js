/* What the AI Tutor can see: the item the student is looking at.

   Study screens (practice, Today's round, case steps, flashcards) call
   useTutorContext() with a small plain object. The floating tutor, which
   lives above every screen, reads it when it sends a message. Nothing here
   calls the network. The correct answer is held with the item but the
   tutor only sends it once the student has answered or taps Show me
   (src/tutor-core.js drops it on the server otherwise). */
import { useEffect, useSyncExternalStore } from "react";
import { ngnExt } from "./ngn.js";

let current = null;
const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn());

export const getTutorContext = () => current;
export function subscribeTutorContext(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export const useTutorContextValue = () => useSyncExternalStore(subscribeTutorContext, getTutorContext, () => null);

/* ctx is a plain object (or null while no item is on screen). It is
   compared by its JSON, so a fresh object each render does not churn. */
export function useTutorContext(ctx) {
  const key = ctx ? JSON.stringify(ctx) : "";
  useEffect(() => {
    if (!key) return undefined;
    const mine = JSON.parse(key);
    current = mine;
    emit();
    return () => { if (current === mine) { current = null; emit(); } };
  }, [key]);
}

const txt = (v) => (v == null ? "" : String(v));
const at = (arr, i) => (Array.isArray(arr) && Number.isInteger(i) ? txt(arr[i]) : "");

/* The words of the choices the student has picked so far. */
export function selectedTexts(q, ext, sel, order) {
  try {
    switch (q.type) {
      case "mc": case "sata": return (sel ?? []).map((i) => at(q.options, i)).filter(Boolean);
      case "order": return (order ?? []).map((i, n) => `${n + 1}. ${at(q.options, i)}`);
      case "matrix": return ext.rows.map((r, i) => (Number.isInteger(sel?.[i]) ? `${r}: ${at(ext.columns, sel[i])}` : "")).filter(Boolean);
      case "bowtie": return [
        ...(sel?.actions ?? []).map((i) => `Action: ${at(ext.actions, i)}`),
        ...(Number.isInteger(sel?.condition) ? [`Condition: ${at(ext.conditions, sel.condition)}`] : []),
        ...(sel?.parameters ?? []).map((i) => `Parameter: ${at(ext.parameters, i)}`),
      ];
      case "cloze": return ext.dropdowns.map((d, i) => (Number.isInteger(sel?.[i]) ? `Blank ${i + 1}: ${at(d, sel[i])}` : "")).filter(Boolean);
      case "calc": return txt(sel).trim() ? [txt(sel).trim()] : [];
      case "highlight": return (sel ?? []).map((i) => at(ext.tokens, i)).filter(Boolean);
      default: return [];
    }
  } catch { return []; }
}

/* The choices shown to the student, as words. */
export function optionTexts(q, ext) {
  try {
    if (q.type === "matrix") return [`Rows: ${ext.rows.join(" | ")}`, `Columns: ${ext.columns.join(" | ")}`];
    if (q.type === "bowtie") return [`Actions: ${ext.actions.join(" | ")}`, `Conditions: ${ext.conditions.join(" | ")}`, `Parameters: ${ext.parameters.join(" | ")}`];
    if (q.type === "cloze") return ext.dropdowns.map((d, i) => `Blank ${i + 1}: ${d.join(" / ")}`);
    if (q.type === "calc") return [];
    if (q.type === "highlight") return [`Findings: ${ext.tokens.join(" | ")}`];
    return Array.isArray(q.options) ? q.options.map(txt) : [];
  } catch { return []; }
}

/* The key, in words. Same shapes the "Explain it differently" button uses. */
export function answerText(q, ext) {
  try {
    switch (q.type) {
      case "mc": return at(q.options, q.answer);
      case "sata": return q.answer.map((i) => at(q.options, i)).join("; ");
      case "order": return q.answer.map((i) => at(q.options, i)).join(" → ");
      case "matrix": return ext.rows.map((r, i) => `${r} → ${at(ext.columns, q.answer[i])}`).join("; ");
      case "bowtie": return `Actions: ${q.answer.actions.map((i) => at(ext.actions, i)).join("; ")} — Condition: ${at(ext.conditions, q.answer.condition)} — Parameters: ${q.answer.parameters.map((i) => at(ext.parameters, i)).join("; ")}`;
      case "cloze": return q.answer.map((a, i) => at(ext.dropdowns[i], a)).join("; ");
      case "calc": return `${q.answer} ${ext.unit ?? ""}`.trim();
      case "highlight": return q.answer.map((i) => at(ext.tokens, i)).join("; ");
      default: return "";
    }
  } catch { return ""; }
}

/* Words a reply must not contain before the student has answered. Only
   for item types whose key is a short phrase or number. */
function guardWords(q, ext) {
  try {
    if (q.type === "mc") return [at(q.options, q.answer)].filter(Boolean);
    if (q.type === "sata") return q.answer.map((i) => at(q.options, i)).filter(Boolean);
    if (q.type === "calc") return [txt(q.answer)].filter(Boolean);
    if (q.type === "cloze") return q.answer.map((a, i) => at(ext.dropdowns[i], a)).filter(Boolean);
  } catch { /* no guard words */ }
  return [];
}

/* A practice question (also Today's round and Review misses). */
export function questionContext(q, { sel, order, phase }) {
  if (!q || !q.stem) return null;
  const ext = ngnExt(q);
  return {
    kind: "question", type: q.type,
    stem: txt(q.stem).replace(/\{(\d+)\}/g, "[blank $1]"),
    options: optionTexts(q, ext),
    selected: selectedTexts(q, ext, sel, order),
    answered: phase === "feedback",
    answer: answerText(q, ext),
    rationale: txt(q.rationale),
    guard: guardWords(q, ext),
  };
}

/* One case-study step. */
export function caseContext(cs, s, { sel, phase }) {
  if (!cs || !s || !s.stem) return null;
  return {
    kind: "case", type: s.type === "sata" ? "sata" : "mc",
    stem: `Case "${txt(cs.title)}". ${txt(s.stem)} Patient chart: ${txt(cs.intro)} ${(cs.vitals ?? []).map((v) => v.join(" ")).join(", ")}.`,
    options: Array.isArray(s.options) ? s.options.map(txt) : [],
    selected: (Array.isArray(sel) ? sel : []).map((i) => at(s.options, i)).filter(Boolean),
    answered: phase === "feedback",
    answer: s.type === "sata" && Array.isArray(s.answer) ? s.answer.map((i) => at(s.options, i)).join("; ") : at(s.options, Array.isArray(s.answer) ? s.answer[0] : s.answer),
    rationale: txt(s.rationale),
    guard: (Array.isArray(s.answer) ? s.answer : [s.answer]).map((i) => at(s.options, i)).filter(Boolean),
  };
}

/* A flashcard: the front is the question; the back counts as "answered". */
export function cardContext(card, flipped) {
  if (!card || !txt(card.front).trim()) return null;
  return {
    kind: "card", type: "card", stem: txt(card.front), options: [], selected: [],
    answered: !!flipped, answer: txt(card.back), rationale: "", guard: [txt(card.back)].filter((x) => x.length >= 3 && x.length <= 80),
  };
}
