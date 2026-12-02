/* AI Tutor rules that live in plain code: the cap constant and the bar's
   numbers, what a request may carry, the prompt before and after the student
   answers, and the check that stops a reply from naming the key. */
import { describe, it, expect } from "vitest";
import {
  TUTOR_FREE_DAILY_CAP, TUTOR_PAID_DAILY_CAP, TUTOR_LIMITS, TUTOR_MAX_TOKENS, capFor, usageView, capLine,
  cleanQuestion, cleanTurns, buildTutorPrompt, leaksAnswer, safeHint,
} from "../src/tutor-core.js";

const item = {
  kind: "question", type: "mc",
  stem: "A client with hypokalemia is most likely to exhibit which finding?",
  options: ["Muscle weakness", "Hyperreflexia", "Hypertension"],
  selected: [], answered: false,
  answer: "Muscle weakness", rationale: "Low potassium weakens muscle contraction.",
  guard: ["Muscle weakness"],
};

describe("daily cap", () => {
  it("defaults to 10 for free-pass students, one constant", () => {
    expect(TUTOR_FREE_DAILY_CAP).toBe(10);
    expect(capFor(false)).toBe(10);
    expect(capFor(true)).toBe(TUTOR_PAID_DAILY_CAP);
    expect(TUTOR_PAID_DAILY_CAP).toBeGreaterThan(TUTOR_FREE_DAILY_CAP);
  });
  it("shows what is left, clamped, in the words on screen", () => {
    expect(usageView(3, false)).toEqual({ used: 3, cap: 10, left: 7, paid: false });
    expect(capLine(usageView(3, false))).toBe("7 of 10 free messages left today");
    expect(usageView(99, false).left).toBe(0);
    expect(usageView(-4, false).left).toBe(10);
    expect(usageView("x", false).used).toBe(0);
  });
});

describe("what a request may carry", () => {
  it("drops the answer and rationale before the student has answered", () => {
    const q = cleanQuestion(item, { mode: "hint" });
    expect(q.answer).toBe("");
    expect(q.rationale).toBe("");
    expect(q.guard).toEqual(["Muscle weakness"]);
  });
  it("keeps them for Show me, or once the student has answered, and then needs no guard", () => {
    const shown = cleanQuestion(item, { mode: "show" });
    expect(shown.answer).toBe("Muscle weakness");
    expect(shown.guard).toEqual([]);
    const done = cleanQuestion({ ...item, answered: true }, { mode: "ask" });
    expect(done.answer).toBe("Muscle weakness");
    expect(done.rationale).toContain("Low potassium");
  });
  it("refuses an item with no question text and bounds every field", () => {
    expect(cleanQuestion({ stem: "  " }, { mode: "hint" })).toBeNull();
    expect(cleanQuestion(null, { mode: "hint" })).toBeNull();
    const big = cleanQuestion({ stem: "x".repeat(9000), options: Array.from({ length: 40 }, () => "y".repeat(900)) }, { mode: "hint" });
    expect(big.stem.length).toBe(TUTOR_LIMITS.stem);
    expect(big.options.length).toBe(TUTOR_LIMITS.options);
    expect(big.options[0].length).toBe(TUTOR_LIMITS.option);
  });
  it("keeps only the last few turns, trimmed", () => {
    const turns = cleanTurns(Array.from({ length: 12 }, (_, i) => ({ who: i % 2 ? "tutor" : "student", text: ` t${i} `.repeat(300) })));
    expect(turns).toHaveLength(TUTOR_LIMITS.turns);
    expect(turns.every((t) => t.text.length <= TUTOR_LIMITS.turn)).toBe(true);
  });
  it("keeps answers short and cheap", () => {
    expect(TUTOR_MAX_TOKENS.hint).toBeLessThanOrEqual(150);
    expect(TUTOR_MAX_TOKENS.show).toBeLessThanOrEqual(400);
  });
});

describe("the prompt", () => {
  it("never contains the key before the student answers", () => {
    for (const mode of ["hint", "ask"]) {
      const p = buildTutorPrompt({ mode, level: 3, q: cleanQuestion(item, { mode }), message: "what is it?" });
      expect(p).not.toMatch(/Correct answer:/);
      expect(p).not.toContain("Low potassium weakens");
    }
    const hint = buildTutorPrompt({ mode: "hint", level: 1, q: cleanQuestion(item, { mode: "hint" }) });
    expect(hint).toMatch(/Never state or point to the correct answer/);
  });
  it("gives the key only for Show me, or after answering", () => {
    expect(buildTutorPrompt({ mode: "show", q: cleanQuestion(item, { mode: "show" }) })).toContain("Correct answer: Muscle weakness");
    expect(buildTutorPrompt({ mode: "ask", message: "why?", q: cleanQuestion({ ...item, answered: true }, { mode: "ask" }) })).toContain("Correct answer: Muscle weakness");
  });
  it("makes each hint stronger than the last, still short of the answer", () => {
    const at = (level) => buildTutorPrompt({ mode: "hint", level, q: cleanQuestion(item, { mode: "hint" }) });
    expect(at(1)).toMatch(/ONE short nudge/);
    expect(at(2)).toMatch(/stronger hint/);
    expect(at(3)).toMatch(/strongest hint short of the answer/);
    expect(at(9)).toMatch(/strongest hint short of the answer/);
  });
  it("sets the voice rules: plain, confident, no review claim, no pass promise", () => {
    const p = buildTutorPrompt({ mode: "hint", level: 1, q: cleanQuestion(item, { mode: "hint" }) });
    expect(p).toMatch(/never hedge/i);
    expect(p).toMatch(/never promise or predict a pass/i);
    expect(p).toMatch(/Never say or imply that anyone reviewed/i);
  });
});

describe("naming the key", () => {
  const g = { guard: ["Muscle weakness"] };
  it("catches the key's words and answer phrasing", () => {
    expect(leaksAnswer("The answer is muscle weakness.", g)).toBe(true);
    expect(leaksAnswer("Think about it: muscle  weakness shows up first.", g)).toBe(true);
    expect(leaksAnswer("The correct option is the first one.", g)).toBe(true);
    expect(leaksAnswer("Answer: the first choice", g)).toBe(true);
  });
  it("lets a real hint through", () => {
    expect(leaksAnswer("Low potassium changes how nerves and muscles fire. What does that do to movement?", g)).toBe(false);
    expect(leaksAnswer("", g)).toBe(false);
  });
  it("guards a numeric key", () => {
    expect(leaksAnswer("You get 42 mL.", { guard: ["42"] })).toBe(true);
    expect(leaksAnswer("Divide the dose by the strength first.", { guard: ["42"] })).toBe(false);
  });
  it("has a safe hint for every level", () => {
    for (const l of [1, 2, 3, 7]) expect(leaksAnswer(safeHint(l), g)).toBe(false);
  });
});

describe("reply text", () => {
  it("is plain sentences even when a model adds markdown", async () => {
    const { plainReply } = await import("../src/tutor-core.js");
    expect(plainReply("**Hint:** think `K+` first\n\n\n\n- then compare\n# Heading\nPotassium > 5 is high")).toBe("Hint: think K+ first\n\nthen compare\nHeading\nPotassium > 5 is high");
    expect(plainReply(null)).toBe("");
  });
});
