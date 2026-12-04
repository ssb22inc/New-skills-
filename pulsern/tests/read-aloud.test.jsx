/* Read aloud: what is spoken, when, and by which voice.
   ------------------------------------------------------------------
   - The question's script is the item on screen, in reading order, and
     never depends on the answer (listening must not give it away).
   - The explanation is a separate script, only built after answering.
   - The server voice is signed-in only, cached privately, and paid for once
     per passage; without a key it says so and that part is shown on screen.
   - Readiness exams have no read aloud. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import React from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { questionSegments, feedbackSegments, caseIntroSegments, caseStepSegments, cardSegments, speakable, scriptFor, validResult, partOf, PART_MAX, questionFeedbackSegments, caseFeedbackSegments, itemParts, voiceable, hasSpeakablePassage } from "../src/read-aloud-script.js";
import { ReadAloudBar, ra, RATES, loadPrefs, makeVoiceClient, URL_TTL_MS, shouldAutoRead, planReading, readingMs, NOTES, createWarmCache, speechChunks, VOICE } from "../src/read-aloud.jsx";
import { unspeakableItems } from "../ops/audit-speakable.mjs";
import { speak, speechKey, validRequest, canonicalRef, voiceCheck, clinicalUnits, quotaDay, QUOTA_TZ, SPEAK_MAX, QUEUE_ENTRY_MAX, BUCKET, TTS, MARIN_TTS, SIGNED_SECONDS, LIMITS, REJECTION_DAYS, CLAIM_WAIT, CLAIM_LEASE_MS, PASSAGE_WAIT, PASSAGE_LEASE_MS, PASSAGE_WORK_MS, CALL, claimPassage, releasePassage } from "../api/_speak.js";
import { QA_VERSION } from "../ops/narrate-lib.mjs";
import { drainQueue, pruneUsage, prewarmBank, itemPassages, verdictPassages, runJob, MAX_ATTEMPTS, CLAIM_PRUNE, queueLegacyMarin } from "../ops/read-aloud-worker.mjs";
import { passagePaths, CHECK_VERSION, checkFailure, readRecord, STORAGE_RETRY, providerCode, makeChecked, reserveSpeechCost } from "../api/_speak.js";

const MC = { id: 1, type: "mc", stem: "A client on furosemide reports leg cramps. Which value is the priority?", options: ["Sodium 138 mEq/L", "Potassium 2.9 mEq/L", "Glucose 110 mg/dL", "Calcium 9.2 mg/dL"], answer: 1, rationale: "Hypokalemia is the priority." };

describe("question script", () => {
  it("reads the stem, how to answer, then each choice as the screen shows it", () => {
    const segs = questionSegments(MC);
    expect(segs.map((s) => s.id)).toEqual(["stem", "instruction", "opt0", "opt1", "opt2", "opt3"]);
    expect(segs[1].text).toBe("Choose one answer.");
    expect(segs[3].text).toBe("Potassium 2.9 milliequivalents per liter.");
  });

  it("never depends on the answer or reads the rationale", () => {
    const a = questionSegments(MC), b = questionSegments({ ...MC, answer: 3, rationale: "Something else entirely." });
    expect(b).toEqual(a);
    expect(JSON.stringify(a)).not.toMatch(/Hypokalemia is the priority|rationale|correct/i);
  });

  it("says each item type the way it is answered", () => {
    expect(questionSegments({ ...MC, type: "sata", answer: [1] })[1].text).toBe("Select all that apply.");
    expect(questionSegments({ ...MC, type: "order", answer: [0, 1, 2, 3] })[1].text).toBe("Put these in the correct order.");
    const matrix = questionSegments({ type: "matrix", stem: "Classify each finding.", extra: { rows: ["Crackles", "Clear lungs"], columns: ["Expected", "Unexpected"] } }, { rows: ["Crackles", "Clear lungs"], columns: ["Expected", "Unexpected"] });
    expect(matrix.map((s) => s.id)).toEqual(["stem", "instruction", "row0", "row1"]);
    expect(matrix[1].text).toBe("For each row, choose: Expected, or Unexpected.");
    const cloze = questionSegments({ type: "cloze", stem: "The client is at risk for {0} due to {1}." }, { dropdowns: [["bleeding", "clotting"], ["warfarin", "insulin"]] });
    expect(cloze[0].text).toBe("The client is at risk for blank 1 due to blank 2 .");
    expect(cloze[1]).toEqual({ id: "gap0", text: "Blank 1: bleeding, or clotting." });
    const bow = questionSegments({ type: "bowtie", stem: "Complete the diagram." }, { actions: ["Give oxygen", "Raise the head"], conditions: ["Pneumonia"], parameters: ["SpO2"] });
    expect(bow.map((s) => s.id)).toEqual(["stem", "bt-actions", "bt-condition", "bt-parameters"]);
    expect(bow[3].text).toBe("Parameters to monitor. Pick two. S P O 2.");
    const calc = questionSegments({ type: "calc", stem: "Calculate the rate." }, { unit: "mL/hr" });
    expect(calc[1].text).toBe("Enter a number. Answer in milliliters per hour.");
    const hl = questionSegments({ type: "highlight", stem: "Highlight the risks." }, { tokens: ["Gave away belongings", "Sleeps 8 hours"] });
    expect(hl.map((s) => s.id)).toEqual(["stem", "instruction", "tok0", "tok1"]);
  });

  it("says the instruction once, as its own short part when the stem ends with it", () => {
    const segs = questionSegments({ type: "sata", stem: "Which findings need follow-up? Select all that apply.", options: ["Glucose 38 mg/dL", "Temp 36.8 °C"] });
    expect(segs.map((s) => [s.id, s.text])).toEqual([["stem", "Which findings need follow-up?"], ["instruction", "Select all that apply."], ["opt0", "Glucose 38 milligrams per deciliter."], ["opt1", "Temp 36.8 degrees Celsius."]]);
    // an instruction inside the stem is left where it is, and not said twice
    expect(questionSegments({ type: "sata", stem: "Select all that apply: which findings?", options: ["A", "B"] }).map((s) => s.id)).toEqual(["stem", "opt0", "opt1"]);
    expect(speakable("Newborn Screening · First Visit")).toBe("Newborn Screening. First Visit"); // a title separator, not multiplication
    expect(voiceable(speakable("Newborn Screening · First Visit"))).toBe(true);
    const quoted = questionSegments({ type: "mc", stem: "Which response is best?", options: ["\"Tell me more.\"", "(Stay with the client.)", "Call the provider"] });
    expect(quoted.slice(2).map((s) => s.text)).toEqual(["\"Tell me more.\"", "(Stay with the client.)", "Call the provider."]);
  });

  it("reads exhibits after the stem", () => {
    const segs = questionSegments({ ...MC, extra: { exhibit: [{ label: "Vital signs", content: "BP 88/50 mm Hg" }] } }, { ...MC, exhibit: [{ label: "Vital signs", content: "BP 88/50 mm Hg" }] });
    expect(segs[1]).toEqual({ id: "exhibit0", text: "Vital signs. BP 88/50 millimeters of mercury" });
  });

  it("speaks only the signs with one meaning, and never guesses at the rest", () => {
    // one meaning: said in words
    const sc = speakable("Dose = 0.1 mg/kg × 70 kg = 7 mg");
    expect(sc).toBe("Dose equals 0.1 milligrams per kilogram times 70 kg equals 7 mg");
    expect(voiceable(sc)).toBe(true);
    expect(speakable("5 * 2 = 10")).toBe("5 times 2 equals 10");
    expect(speakable("A 3 × 4 cm wound")).toBe("A 3 times 4 cm wound");
    // a middle dot, or an x between numbers, could be multiplication: never voiced, never turned into a pause
    for (const t of ["Calculate 0.1 mg/kg · 70 kg.", "Dose = 0.1 mg/kg · 70 kg = 7 mg", "Temperature example: 36.8 °C · 98.2 °F",
      "Dose = 2 mg/mL · volume in mL", "Dose = 2 mg/mL · Volume", "2 mg/mL · Volume in mL", "Give 2 mg/mL · volume",
      "Calculate MAP using (SBP + 2 · DBP) / 3.", "0.5 – 2.0 ng/mL · hold dose if pulse < 60/min",
      "HR 110 · RR 24, MAP = 65", "pH 7.35–7.45 · PaCO₂ 35–45", "A 3 x 4 cm wound", "2x3"]) {
      expect(speakable(t)).toContain(/x/i.test(t) && !/[·]/.test(t) ? "x" : "·"); // the sign is kept as written
      expect(voiceable(speakable(t)), t).toBe(false);
    }
    expect(voiceable(speakable("Take 2x daily"))).toBe(true);
    const titled = { id: 6, title: "Digoxin Toxicity · Elderly Client", intro: "Margaret is admitted.", vitals: [], labs: [], note: "", steps: [] };
    expect(hasSpeakablePassage("case", titled)).toBe(true);
    expect(caseIntroSegments(titled)[0].text).toBe("Digoxin Toxicity. Elderly Client.");
    expect(hasSpeakablePassage("card", { id: 1, front: "2 · DBP", back: "2 · DBP" })).toBe(false);
    expect(unspeakableItems("card", [
      { id: 10, front: "Name the sign.", back: "A widened pulse pressure." },
      { id: 11, front: "2 · DBP", back: "2 · DBP" },
    ]).map((r) => r.id)).toEqual([11]);
    // the check accepts the same calculation however it is written, and nothing else
    expect(voiceCheck(sc, "Dose = 0.1 mg/kg × 70 kg = 7 mg").pass).toBe(true);
    expect(voiceCheck(sc, "Dose = 0.1 mg/kg x 70 kg = 7 mg").pass).toBe(true);
    expect(voiceCheck(sc, "Dose equals 0.1 mg/kg, 70 kg equals 7 mg").pass).toBe(false); // the multiplication dropped
    expect(voiceCheck(sc, "Dose = 0.1 mg/kg plus 70 kg = 7 mg").pass).toBe(false);
    expect(voiceCheck(sc, "Dose = 0.1 mg/kg x 70 kg = 70 mg").pass).toBe(false);
  });

  it("queues only the parts that can be voiced when a voiceable part is asked for", async () => {
    const row = { ...ROW, id: 8, stem: "What is the dose?", options: ["0.1 mg/kg · 70 kg", "0.2 mg/kg · 70 kg", "0.3 mg/kg · 70 kg"], rationale: "Use the ordered dose." };
    const readItem = async () => row;
    const { storage, files } = fakeStorage();
    const stem = questionSegments(row).find((x) => x.id === "stem");
    const r = await speak({ ...base({ apiKey: "", readItem, ref: { kind: "question", id: 8, part: "question" }, seg: stem.id, text: stem.text }), storage });
    expect(r.status).toBe(202);
    const queued = [...files.keys()].filter((k) => k.startsWith("queue/")).map((k) => JSON.parse(files.get(k).toString()).text);
    expect(queued).toContain(stem.text);
    expect(queued.every((t) => voiceable(t))).toBe(true);
    expect(queued.some((t) => t.includes("·"))).toBe(false);
  });

  it("the voice job drops an unvoiceable queue entry without paying or counting it as a refusal", async () => {
    const { storage, files } = fakeStorage();
    for (const [i, text] of ["0.1 milligrams per kilogram · 70 kg.", "0.2 milligrams per kilogram · 70 kg.", "0.3 milligrams per kilogram · 70 kg."].entries()) {
      files.set(passagePaths(text).queue, Buffer.from(JSON.stringify({ text, voice: "Joanna", ref: { kind: "question", id: 8, part: "question" }, seg: `opt${i}` })));
    }
    const f = fakeOpenAI();
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: f, log: () => {} });
    expect(f).not.toHaveBeenCalled();
    expect(r.service).toBeFalsy();
    expect(r.errors).toEqual([]);
    expect(r.skipped).toBe(3);
    expect([...files.keys()].filter((k) => k.startsWith("queue/"))).toEqual([]);
  });

  it("an unsure part is shown, never voiced, queued or paid for", async () => {
    const row = { ...ROW, id: 7, rationale: "Dose: 0.1 mg/kg · 70 kg." };
    const parts = itemParts("question", row);
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.every((x) => voiceable(x.text))).toBe(true);
    expect(parts.some((x) => x.text.includes("·"))).toBe(false); // the explanation is left out
    const fb = questionFeedbackSegments(row, { correct: false, points: 0, max: 1 });
    const rat = fb.find((x) => !voiceable(x.text));
    expect(rat).toBeTruthy();
    const { storage, files } = fakeStorage();
    const f = fakeOpenAI();
    const readItem = async () => row;
    const r = await speak({ ...base({ readItem, ref: { kind: "question", id: 7, part: "feedback", result: { correct: false, points: 0, max: 1 } }, seg: rat.id, text: rat.text }), storage, fetchImpl: f });
    expect(r.status).toBe(422);
    expect(f).not.toHaveBeenCalled();
    expect([...files.keys()].filter((k) => k.startsWith("usage/") || k.startsWith("queue"))).toEqual([]);
  });

  it("accepts a correct reading however the transcriber writes it, and still rejects a changed one (from the voice job's failure log)", () => {
    // [as written, a correct transcript, a wrong transcript]
    const cases = [
      ["Give a dose of heparin 3,500 units.", "Give a dose of heparin 3500 units.", "Give a dose of heparin 35,000 units."],
      ["The nurse must deliver 1,500 drops.", "The nurse must deliver 1500 drops.", "The nurse must deliver 150 drops."],
      ["Check creatinine/eGFR and potassium.", "Check creatinine slash eGFR and potassium.", "Check creatinine eGFR and potassium."],
      ["Use the PHQ-2/PHQ-9 screens.", "Use the PHQ-2/PHQ-9 screens.", "Use the PHQ-2 PHQ-9 screens."],
      ["BMI 85th–94th percentile for age.", "BMI 85th to 94th percentile for age.", "BMI 85th to 95th percentile for age."],
      ["Caring for a postoperative client.", "Caring for a post-operative client.", "Caring for a preoperative client."],
      ["This may result in a sub therapeutic dose.", "This may result in a subtherapeutic dose.", "This may result in a supratherapeutic dose."],
      ["Respirations 12 breaths/min.", "Respirations 12 breaths per minute.", "Respirations 12 breaths per hour."],
      ["Blame and guilt, drop-down 1.", "Blame and guilt, dropdown 1.", "Blame and guilt, drop 1."],
    ];
    for (const [written, right, wrong] of cases) {
      const script = speakable(written);
      expect(voiceCheck(script, right).pass, `${written} / ${right}`).toBe(true);
      expect(voiceCheck(script, wrong).pass, `${written} / ${wrong}`).toBe(false);
    }
    // two numbers with a slash are never reworded (a pain score right after "pain" or "rated" is said by the script, see below): an Apgar pair and a date stay as written
    for (const t of ["Apgar scores at 1 and 5 minutes: 7/9.", "The client reports abdominal pain since 7/10.",
      "Compare heart rates on 7/10 and 7/11.", "Pain began 7/10/2026.", "Pain at 7/10 visit.", "Pain rated 7/10/2026."]) {
      expect(speakable(t), t).toBe(t);
      expect(voiceCheck(speakable(t), t).pass, t).toBe(true);
      expect(voiceCheck(speakable(t), t.replace(/(\d+)\/(\d+)/, "$1 out of $2")).pass, t).toBe(false);
    }
    // "per" only after a whole number and a known unit: a lab name with a digit in it is not a rate
    expect(speakable("Check HbA1c/eAG.")).toBe("Check HbA1c slash eAG.");
    expect(voiceCheck(speakable("Check HbA1c/eAG."), "Check HbA1c per eAG.").pass).toBe(false);
    expect(speakable("Infuse 5 units/hr.")).toBe("Infuse 5 units per hour.");
    // a rate matches however it is spelled: units in full or short, the number in words or digits, "/" or "slash"
    for (const [written, heard] of [["Give 5 milligrams/minute.", "Give 5 mg/minute."], ["Give 5 mg/min.", "Give five milligrams per minute."],
      ["Respirations 12 breaths/min.", "Respirations twelve breaths/min."], ["Respirations 12 breaths/min.", "Respirations twelve breaths slash min."]]) {
      expect(voiceCheck(speakable(written), heard).pass, `${written} / ${heard}`).toBe(true);
    }
    // and a changed value, unit or time still fails
    for (const [written, heard] of [["Respirations 12 breaths/min.", "Respirations twenty-one breaths/min."], ["Respirations 12 breaths/min.", "Respirations twelve breaths per hour."], ["Give 5 mg/min.", "Give 5 mcg/min."]]) {
      expect(voiceCheck(speakable(written), heard).pass, `${written} / ${heard}`).toBe(false);
    }
    // only the number before a rate is read from words: the rest of the passage is untouched ("35-45" keeps its range)
    expect(voiceCheck(speakable("Range 35-45 mm Hg."), "Range 35 to 45 millimeters of mercury.").pass).toBe(true);
    // a slash is said in words, so the voice never has to guess at it
    expect(speakable("Check creatinine/eGFR.")).toBe("Check creatinine slash eGFR.");
    expect(speakable("Respirations 12 breaths/min.")).toBe("Respirations 12 breaths per minute.");
    expect(speakable("Take it daily and/or as needed.")).toBe("Take it daily and or as needed.");
    expect(speakable("BMI 85th–94th percentile.")).toBe("BMI 85th to 94th percentile.");
    // only the closed list of compounds folds: "a febrile" is not "afebrile", "re-signed" is not "resigned"
    expect(voiceCheck("The client is afebrile.", "The client is a febrile.").pass).toBe(false);
    expect(voiceCheck("The form was re-signed.", "The form was resigned.").pass).toBe(false);
  });

  it("accepts the second round of spellings from the failure log, and still rejects a changed word", () => {
    const pass = [
      ["UAPs may perform non-clinical routine tasks.", "UAPs may perform nonclinical routine tasks."],
      ["Returned from post anesthesia care.", "Returned from postanesthesia care."],
      ["The most evidence-based non pharmacological intervention.", "The most evidence-based nonpharmacological intervention."],
      ["It can be safely re administered at a slower rate.", "It can be safely readministered at a slower rate."],
      ["Flag for provider co-signature within 24 hours.", "Flag for provider cosignature within 24 hours."],
      ["This is a read-back requirement.", "This is a readback requirement."],
      ["Required for health care workers.", "Required for healthcare workers."],
      ["25,000 units ÷ 500 mL", "25,000 units divided by 500 mL"],
      ["Metoprolol succinate is a beta-1 selective blocker.", "Metoprolol succinate is a beta1 selective blocker."],
      ["Clonidine is an alpha 2 agonist.", "Clonidine is an alpha-2 agonist."],
      ["Read post-operative instructions to the client.", "Read postoperative instructions to the client."], // a rejected pair never uses up the next word
      ["Pre post-operative check.", "Pre postoperative check."],
      ["Which receptor does metoprolol block? Beta-1.", "Which receptor does metoprolol block? Beta1."], // at the end of a sentence
      ["The receptor (beta 1) is blocked.", "The receptor (beta1) is blocked."],
      ["Hyperkalemia causes peaked T-waves.", "Hyperkalemia causes peaked T waves."],
      ["Hyperkalemia causes peaked T waves.", "Hyperkalemia causes peaked T Waves."],
      ["Hyperkalemia causes peaked T-waves.", "Hyperkalemia causes peaked t-Waves."],
      ["Look for a U wave.", "Look for a U-Wave."],
      ["ANC 320 cells/mm³.", "ANC 320 cells per cubic millimeter."],
      ["ANC 320 cells/mm³.", "ANC 320 cells/mm³."],
      ["ANC 320 cells/mm³.", "ANC 320 cells/mm3."],
      ["ANC 320 cells/mm³.", "ANC 320 cells per mm³."],
      ["ANC 320 cells/mm³", "ANC 320 cells/mm³"],
      ["A wound 3–4 cm (1.5 inches) wide.", "A wound 3 to 4 centimeters (1.5 inches) wide."],
      ["Metoprolol 25 mg PO daily.", "Metoprolol 25 mg by mouth daily."],
    ];
    for (const [w, h] of pass) expect(voiceCheck(speakable(w), h).pass, `${w} / ${h}`).toBe(true);
    const fail = [
      ["The form was re-signed.", "The form was resigned."], // only listed compounds join
      ["The nurse reviews the pre-sent medication list.", "The nurse reviews the present medication list."],
      ["The client is afebrile.", "The client is a febrile."],
      ["Metoprolol succinate is a beta-1 selective blocker.", "Metoprolol succinate is a beta2 selective blocker."],
      ["Which receptor does metoprolol block? Beta-1.", "Which receptor does metoprolol block? Beta2."],
      ["Give beta 1.5 units.", "Give beta1.5 units."], // a decimal is not a subtype
      // a sign is never a separator
      ["Potassium delta -1 milliequivalents per liter.", "Potassium delta 1 milliequivalents per liter."],
      ["Change beta -1 from baseline.", "Change beta 1 from baseline."],
      ["Metoprolol 25 mg PO daily.", "Metoprolol 25 mg IV daily."],
      ["Returned from post anesthesia care.", "Returned from preanesthesia care."],
      ["ANC 320 cells/mm³.", "ANC 230 cells per cubic millimeter."],
      ["ANC 320 cells/mm³.", "ANC 320 cells/mm²."],
      // an abbreviation that is also a word must be heard as its letters, never as the word
      ["Move the client to the O.R.", "Move the client to the or."],
      ["Hyperkalemia causes peaked T waves.", "Hyperkalemia causes peaked P waves."],
      ["Time and notation T.O. provider name.", "Time and notation to provider name."],
    ];
    for (const [w, h] of fail) expect(voiceCheck(speakable(w), h).pass, `${w} / ${h}`).toBe(false);
  });

  it("accepts the third round of spellings from the failure log, and still rejects a changed value", () => {
    const pass = [
      ["Heart rate is below 60/min in this client.", "Heart rate is below 60 per minute in this client."],
      ["Respiratory rate of 6/min and shallow.", "Respiratory rate of 6/minute and shallow."],
      ["Digoxin level 0.5–2.0 ng/mL.", "Digoxin level 0.5 to 2.0 nanograms per milliliter."],
      ["Divide by 300 min equals 9000.", "Divide by 300 minutes equals 9000."],
      ["Report a 6 lb weight loss.", "Report a 6 pound weight loss."],
      ["The drop factor is 15 gtt/mL.", "The drop factor is 15 drops per mL."],
      ["pH below 7.35 and CO₂ is high.", "pH below 7.35 and CO2 is high."],
      ["Observe for 30 min after administration.", "Observe for thirty min after administration."],
      ["Report a 6 lb weight loss.", "Report a six lb weight loss."],
      ["The drop factor is 15 gtt/mL.", "The drop factor is fifteen gtt per mL."],
      ["Unless specifically required (e.g., during feeding).", "Unless specifically required (eg, during feeding)."],
      ["Unless specifically required, e.g. during feeding.", "Unless specifically required, for example during feeding."],
      ["Give it with food, i.e. at meals.", "Give it with food, that is at meals."],
      ["Give it with food (i.e., at meals).", "Give it with food (i.e., at meals)."],
      ["Option 0 uses non therapeutic phrases.", "Option 0 uses nontherapeutic phrases."],
      ["Before re checking the level.", "Before rechecking the level."],
      ["The nurse reviews the 0700 hand off report.", "The nurse reviews the 0700 handoff report."],
      ["Late decelerations reflect utero-placental insufficiency.", "Late decelerations reflect uteroplacental insufficiency."],
      ["Take it PO daily.", "Take it orally daily."],
      // the number in words, the unit in full or short
      ["Observe for 30 minutes after administration.", "Observe for thirty minutes after administration."],
      ["Divide by 300 min.", "Divide by three hundred minutes."],
      ["Report a 6 lb weight loss.", "Report a six pound weight loss."],
      ["Report 6 pounds lost.", "Report six pounds lost."],
      ["Give 15 drops.", "Give fifteen drops."],
      ["The drop factor is 15 gtt/mL.", "The drop factor is fifteen drops per mL."],
    ];
    for (const [w, h] of pass) expect(voiceCheck(speakable(w), h).pass, `${w} / ${h}`).toBe(true);
    const fail = [
      ["Heart rate is below 60/min in this client.", "Heart rate is below 16 per minute in this client."],
      ["Heart rate is below 60/min in this client.", "Heart rate is below 60 per hour in this client."],
      ["Report a 6 lb weight loss.", "Report a 6 kg weight loss."],
      ["Observe for 30 minutes after administration.", "Observe for thirteen minutes after administration."],
      ["Give 15 drops.", "Give fifty drops."],
      ["A client with a stage III pressure injury.", "A client with a stage 2 pressure injury."],
      // a Roman numeral is never read as a number: here IV is intravenous
      ["At this stage IV antibiotics are indicated.", "At this stage four antibiotics are indicated."],
      ["Observe for 30 min after administration.", "Observe for thirteen min after administration."],
      ["pH below 7.35 and CO₂ is high.", "pH below 7.35 and CO is high."],
      ["Apgar 7/9 at five minutes.", "Apgar 7 out of 9 at five minutes."], // two numbers with a slash are never reworded by the check
      ["Digoxin level 2.0 ng/mL.", "Digoxin level 2.0 micrograms per milliliter."],
      ["The nurse assesses a client with IE for embolic complications.", "The nurse assesses a client with that is for embolic complications."], // IE is infective endocarditis
      ["A client with IE.", "A client with i.e."],
    ];
    for (const [w, h] of fail) expect(voiceCheck(speakable(w), h).pass, `${w} / ${h}`).toBe(false);
    expect(speakable("Heart rate 118/min.")).toBe("Heart rate 118 per minute.");
  });

  it("accepts the fourth round of spellings from the failure log, and still rejects a changed value", () => {
    const pass = [
      ["Divide 250 mL by 1.5 hr.", "Divide 250 mL by 1.5 hours."],
      ["Apply oxygen by mask at 15 L/min.", "Apply oxygen by mask at 15 liters per minute."],
      ["A lead level of 118 mcg/dL.", "A lead level of 118 mcg per deciliter."],
      ["Nausea, vomiting or distension.", "Nausea, vomiting or distention."],
      ["Small serosanguineous drainage.", "Small serosanguinous drainage."],
      ["Provide a non-judgmental, supportive presence.", "Provide a nonjudgmental, supportive presence."],
      ["Prevent re-contamination during transfer.", "Prevent recontamination during transfer."],
      ["Performing a time-out before the procedure.", "Performing a timeout before the procedure."],
      ["Within the time frame defined by policy.", "Within the timeframe defined by policy."],
      ["Only 325 mg, an under dose.", "Only 325 mg, an underdose."],
      ["Recommended as a standalone safety measure.", "Recommended as a stand-alone safety measure."],
      ["A transparent semi-permeable dressing.", "A transparent semipermeable dressing."],
      ["Requires immediate follow-up.", "Requires immediate followup."],
      // said with "in", heard with "in"
      ["Heparin 25,000 units/500 mL.", "Heparin 25,000 units in 500 mL."],
      ["Dopamine 400 mg/250 mL D5W.", "Dopamine 400 mg in 250 mL D5W."],
    ];
    for (const [w, h] of pass) expect(voiceCheck(speakable(w), h).pass, `${w} / ${h}`).toBe(true);
    const fail = [
      ["Divide 250 mL by 1.5 hr.", "Divide 250 mL by 15 hours."],
      ["Divide 250 mL by 1.5 hr.", "Divide 250 mL by 1.5 minutes."],
      ["Apply oxygen by mask at 15 L/min.", "Apply oxygen by mask at 50 liters per minute."],
      ["Apply oxygen at 2 L.", "Apply oxygen at 2 mL."],
      ["A lead level of 118 mcg/dL.", "A lead level of 118 mg per deciliter."],
      ["Dopamine 400 mg/250 mL D5W.", "Dopamine 400 mg in 500 mL D5W."],
      ["Dopamine 400 mg/250 mL D5W.", "Dopamine 400 mg per 250 mL D5W."], // the script says "in": another word is not it
      ["Small serosanguineous drainage.", "Small sanguineous drainage."],
      ["Only 325 mg, an under dose.", "Only 325 mg, an overdose."],
      ["Recommended as a standalone safety measure.", "Recommended as a stand safety measure."],
      ["Before the sub-therapeutic dose.", "Before the supratherapeutic dose."],
    ];
    for (const [w, h] of fail) expect(voiceCheck(speakable(w), h).pass, `${w} / ${h}`).toBe(false);
    // two numbers with a slash, or an amount per weight or per time, are not a volume
    expect(speakable("Pain 5/10; 2 mg/kg; 1,200 units/hr; 2 mg/mL; 400 mg/250 mL")).toBe("Pain 5 out of 10; 2 milligrams per kilogram; 1,200 units per hour; 2 mg per mL; 400 mg in 250 mL");
    expect(speakable("1500 mg/250 mL")).toBe("1500 mg in 250 mL");
  });

  it("accepts the fifth round from the failure log, and still rejects a skipped or changed word", () => {
    const pass = [
      ["Stage of grief (Kübler-Ross) and denial.", "Stage of grief, Kubler-Ross, and denial."],
      ["Suspect Guillain-Barré syndrome.", "Suspect Guillain-Barre syndrome."],
      ["Ménière's disease causes vertigo.", "Meniere's disease causes vertigo."],
      ["Baseline HIV 4th generation antigen test.", "Baseline HIV fourth generation antigen test."],
      ["Prothrombin time 52 sec, reference 11.", "Prothrombin time 52 seconds, reference 11."],
      ["eGFR 45 mL/min/1.73 m² today.", "eGFR 45 mL per minute per 1.73 square meters today."],
      ["eGFR 45 mL/min/1.73 m² today.", "eGFR 45 mL per minute per 1.73 m² today."],
      ["Pain rated 7/10 and rising.", "Pain rated 7 out of 10 and rising."],
      ["She rates her pain 4/10.", "She rates her pain 4 out of 10."],
      ["Give 25 mg PO daily.", "Give 25 mg by mouth daily."],
      ["Intervention required (Row 3 — Indicated).", "Intervention required, row 3, indicated."],
      ["Answer in tablet(s).", "Answer in tablets."],
      ["Titrate by 2 mcg/hr.", "Titrate by 2 mcg per hour."],
      ["Increase the dose in mcg/hr.", "Increase the dose in mcg per hour."],
      ["A 500 to 1000 calorie/day deficit.", "A 500 to 1000 calorie per day deficit."],
      ["A routine non-complex task.", "A routine noncomplex task."],
      ["Suggests a febrile non-hemolytic reaction.", "Suggests a febrile nonhemolytic reaction."],
      ["For a client post operatively.", "For a client postoperatively."],
    ];
    for (const [w, h] of pass) expect(voiceCheck(speakable(w), h).pass, `${w} / ${h}`).toBe(true);
    const fail = [
      ["Intervention required (Row 3 — Indicated).", "Intervention required."], // a skipped aside is still a skipped word
      ["Intervention required (Row 3 — Indicated).", "Intervention required, row 3, contraindicated."],
      ["Pain rated 7/10 and rising.", "Pain rated 1 out of 10 and rising."],
      ["Pain rated 7/10 and rising.", "Pain rated 7 out of 100 and rising."],
      ["Give 25 mg PO daily.", "Give 25 mg IV daily."],
      ["Give 25 mg PO daily.", "Give 25 mg daily."],
      ["Baseline HIV 4th generation antigen test.", "Baseline HIV fifth generation antigen test."],
      ["Prothrombin time 52 sec, reference 11.", "Prothrombin time 52 minutes, reference 11."],
      ["eGFR 45 mL/min/1.73 m² today.", "eGFR 45 mL per minute per 1.37 square meters today."],
      ["Walk 2 m 2 times.", "Walk 2 square meters times."],
      ["Titrate by 2 mcg/hr.", "Titrate by 2 mg per hour."],
      ["Answer in tablet(s).", "Answer in capsules."],
      // an accent is folded only on a letter: a sign's overlay is kept (Sol, PR #168)
      ["A negative test ≠ absence of infection.", "A negative test equals absence of infection."],
      ["A negative test ≠ absence of infection.", "A negative test = absence of infection."],
      // only a closed list of accented names is folded: a mark can be notation (Sol, PR #168)
      ["Use ȳ, not y.", "Use y, not y."],
      ["Measure V̇ at rest.", "Measure V at rest."],
    ];
    for (const [w, h] of fail) expect(voiceCheck(speakable(w), h).pass, `${w} / ${h}`).toBe(false);
  });

  it("reads brackets as a pause, keeping every word in them", () => {
    expect(speakable("Intervention required (Row 3 — Indicated).")).toBe("Intervention required, Row 3 — Indicated.");
    expect(speakable("Give 2,500 units (0.5 mL) now.")).toBe("Give 2,500 units (0.5 mL) now."); // not an answer-key label: left as written
    expect(speakable("(Option 1) Pap smear yearly.")).toBe("Option 1, Pap smear yearly.");
    expect(speakable("Incorrect (0): allergies (e.g., cetirizine) do not.")).toBe("Incorrect (0): allergies, e.g., cetirizine, do not."); // after a capitalised word a group stays
    expect(speakable("Answer in tablet(s).")).toBe("Answer in tablets.");
    expect(speakable("(Stay with the client.)")).toBe("(Stay with the client.)"); // a part wholly in brackets is left as it is
    // brackets that group arithmetic stay: without them it is another sum (Sol, PR #168)
    for (const t of ["Calculate the anion gap: 140 - (104 + 24).", "(104 + 24) - 140", "Anion gap equals 140 minus (104 plus 24).", "Divide by (2 x 3).", "Total 2 (3)", "MAP = (SBP + 2 × DBP) ÷ 3"]) {
      expect(speakable(t), t).toContain("(");
    }
    expect(speakable("Calculate the anion gap: 140 - (104 + 24).")).toBe("Calculate the anion gap: 140 - (104 + 24).");
    // factors side by side multiply: a group touching another group, a word or a number keeps its brackets (Sol, PR #168)
    expect(speakable("Calculate (2 mg/kg)(70 kg).")).toBe("Calculate (2 milligrams per kilogram)(70 kg).");
    expect(speakable("Use (D/H)Q.")).toBe("Use (D slash H)Q.");
    expect(speakable("Use (D/H) × Q.")).toBe("Use (D slash H) times Q.");
    // per body surface area only after a unit; a fraction of a square meter stays as written (Sol, PR #168)
    expect(speakable("eGFR 45 mL/min/1.73 m².")).toBe("eGFR 45 mL per minute per 1.73 square meters.");
    expect(speakable("Give 100 mg/1.73 m2 daily.")).toBe("Give 100 mg per 1.73 square meters daily.");
    for (const t of ["A child's body surface area is 3/4 m².", "BSA 1/2 m2.", "Area 0.5/1.73 m²."]) expect(speakable(t), t).toBe(t);
    expect(speakable("Calculate (2 mg/kg) (70 kg).")).toBe("Calculate (2 milligrams per kilogram) (70 kg).");
    // a passage with any sign of a formula keeps every bracket as written (Sol, PR #168)
    expect(speakable("VO2 = CO (CaO2-CvO2).")).toBe("VO2 equals CO (CaO2-CvO2).");
    // only a plain label after a lowercase word is an aside: subscripted or letter-only formulas keep their brackets (Sol, PR #168)
    expect(speakable("Oxygen use is CO (CaO₂-CvO₂).")).toBe("Oxygen use is CO (CaO₂-CvO₂).");
    expect(speakable("Stroke work is HR (EDV-ESV).")).toBe("Stroke work is HR (EDV-ESV).");
    // only answer-key labels and e.g./i.e. asides: named factors side by side can be a product (Sol, PR #168)
    expect(speakable("For minute ventilation, use tidal volume (respiratory rate).")).toBe("For minute ventilation, use tidal volume (respiratory rate).");
    expect(speakable("Hand hygiene (dropdown 0, option 0) is first.")).toBe("Hand hygiene, dropdown 0, option 0, is first.");
    expect(speakable("Regardless (index 0 of dropdown 1) violates policy.")).toBe("Regardless, index 0 of dropdown 1, violates policy.");
    expect(speakable("Placement (row 2, Indicated). Next.")).toBe("Placement, row 2, Indicated. Next.");
    for (const t of ["Lab (MRSA) result.", "Weight (kg) today.", "Rate (per hour) today.", "Use (option) here."]) expect(speakable(t), t).toBe(t);
    expect(speakable("Output is HR (SV) here.")).toBe("Output is HR (SV) here.");
    expect(speakable("Use the ratio (a-b) now.")).toBe("Use the ratio (a-b) now.");
    for (const t of ["Oxygen use is CO (CaO2-CvO2).", "Use CO (Ca - Cv) here.", "MAP is DBP plus (pulse pressure) today.", "Give (dose) then 2 + 2 (check)."]) expect(speakable(t), t).toContain("(");
    expect(speakable("Use (D/H) (Q).")).toBe("Use (D slash H) (Q).");
    expect(speakable("Give (weight) (dose) now.")).toBe("Give (weight) (dose) now.");
    expect(speakable("Use [D/H] (Q).")).toBe("Use [D slash H] (Q).");
    for (const t of ["Give (2 mg) x (70 kg).", "Give (2 mg) X 70 kg.", "(70 kg) x 2 mg"]) expect(speakable(t), t).toContain("(");
    for (const t of ["Weight(kg) 70", "Dose (mg) = 70", "The rate (per hour) is 5", "Total (5) 3", "Give 2 (3 mL)"]) expect(speakable(t), t).toContain("(");
    // a pain score only after "pain" or "rated"; any other pair of numbers stays as written
    expect(speakable("Pain rated 7/10; BP 120/80; seen 7/10/2026; Apgar 7/9.")).toBe("Pain rated 7 out of 10; BP 120/80; seen 7/10/2026; Apgar 7/9.");
    expect(speakable("Pain 12/10?")).toBe("Pain 12/10?");
    // only after the word "pain": a date after a rate is never a score (Sol, PR #168)
    for (const t of ["Compare heart rates 7/10 and 7/11.", "Heart rate 7/10.", "Respiratory rate 7/10 recheck.", "Rated 7/10 by the charge nurse.", "Rates 5/10 reviewed."]) expect(speakable(t), t).toBe(t);
    expect(speakable("She rates her pain 4/10.")).toBe("She rates her pain 4 out of 10.");
    // "(s)" is a plural only on things counted out; elsewhere it can be seconds, and the passage keeps its brackets
    expect(speakable("Prothrombin time(s): 52 (normal 11).")).toBe("Prothrombin time(s): 52 (normal 11).");
    expect(speakable("Give 2 capsule(s).")).toBe("Give 2 capsules.");
    expect(speakable("Titrate to 75 mg/dL/hr; 1000 calorie/day; HbA1c/eAG.")).toBe("Titrate to 75 milligrams per deciliter per hour; 1000 calorie per day; HbA1c slash eAG.");
  });

  it("reads a calculation's closing line (how to record the answer) as its own short part", () => {
    const parts = (stem) => questionSegments({ type: "calc", stem }, { unit: "mL/hr" }).map((s) => [s.id, s.text]);
    expect(parts("Calculate the infusion rate in mL/hr. Record the whole number.")).toEqual([
      ["stem", "Calculate the infusion rate in milliliters per hour."],
      ["instruction", "Record the whole number. Answer in milliliters per hour."],
    ]);
    expect(parts("How many mL per hour? (Record the whole number.)")[1][1]).toBe("Record the whole number. Answer in milliliters per hour.");
    expect(parts("How many mL? Round to the nearest tenth")[1][1]).toBe("Round to the nearest tenth. Answer in milliliters per hour.");
    // a stem that is only the closing line, or a "record" that is not the closing line, stays where it is
    expect(parts("Record the whole number.")).toEqual([["stem", "Record the whole number."], ["instruction", "Enter a number. Answer in milliliters per hour."]]);
    expect(parts("Record the intake. How many mL in total?")[0][1]).toBe("Record the intake. How many mL in total?");
    expect(parts("The nurse records 300 mL. Round up?")[0][1]).toBe("The nurse records 300 mL. Round up?");
    // only a calculation
    expect(questionSegments({ type: "mc", stem: "Which is right? Record the whole number.", options: ["A"] })[0].text).toBe("Which is right? Record the whole number.");
  });

  it("voices a long part in shorter pieces, where the voice is less likely to skip words", () => {
    expect(PART_MAX).toBeLessThanOrEqual(450);
  });

  it("spells out units and dosing shorthand, and nothing else", () => {
    expect(speakable("Give 20 mEq/L q4h PRN; PaCO2 48 mm Hg; K⁺ 6.1 → recheck")).toBe("Give 20 milliequivalents per liter every 4 hours as needed; P A C O 2 48 millimeters of mercury; potassium 6.1, then recheck");
    expect(speakable("Metoprolol 25 mg PO")).toBe("Metoprolol 25 mg by mouth");
    expect(speakable("PO2 and POC testing")).toBe("PO2 and POC testing"); // the route only, as a whole word
    // a subscript or superscript is part of the symbol: oxygen and phosphate are never "by mouth" (Sol, PR #168)
    for (const t of ["PO₂ 60", "PO₄³⁻ level", "HPO₄²⁻", "PO⁻", "pPO", "PO²"]) expect(speakable(t), t).not.toContain("by mouth");
    expect(speakable("Give 25 mg PO daily; (PO) or PO/IV.")).toBe("Give 25 mg by mouth daily; (by mouth) or by mouth slash IV.");
  });
});

describe("explanation, case and card scripts", () => {
  it("reads the result, any correction, then the rationale", () => {
    expect(feedbackSegments({ verdict: "Incorrect", correctOrder: "Rescue, then Alarm", rationale: "RACE." })).toEqual([
      { id: "verdict", text: "Incorrect." }, { id: "correction", text: "The correct order is: Rescue, then Alarm." }, { id: "rationale", text: "Rationale. RACE." },
    ]);
  });

  it("reads a case's chart once and each step without its answer", () => {
    const cs = { title: "Sepsis", intro: "A 70-year-old client.", vitals: [["HR", "118"]], labs: [["Lactate", "4.1 mmol/L"]], note: "Confused." };
    expect(caseIntroSegments(cs).map((s) => s.text)).toEqual(["Sepsis.", "A 70-year-old client.", "Chart: HR 118; Lactate 4.1 millimoles per liter.", "Nurse's note: Confused."]);
    const step = { stem: "Which cue matters most?", options: ["HR", "Lactate"], type: "mc", answer: 1, rationale: "Lactate shows perfusion." };
    expect(JSON.stringify(caseStepSegments(step))).not.toMatch(/perfusion/);
  });

  it("reads a card's answer only after the flip", () => {
    const card = { front: "Antidote for heparin?", back: "Protamine sulfate" };
    expect(cardSegments(card, false)).toEqual([{ id: "card-front", text: "Antidote for heparin?" }]);
    expect(cardSegments(card, true)).toEqual([{ id: "card-back", text: "Answer. Protamine sulfate" }]);
  });
});

describe("the controls", () => {
  const reader = (over = {}) => ({ available: true, status: "idle", source: "ai", prefs: { rate: 1, auto: false }, setPrefs() {}, play() {}, pause() {}, resume() {}, stop() {}, isOn: () => false, ...over });

  it("shows a clear Listen button, speed and auto-read before anything plays", () => {
    const html = renderToStaticMarkup(<ReadAloudBar reader={reader()} label="Listen to the question" />);
    expect(html).toContain("🔊 Listen to the question");
    expect(html).toContain("1×");
    expect(html).toContain("Read each new one");
    expect(html).not.toContain("Stop");
  });

  it("offers pause and stop while reading, labelled as the AI voice", () => {
    const html = renderToStaticMarkup(<ReadAloudBar reader={reader({ status: "playing" })} />);
    expect(html).toContain("⏸ Pause");
    expect(html).toContain("■ Stop");
    expect(html).toContain("AI voice");
  });

  it("says plainly when the voice is being prepared, unavailable, or a part is on screen only", () => {
    expect(renderToStaticMarkup(<ReadAloudBar reader={reader({ status: "preparing" })} />)).toContain(NOTES.preparing);
    expect(renderToStaticMarkup(<ReadAloudBar reader={reader({ status: "unavailable" })} />)).toContain(NOTES.unavailable.replace("'", "&#x27;"));
    expect(renderToStaticMarkup(<ReadAloudBar reader={reader({ status: "playing", silent: true })} />)).toContain(NOTES.silent);
    expect(renderToStaticMarkup(<ReadAloudBar reader={reader({ status: "playing" })} />)).not.toContain("ra-note");
  });

  it("renders nothing for an item with no voice (not in the bank)", () => {
    expect(renderToStaticMarkup(<ReadAloudBar reader={reader({ available: false })} />)).toBe("");
    // the device voice: no "AI voice is being prepared" note while it reads, and a plain note when the device cannot speak
    expect(renderToStaticMarkup(<ReadAloudBar reader={reader({ mode: "device", status: "playing", source: "device" })} />)).not.toContain(NOTES.device.replace("'", "&#x27;"));
    expect(renderToStaticMarkup(<ReadAloudBar reader={reader({ mode: "device", status: "playing", source: "device" })} />)).toContain("Device voice");
    expect(renderToStaticMarkup(<ReadAloudBar reader={reader({ mode: "device", status: "unavailable", note: "nodevice" })} />)).toContain(NOTES.nodevice.replace(/'/g, "&#x27;"));
  });

  it("highlights only the part being read", () => {
    const r = reader({ isOn: (id) => id === "opt1" });
    expect(ra(r, "opt1", "opt")).toBe("opt ra-now");
    expect(ra(r, "opt0", "opt")).toBe("opt");
  });

  it("defaults to normal speed and no auto-read without stored preferences", () => {
    expect(loadPrefs()).toEqual({ rate: 1, auto: false });
    expect(RATES).toEqual([0.8, 1, 1.25]);
  });

  it("plays only checked audio, and shows anything not checked", () => {
    const segs = [{ id: "stem", text: "S." }, { id: "opt0", text: "A." }, { id: "opt1", text: "B." }];
    expect(planReading(segs, [{ url: "u1" }, { url: "u2" }, { url: "u3" }])).toEqual({ kind: "play", note: null, steps: [{ id: "stem", url: "u1" }, { id: "opt0", url: "u2" }, { id: "opt1", url: "u3" }] });
    // one part still being voiced: the ready parts play, that part is shown
    const mixed = planReading(segs, [{ url: "u1" }, { status: 202 }, { url: "u3" }]);
    expect(mixed.note).toBe(null);
    expect(mixed.steps[1]).toEqual({ id: "opt0", silent: true, text: "A.", note: "preparing" });
    expect(mixed.steps[0]).toEqual({ id: "stem", url: "u1" });
    // a sign with two readings, or a failed check, is shown and never spoken
    expect(planReading(segs, [{ url: "u1" }, { status: 422, unvoiceable: true }, { url: "u3" }]).steps[1]).toEqual({ id: "opt0", silent: true, text: "A.", note: "silent" });
    expect(planReading(segs, [{ url: "u1" }, { status: 422 }, { url: "u3" }]).steps[1]).toEqual({ id: "opt0", silent: true, text: "A.", note: "silent" });
    // signed out, offline, or over the limit: that part is shown, the ready parts still play
    for (const status of [0, 401, 429, 503, 400]) {
      const plan = planReading(segs, [{ url: "u1" }, { status }, { url: "u3" }]);
      expect(plan.kind).toBe("play");
      expect(plan.steps[0]).toEqual({ id: "stem", url: "u1" });
      expect(plan.steps[1]).toMatchObject({ silent: true, note: "unavailable" });
    }
    expect(planReading(segs, [{ url: "u1" }, { status: 409 }, { url: "u3" }]).steps[1]).toEqual({ id: "opt0", silent: true, text: "A.", note: "silent" });
    expect(planReading(segs, [{ status: 202, after: "tomorrow" }, { status: 202, after: "tomorrow" }, { status: 202, after: "tomorrow" }]).note).toBe("preparing-tomorrow");
    expect(planReading(segs, [{ status: 422 }, { status: 422 }, { status: 422 }]).steps.every((s) => s.silent && !s.url)).toBe(true);
  });

  it("never lets the device voice read a part that could be read two ways", () => {
    const src = readFileSync(new URL("../src/read-aloud.jsx", import.meta.url), "utf8");
    // its definition, the AI voice's Listen tap and later-part fallback, and the device-voice reader
    expect(src.match(/deviceSpeak\(/g)).toHaveLength(4);
    // both readers speak only behind voiceable()
    expect(src.match(/if \(voiceable\(text\)\) \{\s*setSilent\(false\); setSource\("device"\)/g)).toHaveLength(2);
  });

  it("reads with the device voice unless the AI voice is switched on at build time", () => {
    expect(VOICE).toBe("device");
  });

  it("reads the device voice sentence by sentence without splitting a number", () => {
    expect(speechChunks("Potassium 2.9. Give 0.5 mg; ratio 1:2 now!")).toEqual(["Potassium 2.9.", "Give 0.5 mg;", "ratio 1:2 now!"]);
    const long = speechChunks("word ".repeat(120));
    expect(long.length).toBeGreaterThan(1);
    expect(long.every((c) => c.length <= 220)).toBe(true);
    expect(long.join(" ").split(" ").length).toBe(120);
  });

  it("keeps only a few warmed clips, and drops one that finished after it was evicted", () => {
    const revoked = [];
    const cache = createWarmCache({ max: 2, revoke: (objectUrl) => revoked.push(objectUrl) });
    const a = cache.start("a");
    expect(cache.finish("a", a, "blob-a")).toBe("kept");
    const b = cache.start("b");
    expect(cache.finish("b", b, "blob-b")).toBe("kept");
    const c = cache.start("c");
    expect(cache.finish("c", c, "blob-c")).toBe("kept");
    expect(revoked).toEqual(["blob-a"]);
    expect(cache.size()).toBe(2);
    cache.hold("blob-c");
    const d = cache.start("d");
    expect(cache.finish("d", d, "blob-d")).toBe("kept");
    expect(revoked).toContain("blob-b");
    expect(revoked).not.toContain("blob-c");
    const late = cache.start("e");
    cache.start("f");
    expect(cache.finish("e", late, "blob-e")).toBe("stale");
  });

  it("protects only the clip in the player, and warms another after it is released", () => {
    const revoked = [];
    const cache = createWarmCache({ max: 1, revoke: (objectUrl) => revoked.push(objectUrl) });
    const a = cache.start("a");
    expect(cache.finish("a", a, "blob-a")).toBe("kept");
    cache.hold("blob-a");
    expect(cache.start("b")).toBe(0); // the playing clip fills the only slot
    cache.release();
    const b = cache.start("b");
    expect(cache.finish("b", b, "blob-b")).toBe("kept");
    expect(revoked).toContain("blob-a");
    expect(cache.size()).toBe(1);
  });

  it("gives a part shown on screen time to be read", () => {
    expect(readingMs("one two")).toBe(2000);
    expect(readingMs(Array(30).fill("w").join(" "))).toBe(10000);
    expect(readingMs(Array(30).fill("w").join(" "), 1.25)).toBe(8000);
  });

  it("keeps the same element highlighted across the pieces of a long part", () => {
    const r = { isOn: (id) => partOf("rationale~2") === id };
    expect(ra(r, "rationale", "rationale")).toBe("rationale ra-now");
  });
});

/* A fake private bucket: download/upload/sign, recording calls. */
function fakeStorage({ missingBucket = false, failCounters = false, failDownload = () => false } = {}) {
  const files = new Map();
  let bucketExists = !missingBucket;
  const calls = { upload: [], createBucket: [] };
  const bucket = {
    download: async (path) => (failDownload(path) ? { data: null, error: { message: "Internal server error", statusCode: "500" } } : files.has(path) ? { data: { text: async () => files.get(path).toString() }, error: null } : { data: null, error: { message: "Object not found" } }),
    upload: async (path, body, opts = {}) => {
      calls.upload.push(path);
      await Promise.resolve(); // let concurrent requests interleave, as over the network
      if (!bucketExists) return { error: { message: "Bucket not found" } };
      if (failCounters && path.startsWith("usage/")) return { error: { message: "Internal error" } };
      if (opts.upsert === false && files.has(path)) return { error: { message: "The resource already exists", statusCode: "409" } };
      files.set(path, Buffer.isBuffer(body) ? body : Buffer.from(String(body)));
      return { error: null };
    },
    createSignedUrl: async (path, secs) => (files.has(path) ? { data: { signedUrl: `https://signed.example/${path}?ttl=${secs}` }, error: null } : { data: null, error: { message: "Object not found" } }),
    list: async (dir, { limit = 100, offset = 0 } = {}) => {
      await Promise.resolve();
      // like Supabase: listing a bucket that does not exist comes back empty
      if (!bucketExists) return { data: [], error: null };
      if (failCounters && dir.startsWith("usage/")) return { data: null, error: { message: "Internal error" } };
      // like Supabase: the files directly in dir, and each sub-folder once (id null)
      const names = [...new Set([...files.keys()].filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1).split("/")[0]))];
      return { data: names.map((n) => ({ name: n, id: files.has(`${dir}/${n}`) ? n : null })).slice(offset, offset + limit), error: null };
    },
    remove: async (paths) => { for (const p of paths) files.delete(p); return { error: null }; },
  };
  return { calls, files, storage: { from: (b) => { expect(b).toBe(BUCKET); return bucket; }, createBucket: async (name, opts) => { calls.createBucket.push([name, opts]); bucketExists = true; return { error: null }; } } };
}
// Storage retries wait real seconds in production; here they wait 1 ms.
STORAGE_RETRY.ms = [1, 1];
const ROW = { id: 7, type: "mc", stem: "Which value is the priority?", options: ["Potassium 2.9 mEq/L", "Sodium 138 mEq/L"], answer: 0, rationale: "Low potassium risks dysrhythmias." };
const REF = { kind: "question", id: 7, part: "question" };
/* OpenAI fake: speech returns bytes; transcription returns what was "heard"
   (by default exactly what was sent to be spoken). */
function fakeOpenAI(heard = null) {
  let n = 0, said = "";
  return vi.fn(async (url, init) => {
    if (url.endsWith("/audio/speech")) { said = JSON.parse(init.body).input; return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3, n]).buffer }; }
    if (url.endsWith("/audio/transcriptions")) return { ok: true, json: async () => ({ text: heard ? heard[Math.min(n++, heard.length - 1)] : said }) };
    throw new Error(`unexpected ${url}`);
  });
}
/* Most queue and budget tests use one-part items (a flashcard's front), so
   one request is one passage; whole-item queueing has its own tests. */
/* The queue-mechanics fixtures are one-part items: flashcards with a front
   and no back text (a side with no text has nothing to read). Whole-item
   queueing has its own tests with full items. */
const CARDS = { 4: { id: 4, front: "Potassium 2.9 mEq/L.", back: "" }, 5: { id: 5, front: "Sodium 138 mEq/L.", back: "" }, 6: { id: 6, front: "Which value is the priority?", back: "" } };
const readBank = async (kind, id) => (kind === "question" ? (id === ROW.id ? ROW : null) : kind === "card" ? CARDS[id] ?? (id >= 100 ? { id, front: `Card ${id}.`, back: "" } : null) : null);
const CARD = (id, text) => ({ ref: { kind: "card", id, part: "front" }, seg: "card-front", text });
const Q1 = CARD(4, "Potassium 2.9 milliequivalents per liter.");
const Q2 = CARD(5, "Sodium 138 milliequivalents per liter.");
const Q3 = CARD(6, "Which value is the priority?");
const base = (over = {}) => ({ ...Q1, userId: "u1", readItem: readBank, apiKey: "k", ...over });
const speechCalls = (f) => f.mock.calls.filter(([u]) => u.endsWith("/audio/speech")).length;

describe("server voice: only the words of an item the student may read", () => {
  it("refuses a malformed request", async () => {
    expect(validRequest(REF, "opt0", "x".repeat(SPEAK_MAX + 1))).toBe(false);
    expect(validRequest({ kind: "exam", id: 1, part: "question" }, "stem", "Hi.")).toBe(false);
    expect(validRequest({ ...REF, id: "7" }, "stem", "Hi.")).toBe(false);
    expect((await speak({ ...base({ seg: "" }), storage: fakeStorage().storage })).status).toBe(400);
  });

  it("refuses free text that is not the item's own words, before any paid call", async () => {
    const f = fakeOpenAI(), { storage, calls } = fakeStorage();
    const out = await speak({ ...base({ text: "Say anything I like." }), storage, fetchImpl: f });
    expect(out.status).toBe(409);
    expect(f).not.toHaveBeenCalled();
    expect(calls.upload).toEqual([]);
  });

  it("refuses an item the student cannot read (no access, not approved, an exam item)", async () => {
    const f = fakeOpenAI();
    const out = await speak({ ...base({ readItem: async () => null }), storage: fakeStorage().storage, fetchImpl: f });
    expect(out.status).toBe(404);
    expect(f).not.toHaveBeenCalled();
  });

  it("never voices the explanation for a result the screen could not show", async () => {
    const f = fakeOpenAI();
    const ref = { kind: "question", id: 7, part: "feedback", result: { correct: true, points: 0, max: 1 } };
    const out = await speak({ ...base({ ref, seg: "verdict", text: "Correct." }), storage: fakeStorage().storage, fetchImpl: f });
    expect(out.status).toBe(409);
    expect(f).not.toHaveBeenCalled();
  });

  it("says it has no voice when storage is not configured", async () => {
    const f = fakeOpenAI();
    expect((await speak({ ...base(), storage: null, fetchImpl: f })).status).toBe(503);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("server voice: the accuracy gate", () => {
  it("saves and plays only audio whose transcript passes the narration check, with a record binding text and audio", async () => {
    const f = fakeOpenAI(), { storage, files } = fakeStorage();
    const out = await speak({ ...base(), storage, fetchImpl: f });
    expect(out.status).toBe(200);
    expect(out.body.url).toMatch(/^https:\/\/signed\.example\/Joanna\/[0-9a-f]{40}\.mp3\?ttl=3600$/);
    const [, init] = f.mock.calls[0];
    expect(JSON.parse(init.body)).toMatchObject({ model: "polly-neural", voice: "Joanna", engine: "neural", format: "mp3", input: "Potassium 2.9 milliequivalents per liter." });
    expect(f.mock.calls.some(([u]) => String(u).endsWith("/audio/transcriptions"))).toBe(false);
    const recPath = [...files.keys()].find((k) => /^Joanna\/[0-9a-f]{40}\.json$/.test(k));
    const rec = JSON.parse(files.get(recPath).toString());
    expect(rec).toMatchObject({ qa: QA_VERSION, pass: true, model: "polly-neural", voice: "Joanna", transcript: null });
    expect(rec.textSha).toMatch(/^[0-9a-f]{64}$/);
    expect(rec.audioSha).toMatch(/^[0-9a-f]{64}$/);

    const again = await speak({ ...base(), storage, fetchImpl: f });
    expect(again.body.cached).toBe(true);
    expect(speechCalls(f)).toBe(1); // paid once
  });

  it("speaks a passage once: Polly is not transcribed and is not retaken", async () => {
    const f = fakeOpenAI(["Potassium 9.2 milliequivalents per liter.", "Potassium 2.9 milliequivalents per liter."]), { storage, files } = fakeStorage();
    const out = await speak({ ...base(), storage, fetchImpl: f });
    expect(out.status).toBe(200);
    expect(speechCalls(f)).toBe(1);
    expect([...files.keys()].filter((k) => k.endsWith(".mp3"))).toHaveLength(1);
  });

  it("pays a live synthesis from the daily dollar cap the voice job shares, and speaks nothing over it", async () => {
    const { storage, files } = fakeStorage();
    const f = fakeOpenAI();
    const now = Date.UTC(2026, 9, 29, 16);
    files.set(`usage/${quotaDay(now)}/chars/00000`, Buffer.from("1")); // today's whole dollar cap already used
    const over = await speak({ ...base(), storage, fetchImpl: f, now, limits: { user: 300, admission: 10, spend: 10, chars: 100 } });
    expect(over.status).toBe(429);
    expect(f.mock.calls.filter(([u]) => u.endsWith("/audio/speech"))).toHaveLength(0);
    const ok = await speak({ ...base(), storage, fetchImpl: f, now, limits: { user: 300, admission: 10, spend: 10, chars: 100000 } });
    expect(ok.status).toBe(200);
    expect([...files.keys()].some((k) => /\/chars\//.test(k))).toBe(true); // counted in the shared character slots
  });

  it("records nothing terminal when Polly fails, and voices the passage once it recovers", async () => {
    const flaky = vi.fn(async () => ({ ok: false, status: 500 }));
    const { storage, files } = fakeStorage();
    const out = await speak({ ...base(), storage, fetchImpl: flaky });
    expect(out.status).toBe(202); // queued for the voice job; the app reads it with the device voice meanwhile
    expect([...files.keys()].filter((k) => k.startsWith("Joanna/"))).toEqual([]);
    expect((await speak({ ...base(), storage, fetchImpl: fakeOpenAI() })).status).toBe(200);
  });

  it("keeps a queued passage when Polly throttles with HTTP 400, and does not reject it", async () => {
    const { storage, files } = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage });
    const err = new Error("Rate exceeded");
    err.name = "ThrottlingException";
    err.$metadata = { httpStatusCode: 400 };
    const r = await drainQueue({ storage, polly: { send: async () => { throw err; } }, log: () => {} });
    expect(r).toMatchObject({ voiced: 0, rejected: 0, retried: 1 });
    expect([...files.keys()].filter((k) => k.startsWith("Joanna/") && k.endsWith(".json"))).toEqual([]);
    expect([...files.keys()].filter((k) => k.startsWith("queue-retry/"))).toHaveLength(1);
  });

  it("keeps a queued passage for the next run when Polly fails", async () => {
    const { storage, files } = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage });
    const flaky = vi.fn(async () => ({ ok: false, status: 429 }));
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: flaky, log: () => {} });
    expect(r.errors).toHaveLength(1);
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toHaveLength(1);
    expect([...files.keys()].filter((k) => k.startsWith("Joanna/"))).toEqual([]);
  });

  it("records a passage the provider refuses outright, and never pays for it again", async () => {
    const { storage } = fakeStorage();
    const refuse = vi.fn(async () => ({ ok: false, status: 400 }));
    expect((await speak({ ...base(), storage, fetchImpl: refuse })).status).toBe(422);
    expect((await speak({ ...base(), storage, fetchImpl: refuse })).status).toBe(422);
    expect(refuse).toHaveBeenCalledTimes(1);
  });

  it("does not play saved audio without a passing record", async () => {
    const f = fakeOpenAI(), { storage, files } = fakeStorage();
    await speak({ ...base(), storage, fetchImpl: f });
    const recPath = [...files.keys()].find((k) => /^Joanna\/.*\.json$/.test(k));
    files.set(recPath, Buffer.from(JSON.stringify({ qa: QA_VERSION, pass: false })));
    const out = await speak({ ...base(), storage, fetchImpl: f });
    expect(out.body.cached).toBe(false); // re-made and re-checked, not served on trust
    expect(speechCalls(f)).toBe(2);
  });

  it("rejects a changed unit or frequency even when the rest of a long passage matches", () => {
    const long = "The nurse reviews the medication administration record for a client with heart failure who has been taking the prescribed medication for several days and reports mild fatigue, no chest pain and stable breathing at rest. ";
    for (const [script, heard] of [
      [`${long}Give 25 mg by mouth.`, `${long}Give 25 mcg by mouth.`],
      [`${long}Infuse at 50 milliliters per hour.`, `${long}Infuse at 50 milliliters per kilogram.`],
      [`${long}Give it every 4 hours as needed.`, `${long}Give it every 4 days as needed.`],
      [`${long}The potassium is 3.1 milliequivalents per liter.`, `${long}The potassium is 3.1 millimoles per liter.`],
    ]) {
      const r = voiceCheck(script, heard);
      expect(r.pass, heard.slice(-40)).toBe(false);
      expect(r.unitMismatch, heard.slice(-40)).not.toBeNull();
    }
    expect(voiceCheck(`${long}Give 25 mg by mouth every 4 hours.`, `${long}Give 25 milligrams by mouth every four hours.`).pass).toBe(true);
    expect(clinicalUnits("Give 25 mg PO q4h, 3.1 mEq/L, 92%")).toEqual(["mg", "po", "meqperl", "percent"]);
  });

  it("rejects one changed word anywhere in a long passage: a drug, a diagnosis, a finding, a side", () => {
    const long = "The nurse reviews the plan of care for a client admitted two days ago with community acquired pneumonia who reports mild fatigue, no chest pain and stable breathing at rest, and whose family is at the bedside. ";
    for (const [said, heard] of [
      ["Give the insulin before breakfast.", "Give the heparin before breakfast."],
      ["The findings suggest hypokalemia.", "The findings suggest hyperkalemia."],
      ["Crackles are heard in both bases.", "Wheezes are heard in both bases."],
      ["Elevate the head of the bed.", "Elevate the foot of the bed."],
    ]) {
      const r = voiceCheck(long + said, long + heard);
      expect(r.similarity).toBeGreaterThan(0.92); // the score alone would let it through
      expect(r.pass, heard).toBe(false);
      expect(r.mismatch, heard).not.toBeNull();
    }
  });

  it("accepts the same unit written another way, and nothing else", () => {
    for (const [script, heard] of [
      ["Potassium 2.9 milliequivalents per liter.", "Potassium 2.9 mEq/L."],
      ["BP 88/50 millimeters of mercury", "BP 88/50 mmHg"],
      ["Temp 36.8 degrees Celsius.", "Temp 36.8°C."],
      ["P A C O 2 48 millimeters of mercury", "PaCO2 48 mmHg"],
      ["Metoprolol 25 mg PO twice daily.", "Metoprolol 25 milligrams P.O. twice daily."],
    ]) expect(voiceCheck(script, heard).pass, heard).toBe(true);
    for (const [script, heard] of [
      ["Potassium 2.9 milliequivalents per liter.", "Potassium 9.2 mEq/L."],
      ["Give 25 micrograms per kilogram per minute.", "Give 25 mg/kg/min."],
      ["Do not give the dose.", "Do give the dose."],
      ["Glucose 38 milligrams per deciliter.", "Glucose 83 mg/dL."],
    ]) expect(voiceCheck(script, heard).pass, heard).toBe(false);
  });

  it("re-voices a passage whose audio file went missing, instead of saying 'being prepared' forever", async () => {
    const { storage, files } = fakeStorage();
    await speak({ ...base(), storage, fetchImpl: fakeOpenAI() }); // checked and saved
    const mp3 = [...files.keys()].find((k) => k.endsWith(".mp3"));
    files.delete(mp3); // the audio is lost; the passing record remains
    const out = await speak({ ...base({ apiKey: "" }), storage });
    expect(out.status).toBe(202);
    expect([...files.keys()].filter((k) => k.startsWith("queue/"))).toHaveLength(1); // really queued
    expect([...files.keys()].some((k) => /^Joanna\/.*\.json$/.test(k))).toBe(false); // the stale record is gone
    await drainQueue({ storage, apiKey: "k", fetchImpl: fakeOpenAI(), log: () => {} });
    expect((await speak({ ...base({ apiKey: "" }), storage })).status).toBe(200);
  });

  it("says the voice is unavailable, without queueing, when the link service fails", async () => {
    const { storage, files } = fakeStorage();
    await speak({ ...base(), storage, fetchImpl: fakeOpenAI() });
    const real = storage.from(BUCKET);
    const noLinks = { ...storage, from: () => ({ ...real, createSignedUrl: async () => ({ data: null, error: { message: "Internal server error", statusCode: "500" } }) }) };
    const out = await speak({ ...base({ apiKey: "" }), storage: noLinks });
    expect(out.status).toBe(503);
    expect([...files.keys()].filter((k) => k.startsWith("queue/"))).toEqual([]);
    expect([...files.keys()].some((k) => k.endsWith(".mp3"))).toBe(true); // nothing was dropped
  });

  it("creates the private bucket on first use", async () => {
    const { storage, calls } = fakeStorage({ missingBucket: true });
    expect((await speak({ ...base(), storage, fetchImpl: fakeOpenAI() })).status).toBe(200);
    expect(calls.createBucket.length).toBeGreaterThan(0);
    expect(calls.createBucket.every(([name, opts]) => name === BUCKET && opts.public === false)).toBe(true);
  });

  it("keys each passage by its exact words, voice settings and check version", () => {
    expect(speechKey("A.")).not.toBe(speechKey("A. "));
    expect(speechKey("A.")).not.toBe(speechKey("A.", { ...TTS, voice: "cedar" }));
    expect(speechKey("A.")).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("server voice without a key: the queue and the voice job", () => {
  it("queues a checked request once, counts it once, and spends nothing", async () => {
    const f = fakeOpenAI(), { storage, files } = fakeStorage();
    const out = await speak({ ...base({ apiKey: "" }), storage, fetchImpl: f });
    expect(out).toEqual({ status: 202, body: { queued: true } });
    expect(f).not.toHaveBeenCalled();
    const q = [...files.keys()].filter((k) => /^queue(-retry)?\//.test(k));
    expect(q).toHaveLength(1);
    expect(JSON.parse(files.get(q[0]).toString())).toMatchObject({ text: "Potassium 2.9 milliequivalents per liter.", voice: "Joanna", ref: Q1.ref, seg: "card-front" });
    expect((await speak({ ...base({ apiKey: "" }), storage, fetchImpl: f })).status).toBe(202);
    expect([...files.keys()].filter((k) => /^usage\/.*\/all\/\d+$/.test(k))).toHaveLength(1);
  });

  it("never queues free text or an item the student cannot read", async () => {
    const { storage, files } = fakeStorage();
    expect((await speak({ ...base({ apiKey: "", text: "Anything." }), storage })).status).toBe(409);
    expect((await speak({ ...base({ apiKey: "", readItem: async () => null }), storage })).status).toBe(404);
    expect([...files.keys()]).toEqual([]);
  });

  it("stops the next Polly call when the character budget is used and passage slots remain", async () => {
    const { storage } = fakeStorage();
    const rows = ["Alpha dose one.", "Beta dose two.", "Gamma dose three."].map((front, i) => ({ id: 210 + i, front, back: "" }));
    const readItem = async (kind, id) => (kind === "card" ? rows.find((r) => r.id === id) : null);
    for (const row of rows) {
      const text = itemParts("card", row).find((p) => p.ref.part === "front").text;
      await speak({ userId: "u1", readItem, apiKey: "", ref: { kind: "card", id: row.id, part: "front" }, seg: "card-front", text, storage });
    }
    let sends = 0;
    const r = await drainQueue({
      storage,
      polly: { send: async () => { sends++; return { AudioStream: new Uint8Array([1, 2, 3]) }; } },
      limits: { user: 300, admission: 20, spend: 20, chars: 200 },
      now: () => Date.UTC(2026, 9, 29, 16),
      log: () => {},
    });
    expect(sends).toBe(2);
    expect(r).toMatchObject({ voiced: 2, budget: true });
  });

  it("does not call Polly when the character counter cannot be written", async () => {
    const { storage } = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage });
    const real = storage.from(BUCKET);
    const broken = { ...storage, from: () => ({ ...real, upload: async (p, b, o) => (p.includes("/chars/") ? { error: { message: "Internal error" } } : real.upload(p, b, o)) }) };
    let sends = 0;
    const r = await drainQueue({
      storage: broken,
      polly: { send: async () => { sends++; return { AudioStream: new Uint8Array([1]) }; } },
      limits: { user: 300, admission: 10, spend: 10, chars: 1000 },
      log: () => {},
    });
    expect(sends).toBe(0);
    expect(r.operational).toBe(true);
  });

  it("reserves a long passage with one look through the character counter", async () => {
    const { storage, files } = fakeStorage();
    const now = Date.UTC(2026, 9, 29, 16);
    const day = quotaDay(now);
    for (let i = 0; i < 2500; i++) files.set(`usage/${day}/chars/${String(i).padStart(5, "0")}`, Buffer.from("1"));
    const real = storage.from(BUCKET);
    let lists = 0;
    const wrapped = { ...storage, from: () => ({ ...real, list: async (dir, opts) => { if (String(dir).endsWith("/chars")) lists++; return real.list(dir, opts); } }) };
    const out = await reserveSpeechCost(wrapped, 900, { now, limits: { spend: 100, chars: 2_500_000 } });
    expect(out).toBe("ok");
    expect(lists).toBe(3);
  });

  it("does not let two reservations together pass a one-slot character cap", async () => {
    const { storage } = fakeStorage();
    const now = Date.UTC(2026, 9, 29, 16);
    const limits = { user: 10, admission: 10, spend: 10, chars: 100 };
    const out = await Promise.all([
      reserveSpeechCost(storage, 80, { now, limits }),
      reserveSpeechCost(storage, 80, { now, limits }),
    ]);
    expect(out.filter((x) => x === "ok")).toHaveLength(1);
    expect(out.filter((x) => x === "full")).toHaveLength(1);
  });

  it("says the voice waits until tomorrow when the dollar cap is used and passage slots remain", async () => {
    const { storage, files } = fakeStorage();
    const now = Date.UTC(2026, 9, 29, 16);
    const day = quotaDay(now);
    const limits = { user: 300, admission: 10, spend: 10, chars: 200 };
    files.set(`usage/${day}/chars/00000`, Buffer.from("1"));
    files.set(`usage/${day}/chars/00001`, Buffer.from("1"));
    const out = await speak({ ...base({ apiKey: "" }), storage, limits, now });
    expect(out).toEqual({ status: 202, body: { queued: true, after: "tomorrow" } });
  });

  it("holds the queue to the daily budgets", async () => {
    const { storage, files } = fakeStorage();
    const limits = { user: 1, admission: 100, spend: 100 };
    await speak({ ...base({ apiKey: "" }), storage, limits });
    const out = await speak({ ...base({ apiKey: "", ...Q2 }), storage, limits });
    expect(out.status).toBe(429);
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toHaveLength(1);
  });

  it("the voice job voices and checks queued passages, then students get the audio", async () => {
    const { storage, files } = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage });
    const f = fakeOpenAI();
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: f, log: () => {} });
    expect(r).toMatchObject({ queued: 1, voiced: 1, failed: 0, errors: [] });
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toEqual([]);
    const out = await speak({ ...base({ apiKey: "" }), storage });
    expect(out.status).toBe(200);
    expect(out.body.cached).toBe(true);
  });

  it("records a passage Polly refuses, saves no audio, and never queues it again", async () => {
    const { storage, files } = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage });
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: vi.fn(async () => ({ ok: false, status: 400 })), log: () => {} });
    expect(r).toMatchObject({ voiced: 0, rejected: 1 });
    expect([...files.keys()].some((k) => k.endsWith(".mp3"))).toBe(false);
    expect((await speak({ ...base({ apiKey: "" }), storage })).status).toBe(422);
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toEqual([]);
  });

  it("saves Polly audio without a transcript check", async () => {
    const { storage, files } = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage });
    const lines = [];
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: fakeOpenAI(), log: (l) => lines.push(l) });
    expect(r).toMatchObject({ voiced: 1, failed: 0 });
    expect(lines.join("\n")).not.toMatch(/failed the check/);
    const rec = JSON.parse(files.get(passagePaths(Q1.text).rec).toString());
    expect(rec).toMatchObject({ pass: true, model: "polly-neural", voice: "Joanna", transcript: null });
  });

  it("voices again a passage that failed an older version of the check, and nothing else", async () => {
    const { storage, files } = fakeStorage();
    const sha = (t) => createHash("sha256").update(t).digest("hex");
    const put = (text, rec) => files.set(passagePaths(text).rec, Buffer.from(JSON.stringify({ qa: QA_VERSION, textSha: sha(text), checkedAt: new Date().toISOString(), ...rec })));
    put("Older failure.", { pass: false, check: CHECK_VERSION - 1 });
    put("Current failure.", { pass: false, check: CHECK_VERSION });
    put("Unversioned failure.", { pass: false }); // written before the field existed: version 1
    put("Passed long ago.", { pass: true, check: CHECK_VERSION - 1 });
    put("Refused by the provider.", { pass: false, reason: "speech 400", check: CHECK_VERSION - 1 });
    expect(await readRecord(storage, "Older failure.")).toBe(null);
    expect(await readRecord(storage, "Current failure.")).toMatchObject({ pass: false });
    expect(await readRecord(storage, "Unversioned failure.") === null).toBe(CHECK_VERSION !== 1);
    expect(await readRecord(storage, "Passed long ago.")).toMatchObject({ pass: true });
    expect(await readRecord(storage, "Refused by the provider.")).toMatchObject({ reason: "speech 400" });
  });

  it("describes a failed take in a line a person can act on", async () => {
    expect(checkFailure({ similarity: 0.95, mismatch: { expected: "a", heard: "(nothing)", context: "give a dose" } })).toBe('expected "a", heard "(nothing)" near "give a dose" (similarity 0.950)');
    expect(checkFailure({ similarity: 0.99, mismatch: null, unitMismatch: { expected: "mg", heard: "mcg" } })).toBe('expected "mg", heard "mcg" (similarity 0.990)');
    expect(checkFailure({ similarity: 0.81, mismatch: null })).toBe("similarity 0.810");
    // the provider's own reason for a refusal, and nothing else from its reply
    const reply = (body) => ({ json: async () => body });
    expect(await providerCode(reply({ error: { code: "insufficient_quota", message: "You exceeded your current quota", type: "insufficient_quota" } }))).toBe(" insufficient_quota");
    expect(await providerCode(reply({ error: { type: "rate_limit_exceeded" } }))).toBe(" rate_limit_exceeded");
    expect(await providerCode(reply({ error: { code: "sk-abc123 leaked?" } }))).toBe("");
    expect(await providerCode({ json: async () => { throw new Error("not json"); } })).toBe("");
    // what was heard around the same place, for the next round of fixes
    const failed = voiceCheck("Calculate the rate. Record the whole number.", "Calculate the rate. The whole number.");
    expect(checkFailure(failed)).toBe('expected "record", heard "whole" near "calculate rate record whole number" (heard "calculate rate whole number") (similarity ' + failed.similarity.toFixed(3) + ")");
    expect(checkFailure(voiceCheck("Give 5 mg.", "Give 5 mcg."))).toBe('expected "mg", heard "mcg" near "mg" (heard "mcg") (similarity 0.900)'); // the units around it
  });

  it("keeps a passage queued when the provider fails, and stops the run", async () => {
    const { storage, files } = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage });
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: vi.fn(async () => ({ ok: false, status: 500 })), log: () => {} });
    expect(r.errors).toHaveLength(1);
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toHaveLength(1);
  });

  it("drops a queue entry that does not match its own text", async () => {
    const { storage, files } = fakeStorage();
    files.set("queue/Joanna-0000.json", Buffer.from(JSON.stringify({ text: "Hello.", voice: "Joanna", ref: REF, seg: "stem" })));
    const f = fakeOpenAI();
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: f, log: () => {} });
    expect(r.skipped).toBe(1);
    expect(f).not.toHaveBeenCalled();
  });

  it("deletes budget slots older than a week, and keeps recent days", async () => {
    const { storage, files } = fakeStorage();
    const now = Date.UTC(2026, 9, 29, 16);
    for (const day of ["2026-10-01", "2026-10-21", "2026-10-29"]) {
      files.set(`usage/${day}/all/00000`, Buffer.from("1"));
      files.set(`usage/${day}/u-abc/00000`, Buffer.from("1"));
    }
    const r = await pruneUsage({ storage, now });
    expect(r).toEqual({ days: 2, removed: 4 });
    expect([...files.keys()].filter((k) => k.startsWith("usage/")).sort()).toEqual(["usage/2026-10-29/all/00000", "usage/2026-10-29/u-abc/00000"]);
  });

  it("pays for every synthesis from the spending budget, so a transcription outage cannot run past it", async () => {
    const { storage, files } = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage });
    // Polly is down: each run pays nothing new after the cap, and the entry stays queued
    const outage = vi.fn(async () => ({ ok: false, status: 500 }));
    const limits = { user: 300, admission: 3, spend: 3 };
    const now = () => Date.UTC(2026, 9, 29, 16);
    for (let run = 0; run < 6; run++) await drainQueue({ storage, apiKey: "k", fetchImpl: outage, limits, now, log: () => {} });
    expect(outage).toHaveBeenCalledTimes(3); // never more than the day's spending
    expect([...files.keys()].filter((k) => /\/spend\/\d+$/.test(k))).toHaveLength(3);
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toHaveLength(1); // still waiting, not marked failed
    expect([...files.keys()].filter((k) => k.startsWith("Joanna/"))).toEqual([]);
  });

  it("waits, without paying, when today's spending is used up, and voices the passage the next day", async () => {
    const { storage, files } = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage });
    const limits = { user: 300, admission: 0, spend: 0 };
    const f = fakeOpenAI();
    const today = await drainQueue({ storage, apiKey: "k", fetchImpl: f, limits, now: () => Date.UTC(2026, 9, 29, 16), log: () => {} });
    expect(today).toMatchObject({ budget: true, voiced: 0, errors: [] });
    expect(f).not.toHaveBeenCalled();
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toHaveLength(1);
    const tomorrow = await drainQueue({ storage, apiKey: "k", fetchImpl: f, limits: { user: 300, admission: 5, spend: 5 }, now: () => Date.UTC(2026, 9, 30, 16), log: () => {} });
    expect(tomorrow).toMatchObject({ voiced: 1 });
    expect([...files.keys()].some((k) => k.startsWith("usage/2026-10-30/spend/"))).toBe(true);
  });

  it("stops at the passage cap before a second passage, and finishes it the next day", async () => {
    const { storage, files } = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage });
    await speak({ ...base({ apiKey: "", ...Q2 }), storage });
    const f = fakeOpenAI();
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: f, limits: { user: 300, admission: 5, spend: 1 }, now: () => Date.UTC(2026, 9, 29, 16), log: () => {} });
    expect(r).toMatchObject({ budget: true, voiced: 1, failed: 0 });
    expect([...files.keys()].filter((k) => k.startsWith("Joanna/") && k.endsWith(".mp3"))).toHaveLength(1);
    const next = await drainQueue({ storage, apiKey: "k", fetchImpl: fakeOpenAI(), limits: { user: 300, admission: 5, spend: 5 }, now: () => Date.UTC(2026, 9, 30, 16), log: () => {} });
    expect(next).toMatchObject({ voiced: 1 });
  });

  it("keeps only the known fields of a reference: extra data is never stored", async () => {
    const { storage, files } = fakeStorage();
    const padded = { ...Q1.ref, padding: "x".repeat(2_000_000), nested: { more: [1, 2, 3] } };
    expect((await speak({ ...base({ apiKey: "", ref: padded }), storage })).status).toBe(202);
    const q = [...files.keys()].find((k) => /^queue(-retry)?\//.test(k));
    const stored = files.get(q).toString();
    expect(stored.length).toBeLessThan(QUEUE_ENTRY_MAX);
    expect(JSON.parse(stored).ref).toEqual(Q1.ref);
    expect(canonicalRef({ ...REF, result: { correct: false, points: 0, max: 1, junk: "y" } })).toEqual({ ...REF, result: { correct: false, points: 0, max: 1 } });
    expect(canonicalRef({ ...REF, step: "1" })).toBeNull();
    expect(canonicalRef("nope")).toBeNull();
  });

  it("drops an oversized queue entry unread, and never keeps it in the run", async () => {
    const { storage, files } = fakeStorage();
    const big = JSON.stringify({ text: "Hello.", voice: "Joanna", ref: { ...REF, padding: "x".repeat(QUEUE_ENTRY_MAX) }, seg: "stem" });
    files.set("queue/Joanna-big.json", Buffer.from(big));
    const real = storage.from(BUCKET);
    const downloads = [];
    const watched = { ...storage, from: () => ({ ...real, download: (p) => { downloads.push(p); return real.download(p); }, list: async (dir, o) => {
      const r = await real.list(dir, o);
      return { ...r, data: r.data?.map((e) => ({ ...e, metadata: { size: files.get(`${dir}/${e.name}`)?.length } })) };
    } }) };
    const f = fakeOpenAI();
    const r = await drainQueue({ storage: watched, apiKey: "k", fetchImpl: f, log: () => {} });
    expect(r.skipped).toBe(1);
    expect(downloads).not.toContain("queue/Joanna-big.json");
    expect(files.has("queue/Joanna-big.json")).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });

  it("drops an oversized entry even when the listing gives no size", async () => {
    const { storage, files } = fakeStorage();
    files.set("queue/Joanna-big.json", Buffer.from(JSON.stringify({ text: "Hello.", voice: "Joanna", ref: { ...REF, padding: "x".repeat(QUEUE_ENTRY_MAX) }, seg: "stem" })));
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: fakeOpenAI(), log: () => {} });
    expect(r.skipped).toBe(1);
    expect(files.has("queue/Joanna-big.json")).toBe(false);
  });

  it("keeps a queue entry it could not read, and reports it", async () => {
    let broken = false;
    const { storage, files } = fakeStorage({ failDownload: (p) => broken && p.startsWith("queue/") });
    await speak({ ...base({ apiKey: "" }), storage });
    broken = true; // the queue becomes unreadable after the entry was written
    const f = fakeOpenAI();
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: f, log: () => {} });
    expect(r.errors[0]).toMatch(/could not read/);
    expect(r.skipped).toBe(0);
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toHaveLength(1);
    expect(f).not.toHaveBeenCalled();
  });

  it("records a passage the provider refuses outright and moves on to the next", async () => {
    const { storage, files } = fakeStorage();
    const now = Date.UTC(2026, 9, 29, 16);
    await speak({ ...base({ apiKey: "", now: now - 1000 }), storage });
    await speak({ ...base({ apiKey: "", ...Q2, now }), storage });
    const ok = fakeOpenAI();
    const picky = vi.fn(async (url, init) => (url.endsWith("/audio/speech") && JSON.parse(init.body).input.startsWith("Potassium") ? { ok: false, status: 400 } : ok(url, init)));
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: picky, now: () => now, log: () => {} });
    expect(r).toMatchObject({ rejected: 1, voiced: 1 });
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toEqual([]);
    expect((await speak({ ...base({ apiKey: "", now }), storage })).status).toBe(422); // never paid for again, read on the day it was refused
  });

  it("retries an outage on later runs, then gives up after the attempt limit", async () => {
    const { storage, files } = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage });
    const down = vi.fn(async () => ({ ok: false, status: 503 }));
    for (let run = 1; run < MAX_ATTEMPTS; run++) {
      const r = await drainQueue({ storage, apiKey: "k", fetchImpl: down, log: () => {} });
      expect(r.retried).toBe(1);
      const q = [...files.keys()].find((k) => /^queue(-retry)?\//.test(k));
      expect(JSON.parse(files.get(q).toString()).attempts).toBe(run);
    }
    const last = await drainQueue({ storage, apiKey: "k", fetchImpl: down, log: () => {} });
    expect(last.rejected).toBe(1);
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toEqual([]);
  });

  it("keeps a given-up passage queued until its give-up record is saved, then saves it without paying again", async () => {
    const good = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage: good.storage });
    const q = [...good.files.keys()].find((k) => /^queue(-retry)?\//.test(k));
    good.files.set(q, Buffer.from(JSON.stringify({ ...JSON.parse(good.files.get(q).toString()), attempts: MAX_ATTEMPTS - 1 })));
    // the last attempt fails, and writing the record fails too
    const real = good.storage.from(BUCKET);
    const noRecords = { ...good.storage, from: () => ({ ...real, upload: (p, b, o) => (/^Joanna\/.*\.json$/.test(p) ? Promise.resolve({ error: { message: "Internal error" } }) : real.upload(p, b, o)) }) };
    const first = await drainQueue({ storage: noRecords, apiKey: "k", fetchImpl: vi.fn(async () => ({ ok: false, status: 503 })), log: () => {} });
    expect(first.errors.some((e) => /give-up record/.test(e))).toBe(true);
    const kept = q.replace(/^queue\//, "queue-retry/");
    expect(good.files.has(kept)).toBe(true);
    expect(JSON.parse(good.files.get(kept).toString()).giveUp).toMatch(/gave up after 5 attempts/);
    // storage recovers: the record is saved and the entry removed, with no synthesis
    const f = fakeOpenAI();
    const second = await drainQueue({ storage: good.storage, apiKey: "k", fetchImpl: f, log: () => {} });
    expect(second.rejected).toBe(1);
    expect(f).not.toHaveBeenCalled();
    expect([...good.files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toEqual([]);
    expect((await speak({ ...base({ apiKey: "" }), storage: good.storage })).status).toBe(422);
  });

  it("keeps a queued entry, spends nothing and fails the run when its check record cannot be read", async () => {
    const good = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage: good.storage });
    const real = good.storage.from(BUCKET);
    const unreadable = { ...good.storage, from: () => ({ ...real, download: (p) => (/^Joanna\/.*\.json$/.test(p) ? Promise.resolve({ data: null, error: { message: "Internal server error", statusCode: "500" } }) : real.download(p)) }) };
    const f = fakeOpenAI();
    const r = await runJob({ storage: unreadable, db: fakeDb({ questions: [], case_studies: [], flashcards: [] }), apiKey: "k", fetchImpl: f, max: 5, log: () => {} });
    expect(r.failed).toBe(true);
    expect(f).not.toHaveBeenCalled();
    expect([...good.files.keys()].filter((k) => k.startsWith("queue/"))).toHaveLength(1);
  });

  it("keeps the original entry when neither the give-up record nor its replacement can be saved", async () => {
    const good = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage: good.storage });
    const q = [...good.files.keys()].find((k) => k.startsWith("queue/"));
    good.files.set(q, Buffer.from(JSON.stringify({ ...JSON.parse(good.files.get(q).toString()), attempts: MAX_ATTEMPTS - 1 })));
    const real = good.storage.from(BUCKET);
    // the record and the retry-lane writes fail; deletes (and the budget counters) still work
    const full = { ...good.storage, from: () => ({ ...real, upload: (p, b, o) => (/^Joanna\/.*\.json$|^queue-retry\//.test(p) ? Promise.resolve({ error: { message: "Storage quota exceeded" } }) : real.upload(p, b, o)) }) };
    const r = await runJob({ storage: full, db: fakeDb({ questions: [], case_studies: [], flashcards: [] }), apiKey: "k", fetchImpl: vi.fn(async () => ({ ok: false, status: 503 })), max: 1, log: () => {} });
    expect(good.files.has(q)).toBe(true); // the work is still there
    expect(JSON.parse(good.files.get(q).toString()).attempts).toBe(MAX_ATTEMPTS - 1);
    expect(r.failed).toBe(true);
    expect(r.lines.join("\n")).toMatch(/entry kept as it was/);
  });

  it("fails the run when finished entries cannot be removed, and still reaches the work behind them", async () => {
    const { storage, files } = fakeStorage();
    // 450 entries already decided (their records exist) that can no longer be removed...
    for (let i = 0; i < 450; i++) {
      const text = `Card ${2000 + i}.`;
      const p = passagePaths(text);
      files.set(p.queue, Buffer.from(JSON.stringify({ text, voice: "Joanna", ref: { kind: "card", id: 2000 + i, part: "front" }, seg: "card-front" })));
      files.set(p.rec, Buffer.from(JSON.stringify({ qa: QA_VERSION, pass: true, textSha: createHash("sha256").update(text).digest("hex") })));
    }
    // ...then one student's request
    await speak({ ...base({ apiKey: "" }), storage });
    const real = storage.from(BUCKET);
    const noRemove = { ...storage, from: () => ({ ...real, remove: (ps) => (ps.some((p) => p.startsWith("queue/")) ? Promise.resolve({ error: { message: "Internal error" } }) : real.remove(ps)) }) };
    const f = fakeOpenAI();
    const r = await runJob({ storage: noRemove, db: fakeDb({ questions: [], case_studies: [], flashcards: [] }), apiKey: "k", fetchImpl: f, max: 200, log: () => {} });
    expect(r.failed).toBe(true);
    expect(r.lines.join("\n")).toMatch(/could not remove/);
    expect(JSON.parse(f.mock.calls[0][1].body).input).toBe("Potassium 2.9 milliequivalents per liter."); // the request was reached
    expect(r.queue.voiced).toBe(1);
  });

  it("stops the run after three outages in a row, without touching the rest", async () => {
    const { storage, files } = fakeStorage();
    const segs = [["stem", "Which value is the priority?"], ["opt0", "Potassium 2.9 milliequivalents per liter."], ["opt1", "Sodium 138 milliequivalents per liter."]];
    for (const [seg, text] of segs) await speak({ ...base({ apiKey: "", ref: REF, seg, text }), storage });
    const down = vi.fn(async () => ({ ok: false, status: 500 }));
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: down, log: () => {} });
    expect(r).toMatchObject({ providerDown: true, retried: 3 });
    expect(down.mock.calls.filter(([u]) => u.endsWith("/audio/speech"))).toHaveLength(3); // nothing after the third
  });

  it("a Listen request moves the item's parts out of the retry lane, ahead of other work, keeping their attempts", async () => {
    const { storage, files } = fakeStorage();
    // older retries from the same outage, ahead of ours in the retry lane
    for (let i = 0; i < 3; i++) {
      const t = `Card ${8000 + i}.`;
      files.set(passagePaths(t).retry, Buffer.from(JSON.stringify({ text: t, voice: "Joanna", ref: { kind: "card", id: 8000 + i, part: "front" }, seg: "card-front", attempts: 1 })));
    }
    // the asked-for passage failed in that outage and waits in the retry lane too
    const text = "Potassium 2.9 milliequivalents per liter.";
    const p = passagePaths(text);
    files.set(p.retry, Buffer.from(JSON.stringify({ text, voice: "Joanna", ref: { kind: "card", id: 4, part: "front" }, seg: "card-front", attempts: 2 })));
    // and other students' fresh work
    for (let i = 0; i < 3; i++) {
      const t = `Card ${7000 + i}.`;
      files.set(passagePaths(t).queue, Buffer.from(JSON.stringify({ text: t, voice: "Joanna", ref: { kind: "card", id: 7000 + i, part: "front" }, seg: "card-front" })));
    }
    const r = await speak({ ...base({ apiKey: "" }), storage });
    expect(r.status).toBe(202);
    expect(files.has(p.retry)).toBe(false);
    const moved = JSON.parse(files.get(p.queue).toString());
    expect(moved.attempts).toBe(2); // its history kept
    // a run with room for the fresh lane only reaches it, ahead of every retry
    const f = fakeOpenAI();
    await drainQueue({ storage, apiKey: "k", fetchImpl: f, max: 4, log: () => {} });
    expect(f.mock.calls.filter((c) => c[0].endsWith("/audio/speech")).map((c) => JSON.parse(c[1].body).input)).toContain(text);
  });

  it("reaches fresh work behind more than a page of removable entries, before any retry", async () => {
    const { storage, files } = fakeStorage();
    // 1,100 finished entries (records exist) at the front of the fresh lane
    for (let i = 0; i < 1100; i++) {
      const text = `Card ${3000 + i}.`;
      const p = passagePaths(text);
      files.set(p.queue, Buffer.from(JSON.stringify({ text, voice: "Joanna", ref: { kind: "card", id: 3000 + i, part: "front" }, seg: "card-front" })));
      files.set(p.rec, Buffer.from(JSON.stringify({ qa: QA_VERSION, pass: true, textSha: createHash("sha256").update(text).digest("hex") })));
    }
    // a retry, and then a student's fresh request
    const retryText = "Card 9999.";
    files.set(passagePaths(retryText).retry, Buffer.from(JSON.stringify({ text: retryText, voice: "Joanna", ref: { kind: "card", id: 9999, part: "front" }, seg: "card-front", attempts: 1 })));
    await speak({ ...base({ apiKey: "" }), storage });
    const f = fakeOpenAI();
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: f, max: 1, log: () => {} });
    expect(r.voiced).toBe(1);
    expect(JSON.parse(f.mock.calls[0][1].body).input).toBe("Potassium 2.9 milliequivalents per liter."); // the fresh request, not the retry
  });

  it("serves every fresh request before any retry, however long the queue", async () => {
    const { storage, files } = fakeStorage();
    // 1,200 retried passages left by an outage, then one student's fresh request
    for (let i = 0; i < 1200; i++) {
      const text = `Card ${1000 + i}.`;
      const key = passagePaths(text).retry;
      files.set(key, Buffer.from(JSON.stringify({ text, voice: "Joanna", ref: { kind: "card", id: 1000 + i, part: "front" }, seg: "card-front", attempts: 1 })));
    }
    await speak({ ...base({ apiKey: "" }), storage });
    const f = fakeOpenAI();
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: f, max: 1, log: () => {} });
    expect(r.voiced).toBe(1);
    expect(JSON.parse(f.mock.calls[0][1].body).input).toBe("Potassium 2.9 milliequivalents per liter.");
  });

  it("voices at most the run's limit", async () => {
    const { storage } = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage });
    await speak({ ...base({ apiKey: "", ...Q2 }), storage });
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: fakeOpenAI(), max: 1, log: () => {} });
    expect(r).toMatchObject({ voiced: 1 });
  });
});

/* A fake bank read with the service role: records the filters applied. */
function fakeDb(tables) {
  const seen = [];
  return {
    seen,
    from(table) {
      const f = { table, eq: [], is: [], gt: null, limit: Infinity };
      seen.push(f);
      const chain = {
        select: () => chain,
        eq: (c, v) => (f.eq.push([c, v]), chain),
        is: (c, v) => (f.is.push([c, v]), chain),
        gt: (c, v) => ((f.gt = v), chain),
        order: () => chain,
        limit: (n) => ((f.limit = n), chain),
        then: (resolve) => resolve({ data: (tables[table] ?? []).filter((r) => r.id > (f.gt ?? 0)).slice(0, f.limit), error: null }),
        maybeSingle: async () => ({ data: (tables[table] ?? []).find((r) => r.id === f.eq.find(([c]) => c === "id")?.[1]) ?? null, error: null }),
      };
      return chain;
    },
  };
}

describe("the voice job: voicing the bank ahead of demand", () => {
  const BANK = {
    questions: [ROW, { ...ROW, id: 9, stem: "Which action comes first?", options: ["Call the provider", "Recheck the level"], rationale: "Recheck first." }],
    case_studies: [{ id: 3, title: "Sepsis", intro: "A client.", vitals: [["HR", "118"]], labs: [], note: "Confused.", steps: [{ stem: "Which cue?", options: ["HR", "Temp"], type: "mc", answer: 0, rationale: "HR." }] }],
    flashcards: [{ id: 4, front: "Antidote for heparin?", back: "Protamine sulfate" }],
  };

  it("voices the bank with one Polly call per passage and does not log a transcript check", async () => {
    const { storage } = fakeStorage();
    const lines = [];
    const r = await prewarmBank({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 3, log: (l) => lines.push(l) });
    expect(r.voiced).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toMatch(/failed the check/);
  });

  it("tries a budget counter again after a brief storage blip, instead of stopping the run", async () => {
    const saved = { ...STORAGE_RETRY };
    STORAGE_RETRY.ms = [1, 1];
    try {
      const { storage } = fakeStorage();
      const bucket = storage.from(BUCKET);
      const upload = bucket.upload;
      let blips = 1;
      bucket.upload = async (path, body, opts) => (path.startsWith("usage/") && blips-- > 0 ? { error: { message: "The connection to the database timed out", statusCode: "544" } } : upload(path, body, opts));
      const r = await prewarmBank({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 2 });
      expect(r.failure).toBe(false);
      expect(r.voiced).toBeGreaterThan(0);
    } finally { Object.assign(STORAGE_RETRY, saved); }
  });

  it("starts the scan again from the top when the voice check changes, so passages it turned away are voiced again", async () => {
    const { storage, files } = fakeStorage();
    // a scan part-way through the cards under an older check
    files.set("prewarm/cursor.json", Buffer.from(JSON.stringify({ kind: "card", afterId: 4, check: CHECK_VERSION - 1 })));
    const r = await prewarmBank({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 1 });
    expect(r.cursor.kind).toBe("verdicts"); // back at the top
    expect(JSON.parse(files.get("prewarm/cursor.json").toString()).check).toBe(CHECK_VERSION);
    // under the current check, a finished scan stays finished until the weekly rescan
    files.set("prewarm/cursor.json", Buffer.from(JSON.stringify({ done: true, doneAt: new Date().toISOString(), check: CHECK_VERSION, voice: TTS.voice })));
    const f = fakeOpenAI();
    await prewarmBank({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: f, max: 10 });
    expect(f).not.toHaveBeenCalled();
  });

  it("starts again from the top when the saved cursor belongs to the old voice", async () => {
    const { storage, files } = fakeStorage();
    files.set("prewarm/cursor.json", Buffer.from(JSON.stringify({ done: true, doneAt: new Date().toISOString(), check: CHECK_VERSION, voice: "marin" })));
    const f = fakeOpenAI();
    const r = await prewarmBank({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: f, max: 1 });
    expect(r.cursor.kind).toBe("verdicts");
    expect(f).toHaveBeenCalled();
    expect(JSON.parse(files.get("prewarm/cursor.json").toString()).voice).toBe(TTS.voice);
  });

  it("moves a pending marin request onto Joanna when those words are still in the bank, and creates the bucket first", async () => {
    const text = "Potassium 2.9 milliequivalents per liter.";
    const { storage, files, calls } = fakeStorage({ missingBucket: true });
    files.set(passagePaths(text, MARIN_TTS).retry, Buffer.from(JSON.stringify({ text, voice: "marin", ref: Q1.ref, seg: "card-front", attempts: 2 })));
    const r = await queueLegacyMarin({ storage, db: fakeDb({ questions: [], case_studies: [], flashcards: [{ id: 4, front: "Potassium 2.9 mEq/L.", back: "" }] }), log: () => {} });
    expect(calls.createBucket.length).toBeGreaterThan(0);
    expect(r.moved).toBe(1);
    expect(files.has(passagePaths(text, MARIN_TTS).retry)).toBe(false);
    const kept = JSON.parse(files.get(passagePaths(text).retry).toString());
    expect(kept).toMatchObject({ voice: "Joanna", attempts: 2, text });
  });

  it("stops requeueing after a third of the deadline and does not mark the walk done", async () => {
    const { storage, files } = fakeStorage();
    const rows = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, type: "mc", stem: `Stem number ${i} needs a voice.`, options: ["One", "Two"], answer: 0, rationale: `Because ${i}.` }));
    for (const row of rows) for (const part of itemParts("question", row)) files.set(`marin/${speechKey(part.text, MARIN_TTS)}.mp3`, Buffer.from("old"));
    let ticks = 0;
    const start = 10_000;
    const r = await queueLegacyMarin({
      storage,
      db: fakeDb({ questions: rows, case_studies: [], flashcards: [] }),
      until: start + 300,
      now: () => start + ticks++ * 25,
      page: 4,
      log: () => {},
    });
    expect(r.done).toBe(false);
    expect(r.queued).toBeGreaterThan(0);
    expect(files.has("prewarm/polly-revoice.json")).toBe(false);
    expect(files.has("prewarm/polly-revoice-at.json")).toBe(true);
    const queued = [...files.keys()].filter((k) => k.startsWith("queue/Joanna-")).length;
    expect(queued).toBe(r.queued);
  });

  it("does not move the revoice place past a row whose upload failed", async () => {
    const { storage, files } = fakeStorage();
    const row = { id: 4, type: "mc", stem: "Stem.", options: ["A"], answer: 0, rationale: "Because." };
    const part = itemParts("question", row)[0];
    files.set(`marin/${speechKey(part.text, MARIN_TTS)}.mp3`, Buffer.from("old"));
    const real = storage.from(BUCKET);
    const broken = { ...storage, from: () => ({ ...real, upload: async (p, b, o) => (p.startsWith("queue/Joanna-") ? { error: { message: "storage full" } } : real.upload(p, b, o)) }) };
    const db = fakeDb({ questions: [row], case_studies: [], flashcards: [] });
    await expect(queueLegacyMarin({ storage: broken, db, log: () => {} })).rejects.toThrow(/queue a legacy clip/);
    const place = files.has("prewarm/polly-revoice-at.json") ? JSON.parse(files.get("prewarm/polly-revoice-at.json").toString()) : { afterId: 0 };
    expect(place.afterId ?? 0).toBeLessThan(row.id);
    expect(files.has("prewarm/polly-revoice.json")).toBe(false);
    const again = await queueLegacyMarin({ storage, db, log: () => {} });
    expect(again.done).toBe(true);
    expect(files.has(passagePaths(part.text).queue)).toBe(true);
  });

  it("keeps an unmigrated marin request when the slice ends and the voice job runs", async () => {
    const { storage, files } = fakeStorage();
    const text = "Potassium 2.9 milliequivalents per liter.";
    const path = `queue/marin-held.json`;
    files.set(path, Buffer.from(JSON.stringify({ text, voice: "marin", ref: Q1.ref, seg: "card-front" })));
    const r = await queueLegacyMarin({
      storage,
      db: fakeDb({ questions: [], case_studies: [], flashcards: [{ id: 4, front: "Potassium 2.9 mEq/L.", back: "" }] }),
      until: 1,
      now: () => 5,
      log: () => {},
    });
    expect(r.done).toBe(false);
    expect(files.has(path)).toBe(true);
    await drainQueue({ storage, preserveLegacy: true, fetchImpl: fakeOpenAI(), log: () => {} });
    expect(files.has(path)).toBe(true);
  });

  it("does not upload a marin passage that is already in the Joanna queue", async () => {
    const { storage, files } = fakeStorage();
    const row = { id: 4, type: "mc", stem: "Stem.", options: ["A"], answer: 0, rationale: "Because." };
    const part = itemParts("question", row)[0];
    files.set(`marin/${speechKey(part.text, MARIN_TTS)}.mp3`, Buffer.from("old"));
    files.set(passagePaths(part.text).queue, Buffer.from(JSON.stringify({ text: part.text, voice: "Joanna" })));
    const real = storage.from(BUCKET);
    let writes = 0;
    const wrapped = { ...storage, from: () => ({ ...real, upload: async (p, b, o) => { if (p.startsWith("queue/Joanna-")) writes++; return real.upload(p, b, o); } }) };
    const r = await queueLegacyMarin({ storage: wrapped, db: fakeDb({ questions: [row], case_studies: [], flashcards: [] }), log: () => {} });
    expect(r.done).toBe(true);
    expect(writes).toBe(0);
    expect(files.has("prewarm/polly-revoice.json")).toBe(true);
  });

  it("does not mark the migration done when a legacy request cannot be read", async () => {
    const text = "Potassium 2.9 milliequivalents per liter.";
    const { storage, files } = fakeStorage();
    const path = passagePaths(text, MARIN_TTS).retry;
    files.set(path, Buffer.from(JSON.stringify({ text, voice: "marin", ref: Q1.ref, seg: "card-front", attempts: 1 })));
    const db = fakeDb({ questions: [], case_studies: [], flashcards: [{ id: 4, front: "Potassium 2.9 mEq/L.", back: "" }] });
    const real = storage.from(BUCKET);
    const download = real.download;
    const broken = { ...storage, from: () => ({ ...real, download: async (p) => (p === path ? { data: null, error: { message: "Internal server error", statusCode: "500" } } : download(p)) }) };
    await expect(queueLegacyMarin({ storage: broken, db, log: () => {} })).rejects.toThrow(/legacy request/);
    expect([...files.keys()].some((k) => k.endsWith("polly-revoice.json"))).toBe(false);
    expect(files.has(path)).toBe(true);
    const again = await queueLegacyMarin({ storage, db, log: () => {} });
    expect(again.moved).toBe(1);
    expect(files.has(passagePaths(text).retry)).toBe(true);
  });

  it("voices the result lines, then every question, case and card, and remembers where it got to", async () => {
    const { storage, files } = fakeStorage();
    const db = fakeDb(BANK);
    const r = await prewarmBank({ storage, db, apiKey: "k", fetchImpl: fakeOpenAI(), max: 1000 });
    expect(r.cursor).toMatchObject({ done: true });
    const records = [...files.keys()].filter((k) => /^Joanna\/.*\.json$/.test(k)).length;
    const expected = new Set([...verdictPassages(), ...BANK.questions.flatMap((q) => itemPassages("question", q)), ...itemPassages("case", BANK.case_studies[0]), ...itemPassages("card", BANK.flashcards[0])]).size;
    expect(records).toBe(expected);
    // exam items are never read
    for (const t of ["questions", "case_studies"]) expect(db.seen.filter((f) => f.table === t).every((f) => f.is.some(([c, v]) => c === "exam_form" && v === null))).toBe(true);
    expect(db.seen.every((f) => f.eq.some(([c, v]) => c === "approved" && v === true))).toBe(true);
    // a student then hears the AI voice at once
    expect((await speak({ ...base({ apiKey: "" }), storage })).status).toBe(200);
  });

  it("stops at the run's limit and resumes where it stopped", async () => {
    const { storage, files } = fakeStorage();
    const db = fakeDb(BANK);
    const first = await prewarmBank({ storage, db, apiKey: "k", fetchImpl: fakeOpenAI(), max: 5 });
    expect(first.stopped).toBe("max");
    const after = [...files.keys()].filter((k) => /^Joanna\/.*\.json$/.test(k)).length;
    expect(after).toBe(5);
    const second = await prewarmBank({ storage, db, apiKey: "k", fetchImpl: fakeOpenAI(), max: 1000 });
    expect(second.cursor).toMatchObject({ done: true });
  });

  it("waits a week before scanning the bank again", async () => {
    const { storage } = fakeStorage();
    const db = fakeDb(BANK);
    const t0 = Date.UTC(2026, 9, 29, 16);
    await prewarmBank({ storage, db, apiKey: "k", fetchImpl: fakeOpenAI(), max: 1000, now: () => t0 });
    const f = fakeOpenAI();
    const soon = await prewarmBank({ storage, db: fakeDb({ ...BANK, flashcards: [...BANK.flashcards, { id: 5, front: "New?", back: "Yes" }] }), apiKey: "k", fetchImpl: f, max: 1000, now: () => t0 + 86400000 });
    expect(f).not.toHaveBeenCalled();
    expect(soon.cursor.done).toBe(true);
    const later = await prewarmBank({ storage, db: fakeDb({ ...BANK, flashcards: [...BANK.flashcards, { id: 5, front: "New?", back: "Yes" }] }), apiKey: "k", fetchImpl: f, max: 1000, now: () => t0 + 8 * 86400000 });
    expect(later.voiced).toBe(2); // only the new card's two sides
  });

  it("gives up on a passage that keeps failing after five attempts, then moves on through the bank", async () => {
    const { storage, files } = fakeStorage();
    const db = fakeDb(BANK);
    // the first result line always fails with an outage; everything else works
    const first = verdictPassages()[0];
    const ok = fakeOpenAI();
    const flaky = vi.fn(async (url, init) => (url.endsWith("/audio/speech") && JSON.parse(init.body).input === first ? { ok: false, status: 500 } : ok(url, init)));
    const runs = [];
    for (let run = 0; run < MAX_ATTEMPTS + 1; run++) runs.push(await prewarmBank({ storage, db, apiKey: "k", fetchImpl: flaky, max: 1000 }));
    const paidForFirst = flaky.mock.calls.filter(([u, i]) => u.endsWith("/audio/speech") && JSON.parse(i.body).input === first).length;
    expect(paidForFirst).toBe(MAX_ATTEMPTS); // bounded, never more
    expect(runs.slice(0, MAX_ATTEMPTS - 1).every((r) => r.failure && /^provider:/.test(r.stopped))).toBe(true);
    expect(runs.at(-1).cursor).toMatchObject({ done: true }); // the scan finished
    expect((await speak({ ...base({ apiKey: "" }), storage })).status).toBe(200); // later items were voiced
    const rec = [...files.keys()].find((k) => k === passagePaths(first).rec);
    expect(JSON.parse(files.get(rec).toString()).reason).toMatch(/gave up after 5 attempts/);
  });

  it("leaves a passage waiting in the queue to the queue: never voiced twice, attempts counted once", async () => {
    const { storage, files } = fakeStorage();
    const db = fakeDb({ questions: [], case_studies: [], flashcards: [{ id: 4, front: "Potassium 2.9 mEq/L.", back: "Low." }] });
    await speak({ ...base({ apiKey: "" }), storage }); // card 4's front is queued
    const q = [...files.keys()].find((k) => k.startsWith("queue/"));
    files.set(q.replace(/^queue\//, "queue-retry/"), files.get(q)); files.delete(q); // ...and waiting to retry
    const f = fakeOpenAI();
    await prewarmBank({ storage, db, apiKey: "k", fetchImpl: f, max: 1000 });
    expect(f.mock.calls.some(([u, i]) => u.endsWith("/audio/speech") && JSON.parse(i.body).input === "Potassium 2.9 milliequivalents per liter.")).toBe(false);
  });

  it("does not voice the bank in a run where the queue hit an outage", async () => {
    const { storage } = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage });
    const f = vi.fn(async () => ({ ok: false, status: 500 }));
    const r = await runJob({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: f, max: 50, log: () => {} });
    expect(r.queue.operational).toBe(true);
    expect(r.bank.stopped).toBe("skipped");
    expect(f).toHaveBeenCalledTimes(1);
    expect(r.failed).toBe(true);
  });

  it("treats an unreadable check record as storage trouble: no new purchase, the run fails", async () => {
    const { storage, files } = fakeStorage();
    // prewarm once so records exist, then make record reads fail
    await prewarmBank({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 1000 });
    files.delete("prewarm/cursor.json");
    const real = storage.from(BUCKET);
    const unreadable = { ...storage, from: () => ({ ...real, download: (p) => (/^Joanna\/.*\.json$/.test(p) ? Promise.resolve({ data: null, error: { message: "Internal server error", statusCode: "500" } }) : real.download(p)) }) };
    const f = fakeOpenAI();
    const w = await prewarmBank({ storage: unreadable, db: fakeDb(BANK), apiKey: "k", fetchImpl: f, max: 1000 });
    expect(w.failure).toBe(true);
    expect(w.stopped).toMatch(/^storage:/);
    expect(f).not.toHaveBeenCalled();
    // the route says unavailable, and queues nothing
    expect((await speak({ ...base({ apiKey: "" }), storage: unreadable })).status).toBe(503);
  });

  it("stops without paying when today's spending is used up", async () => {
    const { storage } = fakeStorage();
    const f = fakeOpenAI();
    const r = await prewarmBank({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: f, max: 1000, limits: { user: 300, admission: 0, spend: 0 } });
    expect(r).toMatchObject({ budget: true, voiced: 0 });
    expect(f).not.toHaveBeenCalled();
  });
});

describe("account and setup failures, shared spending, and the run's outcome", () => {
  const BANK = { questions: [ROW], case_studies: [], flashcards: [] };
  for (const status of [401, 403, 404]) {
    it(`records nothing when the provider answers ${status}, and voices the passage once the account works`, async () => {
      const { storage, files } = fakeStorage();
      const broken = vi.fn(async () => ({ ok: false, status }));
      expect((await speak({ ...base(), storage, fetchImpl: broken })).status).toBe(202); // queued, not lost
      await speak({ ...base({ apiKey: "" }), storage });
      const r = await drainQueue({ storage, apiKey: "k", fetchImpl: broken, log: () => {} });
      expect(r.service).toBeTruthy();
      expect([...files.keys()].filter((k) => k.startsWith("Joanna/"))).toEqual([]);
      expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toHaveLength(1);
      const fixed = await drainQueue({ storage, apiKey: "k", fetchImpl: fakeOpenAI(), log: () => {} });
      expect(fixed.voiced).toBe(1);
    });
  }

  it("reconsiders a provider refusal after a week", async () => {
    const { storage } = fakeStorage();
    const t0 = Date.UTC(2026, 9, 29, 16);
    expect((await speak({ ...base(), storage, fetchImpl: vi.fn(async () => ({ ok: false, status: 400 })), now: t0 })).status).toBe(422);
    expect((await speak({ ...base(), storage, fetchImpl: fakeOpenAI(), now: t0 + 86400000 })).status).toBe(422);
    expect((await speak({ ...base(), storage, fetchImpl: fakeOpenAI(), now: t0 + (REJECTION_DAYS + 1) * 86400000 })).status).toBe(200);
  });

  it("stops after three refusals in a row: that is a setup problem, not three bad passages", async () => {
    const { storage, files } = fakeStorage();
    const segs = [["stem", "Which value is the priority?"], ["opt0", "Potassium 2.9 milliequivalents per liter."], ["opt1", "Sodium 138 milliequivalents per liter."], ["instruction", "Choose one answer."]];
    for (const [seg, text] of segs) await speak({ ...base({ apiKey: "", ref: REF, seg, text }), storage });
    const r = await drainQueue({ storage, apiKey: "k", fetchImpl: vi.fn(async () => ({ ok: false, status: 400 })), log: () => {} });
    expect(r.rejected).toBe(3);
    expect(r.service).toMatch(/3 refusals in a row/);
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toHaveLength(new Set(itemParts("question", ROW).map((x) => x.text)).size - 3);
  });

  it("counts live and scheduled syntheses against ONE app-wide cap", async () => {
    const { storage, files } = fakeStorage();
    const limits = { user: 100, admission: 100, spend: 2 };
    const now = Date.UTC(2026, 9, 29, 16);
    await speak({ ...base({ apiKey: "", ...Q2 }), storage, limits, now });
    await drainQueue({ storage, apiKey: "k", fetchImpl: fakeOpenAI(), limits, now: () => now, log: () => {} }); // 1 paid
    const f = fakeOpenAI();
    expect((await speak({ ...base(), storage, fetchImpl: f, limits, now })).status).toBe(200); // 1 paid: the cap is reached
    expect((await speak({ ...base({ ...Q3 }), storage, fetchImpl: f, limits, now })).status).toBe(429);
    expect([...files.keys()].filter((k) => /\/spend\/\d+$/.test(k))).toHaveLength(2);
  });

  it("uses the shared LIMITS by default, the same values as the route", async () => {
    const { storage } = fakeStorage();
    const { lines } = await runJob({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 1, log: () => {} });
    expect(lines.join("\n")).toContain(`cap ${LIMITS.spend} a day`);
    expect(Object.isFrozen(LIMITS)).toBe(true);
  });

  it("fails the run when the provider fails while voicing the bank, even with an empty queue", async () => {
    const { storage } = fakeStorage();
    const r = await runJob({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: vi.fn(async () => ({ ok: false, status: 503 })), max: 10, log: () => {} });
    expect(r.failed).toBe(true);
    expect(r.bank.stopped).toMatch(/^provider:/);
  });

  it("fails the run on storage trouble while voicing the bank", async () => {
    const { storage, files } = fakeStorage();
    const real = storage.from(BUCKET);
    const flaky = { ...real, upload: async (path, body, opts) => (path === "prewarm/cursor.json" ? { error: { message: "Internal error" } } : real.upload(path, body, opts)) };
    const broken = { ...storage, from: () => flaky };
    const r = await runJob({ storage: broken, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 1000, log: () => {} });
    expect(r.failed).toBe(true);
    expect(files.size).toBeGreaterThan(0);
  });

  it("fails the run for a single queued provider failure, even when the bank has nothing left to do", async () => {
    const { storage } = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage });
    const r = await runJob({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: vi.fn(async () => ({ ok: false, status: 503 })), max: 1, log: () => {} });
    expect(r.queue).toMatchObject({ retried: 1, providerDown: false });
    expect(r.bank.stopped).toBe("skipped");
    expect(r.failed).toBe(true);
  });

  it("fails the run, with a storage diagnostic, when the spending counters are broken (not a full budget)", async () => {
    const good = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage: good.storage }); // queued while counters worked
    const real = good.storage.from(BUCKET);
    const brokenCounters = { ...real, list: async (dir, o) => (dir.includes("/spend") ? { data: null, error: { message: "Internal error" } } : real.list(dir, o)) };
    const storage = { ...good.storage, from: () => brokenCounters };
    const f = fakeOpenAI();
    const r = await runJob({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: f, max: 10, log: () => {} });
    expect(r.failed).toBe(true);
    expect(r.lines.join("\n")).toMatch(/storage: budget counters unavailable/);
    expect(r.lines.join("\n")).not.toMatch(/budget is used up/);
    expect(f).not.toHaveBeenCalled(); // still nothing spent
  });

  it("fails the run when the counters break while voicing the bank", async () => {
    const good = fakeStorage();
    const real = good.storage.from(BUCKET);
    const brokenCounters = { ...real, list: async (dir, o) => (dir.includes("/spend") ? { data: null, error: { message: "Internal error" } } : real.list(dir, o)) };
    const r = await runJob({ storage: { ...good.storage, from: () => brokenCounters }, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 10, log: () => {} });
    expect(r.failed).toBe(true);
    expect(r.bank.stopped).toMatch(/^storage:/);
  });

  it("fails the run when the usage folder cannot be listed for pruning", async () => {
    const { storage } = fakeStorage();
    const real = storage.from(BUCKET);
    const broken = { ...storage, from: () => ({ ...real, list: (dir, o) => (dir === "usage" ? Promise.resolve({ data: null, error: { message: "Internal error" } }) : real.list(dir, o)) }) };
    const r = await runJob({ storage: broken, db: fakeDb({ questions: [], case_studies: [], flashcards: [] }), apiKey: "k", fetchImpl: fakeOpenAI(), max: 5, log: () => {} });
    expect(r.failed).toBe(true);
    expect(r.lines.join("\n")).toMatch(/pruning: Could not list usage/);
  });

  it("asks for the next run only when it stopped at its own limit with work left", async () => {
    // the bank scan reached the run's limit: carry on
    expect((await runJob({ storage: fakeStorage().storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 2, log: () => {} })).more).toBe(true);
    // the queue alone used the whole run: carry on
    const busy = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage: busy.storage });
    expect((await runJob({ storage: busy.storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 1, log: () => {} })).more).toBe(true);
    // everything done: stop
    expect((await runJob({ storage: fakeStorage().storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 1000, log: () => {} })).more).toBe(false);
    // today's budget spent: stop until tomorrow
    expect((await runJob({ storage: fakeStorage().storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 50, limits: { user: 300, admission: 300, spend: 0 }, log: () => {} })).more).toBe(false);
    // a failed run that got nothing done (the provider is down): stop, so an outage never loops
    const down = await runJob({ storage: fakeStorage().storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: vi.fn(async () => ({ ok: false, status: 503 })), max: 50, log: () => {} });
    expect(down.failed).toBe(true);
    expect(down.progress).toBe(false);
    expect(down.more).toBe(false);
    // a failed run that still got work done (a brief blip): carry on, after the workflow's pause
    const ok = fakeOpenAI();
    let calls = 0;
    const flaky = vi.fn(async (url, init) => (++calls > 6 ? { ok: false, status: 503 } : ok(url, init)));
    const blip = await runJob({ storage: fakeStorage().storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: flaky, max: 50, log: () => {} });
    expect(blip.failed).toBe(true);
    expect(blip.progress).toBe(true);
    expect(blip.more).toBe(true);
    // the provider refuses every request after some work (a setup problem): never chain, whatever came before
    let n = 0;
    const refusing = vi.fn(async (url, init) => (++n > 6 ? { ok: false, status: 400 } : ok(url, init)));
    const setup = await runJob({ storage: fakeStorage().storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: refusing, max: 50, log: () => {} });
    expect(setup.failed).toBe(true);
    expect(setup.setup).toBe(true);
    expect(setup.more).toBe(false);
    // an account error while voicing the bank, after some work: never chain
    let m = 0;
    const revoked = vi.fn(async (url, init) => (++m > 6 ? { ok: false, status: 401 } : ok(url, init)));
    const account = await runJob({ storage: fakeStorage().storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: revoked, max: 50, log: () => {} });
    expect(account.progress).toBe(true);
    expect(account.setup).toBe(true);
    expect(account.more).toBe(false);
    // a storage failure that throws after some work (the cursor cannot be saved): the work still counts, carry on
    const cursorFails = fakeStorage();
    const cb = cursorFails.storage.from(BUCKET);
    const up = cb.upload;
    let voicedSoFar = 0;
    cb.upload = async (path, body, opts) => {
      if (path.endsWith(".mp3")) voicedSoFar++;
      if (path === "prewarm/cursor.json" && voicedSoFar > 0) return { error: { message: "Internal server error", statusCode: "500" } };
      return up(path, body, opts);
    };
    const thrown = await runJob({ storage: cursorFails.storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 50, log: () => {} });
    expect(thrown.failed).toBe(true);
    expect(thrown.progress).toBe(true);
    expect(thrown.more).toBe(true);
    // and refusals alone are never progress
    const refused = await runJob({ storage: fakeStorage().storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: vi.fn(async () => ({ ok: false, status: 400 })), max: 50, log: () => {} });
    expect(refused.progress).toBe(false);
    expect(refused.more).toBe(false);
  });

  it("stops starting passages when the run's time is up, and carries on in the next run", async () => {
    let t = Date.UTC(2026, 9, 30, 8);
    const clock = () => t;
    const slow = fakeOpenAI();
    const ticking = vi.fn(async (url, init) => { t += 60000; return slow(url, init); }); // every call takes a minute
    const r = await runJob({ storage: fakeStorage().storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: ticking, max: 200, now: clock, until: t + 5 * 60000, log: () => {} });
    expect(r.failed).toBe(false);
    expect(r.bank.stopped).toBe("max");
    expect(r.more).toBe(true);
    expect(ticking.mock.calls.length).toBeLessThanOrEqual(8); // no passage started after the limit (one may be in flight)
    // the queue alone running out of time also carries on
    const busy = fakeStorage();
    await speak({ ...base({ apiKey: "" }), storage: busy.storage });
    const q = await runJob({ storage: busy.storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 200, now: clock, until: t - 1, log: () => {} });
    expect(q.queue.timeUp).toBe(true);
    expect(q.more).toBe(true);
  });

  it("rides out a brief storage blip on any read: records, the queue, the cursor", async () => {
    const { storage } = fakeStorage();
    const bucket = storage.from(BUCKET);
    const download = bucket.download;
    const blipped = new Set();
    // the first read of every path times out once
    bucket.download = async (path) => (blipped.has(path) ? download(path) : (blipped.add(path), { data: null, error: { message: "The connection to the database timed out", statusCode: "544" } }));
    const r = await prewarmBank({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 5 });
    expect(r.failure).toBe(false);
    expect(r.stopped).toBe("max");
    expect(r.voiced).toBeGreaterThan(0);
  });

  it("checks the time before every passage, cached ones included, and keeps its place", async () => {
    const { storage, files } = fakeStorage();
    // voice the whole bank once
    await prewarmBank({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 1000 });
    // a new check version: the scan starts again over a bank that is all cached, and every record read takes a minute
    files.set("prewarm/cursor.json", Buffer.from(JSON.stringify({ kind: "verdicts", afterId: 0, check: CHECK_VERSION - 1 })));
    let t = Date.UTC(2026, 9, 30, 8);
    const bucket = storage.from(BUCKET);
    const download = bucket.download;
    let reads = 0;
    bucket.download = async (path) => { if (/^Joanna\/.*\.json$/.test(path)) { reads++; t += 60000; } return download(path); };
    const f = fakeOpenAI();
    const r = await prewarmBank({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: f, max: 1000, now: () => t, until: t + 3 * 60000 });
    expect(r.stopped).toBe("max");
    expect(reads).toBeLessThanOrEqual(4); // stopped at the time limit, not at the end of the bank
    expect(f).not.toHaveBeenCalled();
    expect(JSON.parse(files.get("prewarm/cursor.json").toString()).done).toBeFalsy(); // its place is kept for the next run
    // and each short run carries on from where the last one stopped, inside the group, until the scan moves on
    const seen = new Set();
    bucket.download = async (path) => { if (/^Joanna\/.*\.json$/.test(path)) { seen.add(path); t += 60000; } return download(path); };
    for (let run = 0; run < 40; run++) {
      const c = JSON.parse(files.get("prewarm/cursor.json").toString());
      if (c.kind !== "verdicts") break;
      await prewarmBank({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: f, max: 1000, now: () => t, until: t + 3 * 60000 });
    }
    expect(JSON.parse(files.get("prewarm/cursor.json").toString()).kind).not.toBe("verdicts"); // left the result lines behind
    expect(seen.size).toBeGreaterThanOrEqual(verdictPassages().length - 4); // reading new passages each run, not the same ones
  });

  it("resumes inside an item only if it is the same item with the same passage there; otherwise starts that item from the top", async () => {
    const groupKeyOf = (texts) => createHash("sha256").update(texts.map((t) => passagePaths(t).key).join("\n")).digest("hex").slice(0, 32);
    const Q = (id, n) => ({ ...ROW, id, stem: `Stem of ${id}?`, options: Array.from({ length: n }, (_, k) => `Option ${id}.${k} words`), rationale: `Why ${id}.` });
    const bank = (questions) => ({ questions, case_studies: [], flashcards: [] });
    const voicedTexts = (f) => f.mock.calls.filter(([u]) => u.endsWith("/audio/speech")).map(([, i]) => JSON.parse(i.body).input);
    // the result lines are already done; question 100 was stopped at its 5th passage
    for (const [label, mutate, expectFirst] of [
      ["withdrawn", (qs) => qs.filter((q) => q.id !== 100), "Stem of 101?"],
      ["edited", (qs) => qs.map((q) => (q.id === 100 ? { ...q, options: q.options.map((o) => `${o} (revised)`) } : q)), "Stem of 100?"],
      // only a passage BEFORE the saved one changes; the saved passage itself is the same
      ["stem edited", (qs) => qs.map((q) => (q.id === 100 ? { ...q, stem: "Revised stem of 100?" } : q)), "Revised stem of 100?"],
    ]) {
      const { storage, files } = fakeStorage();
      const questions = [Q(100, 6), Q(101, 3)];
      const stopAt = itemPassages("question", questions[0])[4];
      files.set("prewarm/cursor.json", Buffer.from(JSON.stringify({ kind: "question", afterId: 99, at: 4, atItem: "question 100", atKey: groupKeyOf(itemPassages("question", questions[0])), check: CHECK_VERSION, voice: TTS.voice, order: 2 })));
      const f = fakeOpenAI();
      await prewarmBank({ storage, db: fakeDb(bank(mutate(questions))), apiKey: "k", fetchImpl: f, max: 1000 });
      expect(voicedTexts(f)[0], label).toBe(expectFirst); // from the top of that item: nothing skipped
      expect(voicedTexts(f), label).toEqual(expect.arrayContaining(itemPassages("question", questions[1])));
    }
    // the same item, unchanged: carries on at the saved passage
    const { storage, files } = fakeStorage();
    const q = Q(100, 6);
    const parts = itemPassages("question", q);
    files.set("prewarm/cursor.json", Buffer.from(JSON.stringify({ kind: "question", afterId: 99, at: 4, atItem: "question 100", atKey: groupKeyOf(parts), check: CHECK_VERSION, voice: TTS.voice, order: 2 })));
    const f = fakeOpenAI();
    await prewarmBank({ storage, db: fakeDb(bank([q])), apiKey: "k", fetchImpl: f, max: 1000 });
    expect(voicedTexts(f)[0]).toBe(parts[4]);
  });

  it("voices case studies and cards before the rest of the questions, then resumes the questions where they were", async () => {
    const { storage, files } = fakeStorage();
    const Q = (id) => ({ ...ROW, id, stem: `Stem of ${id}?`, options: [`Option ${id}.0 words`, `Option ${id}.1 words`], rationale: `Why ${id}.` });
    const card = { id: 7, front: "Front of card seven.", back: "Back of card seven." };
    const bank = { questions: [Q(50), Q(100), Q(101)], case_studies: [], flashcards: [card] };
    // a cursor saved under the old order: questions first, stopped after question 99
    files.set("prewarm/cursor.json", Buffer.from(JSON.stringify({ kind: "question", afterId: 99, check: CHECK_VERSION, voice: TTS.voice })));
    const f = fakeOpenAI();
    await prewarmBank({ storage, db: fakeDb(bank), apiKey: "k", fetchImpl: f, max: 1000 });
    const voiced = f.mock.calls.filter(([u]) => u.endsWith("/audio/speech")).map(([, i]) => JSON.parse(i.body).input);
    expect(voiced.slice(0, 2)).toEqual(itemPassages("card", card)); // the card first
    expect(voiced).toEqual(expect.arrayContaining(itemPassages("question", Q(100))));
    expect(voiced).not.toEqual(expect.arrayContaining([`Stem of 50?`])); // already past it: not walked again
    expect(JSON.parse(files.get("prewarm/cursor.json").toString())).toMatchObject({ done: true });
  });

  it("passes the run when work simply stops at the run's limit or today's budget", async () => {
    const { storage } = fakeStorage();
    expect((await runJob({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 2, log: () => {} })).failed).toBe(false);
    expect((await runJob({ storage, db: fakeDb(BANK), apiKey: "k", fetchImpl: fakeOpenAI(), max: 50, limits: { user: 300, admission: 300, spend: 0 }, log: () => {} })).failed).toBe(false);
  });
});

describe("long parts", () => {
  it("splits a long rationale at sentence ends into pieces that share the part's id", () => {
    const sentenceText = "The client needs careful reassessment of potassium after each replacement dose. ";
    const long = { ...ROW, rationale: sentenceText.repeat(30).trim() };
    const fb = questionFeedbackSegments(long, { correct: false, points: 0, max: 1 });
    const parts = fb.filter((x) => partOf(x.id) === "rationale");
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((x) => x.id)).toEqual(parts.map((_, i) => (i ? `rationale~${i + 1}` : "rationale")));
    for (const x of parts) { expect(x.text.length).toBeLessThanOrEqual(PART_MAX); expect(x.text).toMatch(/\.$/); }
    expect(parts.map((x) => x.text).join(" ")).toBe(`Rationale. ${long.rationale}`);
    // and the server accepts every piece
    for (const x of parts) expect(validRequest({ kind: "question", id: 7, part: "feedback", result: { correct: false, points: 0, max: 1 } }, x.id, x.text)).toBe(true);
  });
});

describe("server voice: daily budgets", () => {
  it("holds a student to the limit when many requests arrive at once", async () => {
    const f = fakeOpenAI(), { storage, files } = fakeStorage();
    const limits = { user: 2, admission: 100, spend: 100 };
    // three different items, each asked for five times, all at once, before any is queued
    const items = [Q1, Q2, Q3];
    const out = await Promise.all(Array.from({ length: 15 }, (_, i) => speak({ ...base({ apiKey: "", ...items[i % 3] }), storage, fetchImpl: f, limits })));
    // exactly two items admitted (two slots), every request for them answered 202; the third item refused in full
    expect([...files.keys()].filter((k) => /\/u-[0-9a-f]+\/\d+$/.test(k))).toHaveLength(2);
    const byItem = items.map((it) => out.filter((_, i) => items[i % 3] === it).map((r) => r.status));
    expect(byItem.filter((st) => st.every((x) => x === 202))).toHaveLength(2);
    expect(byItem.filter((st) => st.every((x) => x === 429))).toHaveLength(1);
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toHaveLength(2);
    expect(f).not.toHaveBeenCalled();
  });

  it("holds the app-wide limit across many students at once", async () => {
    const { storage, files } = fakeStorage();
    const limits = { user: 10, admission: 4, spend: 4 };
    const out = await Promise.all(Array.from({ length: 12 }, (_, i) => speak({ ...base({ apiKey: "", userId: `u${i}`, ...CARD(100 + i, `Card ${100 + i}.`) }), storage, limits })));
    expect([...files.keys()].filter((k) => /\/all\/\d+$/.test(k))).toHaveLength(4);
    expect(out.filter((r) => r.status === 202)).toHaveLength(4);
    expect(out.filter((r) => r.status === 429)).toHaveLength(8);
  });

  it("queues every part of an item together, under one claim, when its parts are asked for at once", async () => {
    const { storage, files } = fakeStorage();
    const parts = questionSegments(ROW);
    const out = await Promise.all(parts.map((p) => speak({ ...base({ apiKey: "", ref: REF, seg: p.id, text: p.text }), storage })));
    expect(out.map((r) => r.status)).toEqual(parts.map(() => 202));
    // every part of the item: the question AND its explanation, under one claim
    const whole = new Set(itemParts("question", ROW).map((x) => x.text));
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toHaveLength(whole.size);
    expect(whole.size).toBeGreaterThan(parts.length);
    expect([...files.keys()].filter((k) => /\/u-[0-9a-f]+\/\d+$/.test(k))).toHaveLength(1); // one claim for the whole item
  });

  it("refuses every part of an item, and queues none, when the student has no claim left", async () => {
    const { storage, files } = fakeStorage();
    const limits = { user: 1, admission: 100, spend: 100 };
    await speak({ ...base({ apiKey: "", ...CARD(100, "Card 100.") }), storage, limits }); // the day's one claim, on another item
    const parts = questionSegments(ROW);
    const out = await Promise.all(parts.map((p) => speak({ ...base({ apiKey: "", ref: REF, seg: p.id, text: p.text }), storage, limits })));
    expect(out.map((r) => r.status)).toEqual(parts.map(() => 429));
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toHaveLength(1); // only the earlier card
  });

  describe("an item claim whose request died part-way", () => {
    const markerOf = (files) => [...files.keys()].find((k) => /\/items\/[0-9a-f]{32}$/.test(k));
    const saved = { ...CLAIM_WAIT };
    beforeEach(() => { CLAIM_WAIT.tries = 3; CLAIM_WAIT.ms = 5; });
    afterEach(() => Object.assign(CLAIM_WAIT, saved));

    async function abandoned(files, storage, t) {
      // a first request claims the item, then its process ends before confirming
      await speak({ ...base({ apiKey: "" }), storage, now: t });
      const m = markerOf(files);
      files.set(m, Buffer.from(`pending:${t}`));
      for (const k of [...files.keys()]) if (/^queue(-retry)?\//.test(k) || /\/(u-[0-9a-f]+|all)\/\d+$/.test(k)) files.delete(k);
      return m;
    }

    it("is taken over after its lease, and the item is queued with a slot claimed", async () => {
      const { storage, files } = fakeStorage();
      const t = Date.UTC(2026, 9, 29, 16);
      const m = await abandoned(files, storage, t);
      const out = await speak({ ...base({ apiKey: "" }), storage, now: t + CLAIM_LEASE_MS + 1000 });
      expect(out.status).toBe(202);
      expect(files.get(m).toString()).toBe("ok");
      expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toHaveLength(1);
      expect([...files.keys()].filter((k) => /\/u-[0-9a-f]+\/\d+$/.test(k))).toHaveLength(1); // the caps still count it
    });

    it("is not taken over while its lease runs, and the request says the voice is unavailable for now", async () => {
      const { storage, files } = fakeStorage();
      const t = Date.UTC(2026, 9, 29, 16);
      await abandoned(files, storage, t);
      const out = await speak({ ...base({ apiKey: "" }), storage, now: t + 1000 });
      expect(out.status).toBe(503);
      expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toEqual([]);
    });

    it("is taken over by exactly one of many requests, and still respects the caps", async () => {
      const { storage, files } = fakeStorage();
      const t = Date.UTC(2026, 9, 29, 16);
      await abandoned(files, storage, t);
      const later = t + CLAIM_LEASE_MS + 1000;
      const out = await Promise.all(Array.from({ length: 6 }, () => speak({ ...base({ apiKey: "" }), storage, now: later })));
      expect(out.every((r) => r.status === 202)).toBe(true);
      expect([...files.keys()].filter((k) => k.includes(".takeover-"))).toHaveLength(1);
      expect([...files.keys()].filter((k) => /\/u-[0-9a-f]+\/\d+$/.test(k))).toHaveLength(1);
    });

    it("is refused in full when the taker has no slot left", async () => {
      const { storage, files } = fakeStorage();
      const t = Date.UTC(2026, 9, 29, 16);
      const m = await abandoned(files, storage, t);
      const out = await speak({ ...base({ apiKey: "" }), storage, now: t + CLAIM_LEASE_MS + 1000, limits: { user: 0, admission: 100, spend: 100 } });
      expect(out.status).toBe(429);
      expect(files.has(m)).toBe(false);
      expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toEqual([]);
    });
  });

  it("queues the whole item from one request: the card's back, the question's explanation, every case step", async () => {
    const { storage, files } = fakeStorage();
    const card = { id: 4, front: "Potassium 2.9 mEq/L.", back: "Low." };
    const CASE = { id: 3, title: "Sepsis", intro: "A client.", vitals: [], labs: [], note: "", steps: [{ stem: "Which cue?", options: ["HR"], type: "mc", answer: 0, rationale: "HR." }, { stem: "Which action?", options: ["Fluids"], type: "mc", answer: 0, rationale: "Fluids." }] };
    const readItem = async (kind, id) => (kind === "card" ? card : kind === "case" ? CASE : readBank(kind, id));
    const queuedTexts = () => [...files.keys()].filter((k) => k.startsWith("queue/")).map((k) => JSON.parse(files.get(k).toString()).text);
    // a card's front only
    await speak({ ...base({ apiKey: "", readItem, ref: { kind: "card", id: 4, part: "front" }, seg: "card-front", text: "Potassium 2.9 milliequivalents per liter." }), storage });
    expect(queuedTexts()).toContain("Answer. Low.");
    // a question's stem only
    await speak({ ...base({ apiKey: "", ref: REF, seg: "stem", text: "Which value is the priority?" }), storage });
    expect(queuedTexts()).toContain("Rationale. Low potassium risks dysrhythmias.");
    // a case's introduction only
    await speak({ ...base({ apiKey: "", readItem, ref: { kind: "case", id: 3, part: "intro" }, seg: "case-title", text: "Sepsis." }), storage });
    expect(queuedTexts()).toEqual(expect.arrayContaining(["Which action?", "Rationale. Fluids."]));
    // and every queued entry carries the reference it is read under
    for (const k of [...files.keys()].filter((x) => x.startsWith("queue/"))) {
      const e = JSON.parse(files.get(k).toString());
      expect(validRequest(e.ref, e.seg, e.text)).toBe(true);
    }
  });

  it("counts one claim per bank item: question and explanation, both card sides, every case step", async () => {
    const { storage, files } = fakeStorage();
    const limits = { user: 1, admission: 100, spend: 100 };
    const ask = (ref, parts) => Promise.all(parts.map((p) => speak({ ...base({ apiKey: "", ref, seg: p.id, text: p.text }), storage, limits })));
    // a question, then its explanation
    const qr = await ask(REF, questionSegments(ROW));
    const result = { correct: false, points: 0, max: 1 };
    const fr = await ask({ ...REF, part: "feedback", result }, questionFeedbackSegments(ROW, result));
    expect([...qr, ...fr].every((r) => r.status === 202)).toBe(true);
    expect([...files.keys()].filter((k) => /\/u-[0-9a-f]+\/\d+$/.test(k))).toHaveLength(1);
  });

  it("lets a card's back and every case step reuse the item's one claim", async () => {
    const { storage, files } = fakeStorage();
    const limits = { user: 2, admission: 100, spend: 100 };
    const CASE = { id: 3, title: "Sepsis", intro: "A client.", vitals: [["HR", "118"]], labs: [], note: "Confused.", steps: [{ stem: "Which cue?", options: ["HR", "Temp"], type: "mc", answer: 0, rationale: "HR." }, { stem: "Which action?", options: ["Fluids", "Wait"], type: "mc", answer: 0, rationale: "Fluids." }] };
    const card = { id: 4, front: "Potassium 2.9 mEq/L.", back: "Low." };
    const readItem = async (kind, id) => (kind === "case" && id === 3 ? CASE : kind === "card" && id === 4 ? card : readBank(kind, id));
    const ask = (ref, parts) => Promise.all(parts.map((p) => speak({ ...base({ apiKey: "", ref, seg: p.id, text: p.text, readItem }), storage, limits })));
    const out = [
      ...(await ask({ kind: "card", id: 4, part: "front" }, cardSegments(card, false))),
      ...(await ask({ kind: "card", id: 4, part: "back" }, cardSegments(card, true))),
      ...(await ask({ kind: "case", id: 3, part: "intro" }, caseIntroSegments(CASE))),
      ...(await ask({ kind: "case", id: 3, part: "step", step: 0 }, caseStepSegments(CASE.steps[0]))),
      ...(await ask({ kind: "case", id: 3, part: "step", step: 1 }, caseStepSegments(CASE.steps[1]))),
    ];
    expect(out.every((r) => r.status === 202)).toBe(true);
    expect([...files.keys()].filter((k) => /\/u-[0-9a-f]+\/\d+$/.test(k))).toHaveLength(2); // the card, the case
  });

  it("says an item will wait for tomorrow when today's voicing budget is spent", async () => {
    const { storage, files } = fakeStorage();
    const now = Date.UTC(2026, 9, 29, 16);
    const limits = { user: 10, admission: 10, spend: 2 };
    files.set("usage/2026-10-29/spend/00000", Buffer.from("1"));
    expect((await speak({ ...base({ apiKey: "" }), storage, limits, now })).body).toEqual({ queued: true });
    files.set("usage/2026-10-29/spend/00001", Buffer.from("1")); // the bank pre-voicing used up today's budget
    expect((await speak({ ...base({ apiKey: "", ...Q2 }), storage, limits, now })).body).toEqual({ queued: true, after: "tomorrow" });
    expect((await speak({ ...base({ apiKey: "" }), storage, limits, now })).body).toEqual({ queued: true, after: "tomorrow" }); // already queued
  });

  describe("one synthesis per passage at a time", () => {
    const saved = { ...PASSAGE_WAIT };
    beforeEach(() => { PASSAGE_WAIT.tries = 40; PASSAGE_WAIT.ms = 5; });
    afterEach(() => Object.assign(PASSAGE_WAIT, saved));

    it("pays once when two students ask for the same passage at the same time, and both hear it", async () => {
      const { storage } = fakeStorage();
      const f = fakeOpenAI();
      const out = await Promise.all([speak({ ...base(), storage, fetchImpl: f }), speak({ ...base({ userId: "u2" }), storage, fetchImpl: f })]);
      expect(out.map((r) => r.status)).toEqual([200, 200]);
      expect(speechCalls(f)).toBe(1);
    });

    it("takes over a claim whose request died, after its lease", async () => {
      const { storage, files } = fakeStorage();
      let t = Date.UTC(2026, 9, 29, 16);
      const dead = await claimPassage(storage, Q1.text, () => t);
      expect(dead.state).toBe("mine"); // and then that request died
      expect((await claimPassage(storage, Q1.text, () => t + 1000)).state).toBe("busy");
      t += PASSAGE_LEASE_MS + 1000;
      const f = fakeOpenAI();
      expect((await speak({ ...base(), storage, fetchImpl: f, now: t })).status).toBe(200);
      expect(speechCalls(f)).toBe(1);
      // the dead claim, and the one that took over from it, marked finished
      const claims = [...files.keys()].filter((k) => k.startsWith("claims/")).sort();
      expect(claims).toHaveLength(3);
      expect(claims[0]).toBe(dead.path);
      expect(claims[2]).toMatch(/\/000000000002\.done$/);
    });

    it("does not start a call that would run past the claim's end of work", async () => {
      expect(PASSAGE_WORK_MS).toBeLessThan(PASSAGE_LEASE_MS);
      const f = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer }));
      const r = await makeChecked({ text: Q1.text, fetchImpl: f, deadline: 1000, timeOf: () => 1000 });
      expect(r).toMatchObject({ final: false, errorKind: "transient" });
      expect(f).not.toHaveBeenCalled();
    });

    it("aborts a provider call still running at the claim's end of work", async () => {
      const saved = { ...CALL };
      CALL.ms = 30; CALL.min = 1;
      try {
        const { storage } = fakeStorage();
        let signal = null;
        const hang = vi.fn((url, init) => { signal = init.signal; return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true })); });
        const r = await speak({ ...base(), storage, fetchImpl: hang });
        expect(signal?.aborted).toBe(true);
        expect(r.status).toBe(202); // the live call gave up; the passage is queued for the job
        expect(hang).toHaveBeenCalledTimes(1);
      } finally { Object.assign(CALL, saved); }
    });

    it("never lets two callers hold a passage, however a release and a takeover interleave", async () => {
      const { storage } = fakeStorage();
      let t = Date.UTC(2026, 9, 29, 16);
      // a storage view whose next claim upload waits until the test lets it go
      const gate = { hold: null };
      const paused = { ...storage, from: (b) => { const bk = storage.from(b); return { ...bk, upload: async (p, body, o) => { if (gate.hold && /^claims\/.*\/\d+$/.test(p)) { const h = gate.hold; gate.hold = null; await h; } return bk.upload(p, body, o); } }; } };
      const a = await claimPassage(storage, Q1.text, () => t);
      expect(a.state).toBe("mine");
      t += PASSAGE_LEASE_MS + 1000;
      // B reads A's lapsed claim, then pauses just before taking the next number
      let go; gate.hold = new Promise((r) => { go = r; });
      const bp = claimPassage(paused, Q1.text, () => t);
      await new Promise((r) => setTimeout(r, 0));
      // A's late release lands, and C takes the passage
      await releasePassage(storage, a);
      const c = await claimPassage(storage, Q1.text, () => t);
      expect(c.state).toBe("mine");
      // B resumes: the number it meant to take is gone
      go();
      expect((await bp).state).toBe("busy");
      // while C holds it, everyone else waits; once C finishes, one caller gets the next number
      expect((await claimPassage(storage, Q1.text, () => t + 1000)).state).toBe("busy");
      await releasePassage(storage, c);
      const [d, e] = await Promise.all([claimPassage(storage, Q1.text, () => t + 2000), claimPassage(storage, Q1.text, () => t + 2000)]);
      expect([d.state, e.state].sort()).toEqual(["busy", "mine"]);
      // and two callers racing to take over a lapsed claim: exactly one wins
      t += 3 * PASSAGE_LEASE_MS;
      const [f, g] = await Promise.all([claimPassage(storage, Q1.text, () => t), claimPassage(storage, Q1.text, () => t)]);
      expect([f.state, g.state].sort()).toEqual(["busy", "mine"]);
    });

    it("the voice job removes old claims a day later, keeping each passage's newest so numbers never restart", async () => {
      const { storage, files } = fakeStorage();
      const t = Date.UTC(2026, 9, 29, 16);
      const old1 = await claimPassage(storage, Q1.text, () => t - 3 * 86400000);
      await releasePassage(storage, old1);
      const old2 = await claimPassage(storage, Q1.text, () => t - 2 * 86400000);
      await releasePassage(storage, old2);
      const live = await claimPassage(storage, "Sodium 138 milliequivalents per liter.", () => t);
      await pruneUsage({ storage, now: t });
      expect(files.has(old1.path)).toBe(false);
      expect(files.has(`${old1.path}.done`)).toBe(false);
      expect(files.has(old2.path)).toBe(true);
      expect(files.has(live.path)).toBe(true);
      const next = await claimPassage(storage, Q1.text, () => t);
      expect(next.path).toMatch(/\/000000000003$/);
    });

    it("bounds claim cleanup per run however large the library, and still reaches every folder", async () => {
      const { storage, files } = fakeStorage();
      const t = Date.UTC(2026, 9, 29, 16);
      // 1,000 voiced passages, each with its one finished claim
      for (let i = 0; i < 1000; i++) {
        files.set(`claims/marin-p${String(i).padStart(4, "0")}/000000000001`, Buffer.from(`${t - 5 * 86400000} x`));
        files.set(`claims/marin-p${String(i).padStart(4, "0")}/000000000001.done`, Buffer.from("1"));
      }
      // and one, near the end, with an older claim to remove
      const deep = "claims/marin-p0950";
      files.set(`${deep}/000000000002`, Buffer.from(`${t - 2 * 86400000} y`));
      // count every storage call a run makes
      let n = 0;
      const counted = { ...storage, from: (b) => { const bk = storage.from(b); return Object.fromEntries(Object.entries(bk).map(([k, f]) => [k, (...a) => { n++; return f(...a); }])); } };
      const perRun = [];
      for (let run = 0; run < 6 && files.has(`${deep}/000000000001`); run++) {
        n = 0;
        await pruneUsage({ storage: counted, now: t });
        perRun.push(n);
      }
      expect(files.has(`${deep}/000000000001`)).toBe(false); // reached, and cleaned
      expect(files.has(`${deep}/000000000001.done`)).toBe(false);
      expect(files.has(`${deep}/000000000002`)).toBe(true); // the newest stays
      expect(files.has("claims/marin-p0000/000000000001")).toBe(true); // a lone newest claim stays
      // a fixed bound per run: cursor, one folder page, one listing per folder, a few reads and removals
      for (const calls of perRun) expect(calls).toBeLessThanOrEqual(CLAIM_PRUNE.folders * 2 + 10);
      expect(Math.max(...perRun)).toBeLessThan(CLAIM_PRUNE.folders + 10); // single-claim folders are never read
    });

    it("the voice job leaves a passage being voiced live for its next run", async () => {
      const { storage, files } = fakeStorage();
      await speak({ ...base({ apiKey: "" }), storage });
      expect((await claimPassage(storage, Q1.text)).state).toBe("mine"); // a live request is voicing it
      const f = fakeOpenAI();
      const r = await drainQueue({ storage, apiKey: "k", fetchImpl: f, log: () => {} });
      expect(f).not.toHaveBeenCalled();
      expect(r.errors).toEqual([]);
      expect([...files.keys()].filter((k) => k.startsWith("queue/"))).toHaveLength(1);
    });
  });

  it("charges the synthesis to the Eastern day it is made", async () => {
    const { storage, files } = fakeStorage();
    const t = Date.UTC(2026, 9, 30, 3, 59, 50); // 11:59:50 p.m. Eastern, Oct 29
    expect((await speak({ ...base(), storage, fetchImpl: fakeOpenAI(), clock: () => t })).status).toBe(200);
    expect([...files.keys()].filter((k) => k.startsWith("usage/2026-10-29/spend/"))).toHaveLength(1);
    expect([...files.keys()].filter((k) => k.startsWith("usage/2026-10-30/spend/"))).toHaveLength(0);
  });

  it("refuses (and spends nothing) when the budget counters cannot be read or written, and says so as an outage, not a full budget", async () => {
    const f = fakeOpenAI(), { storage, files } = fakeStorage({ failCounters: true });
    expect((await speak({ ...base(), storage, fetchImpl: f })).status).toBe(503);
    expect((await speak({ ...base({ apiKey: "" }), storage, fetchImpl: f })).status).toBe(503);
    expect(f).not.toHaveBeenCalled();
    expect([...files.keys()].filter((k) => /^queue(-retry)?\//.test(k))).toEqual([]);
  });

  it("charges the one Polly call to the budget and saves the audio", async () => {
    const f = fakeOpenAI(), { storage, files } = fakeStorage();
    expect((await speak({ ...base(), storage, fetchImpl: f, limits: { user: 1, admission: 100, spend: 1 } })).status).toBe(200);
    expect(speechCalls(f)).toBe(1);
    expect([...files.keys()].some((k) => k.endsWith(".mp3"))).toBe(true);
  });

  it("counts a local calendar day in one fixed zone, never the UTC date", () => {
    // 11 p.m. Eastern on Oct 29 is already Oct 30 in UTC
    expect(quotaDay(Date.UTC(2026, 9, 30, 3, 0))).toBe("2026-10-29");
    expect(quotaDay(Date.UTC(2026, 9, 30, 5, 0))).toBe("2026-10-30");
    expect(QUOTA_TZ).toBe("America/New_York");
    expect(readFileSync(new URL("../api/_speak.js", import.meta.url), "utf8")).not.toMatch(/toISOString\(\)\.slice\(0, ?10\)/);
  });

  it("stops a student at their daily limit with no synthesis and no upload", async () => {
    const f = fakeOpenAI(), { storage, calls } = fakeStorage();
    const limits = { user: 1, admission: 100, spend: 100 };
    expect((await speak({ ...base(), storage, fetchImpl: f, limits })).status).toBe(200);
    calls.upload.length = 0;
    const other = { ...base({ ...Q2 }), storage, fetchImpl: f, limits };
    const out = await speak(other);
    expect(out.status).toBe(429);
    expect(speechCalls(f)).toBe(1);
    expect(calls.upload.filter((p) => !p.startsWith("claims/"))).toEqual([]); // only the passage claim, released again
    // another student still has room, and an already-checked passage is still served
    expect((await speak({ ...other, userId: "u2" })).status).toBe(200);
    expect((await speak({ ...base(), storage, fetchImpl: f, limits })).body.cached).toBe(true);
  });

  it("stops everyone at the app-wide daily limit", async () => {
    const f = fakeOpenAI(), { storage } = fakeStorage();
    const limits = { user: 100, admission: 1, spend: 1 };
    await speak({ ...base(), storage, fetchImpl: f, limits });
    const out = await speak({ ...base({ ...Q2, userId: "u9" }), storage, fetchImpl: f, limits });
    expect(out.status).toBe(429);
    expect(speechCalls(f)).toBe(1);
  });

  it("starts each day's budget fresh", async () => {
    const f = fakeOpenAI(), { storage } = fakeStorage();
    const limits = { user: 1, admission: 100, spend: 100 };
    const day1 = Date.UTC(2026, 9, 29, 16), day2 = Date.UTC(2026, 9, 30, 16);
    await speak({ ...base(), storage, fetchImpl: f, limits, now: day1 });
    const t = { ...base({ ...Q2 }), storage, fetchImpl: f, limits };
    expect((await speak({ ...t, now: day1 })).status).toBe(429);
    expect((await speak({ ...t, now: day2 })).status).toBe(200);
  });
});

describe("the app's voice client", () => {
  const okUrl = (n = { i: 0 }) => vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ url: `https://signed.example/${++n.i}` }) }));

  it("reuses a link while it is fresh and asks again before it expires", async () => {
    let clock = 0;
    const fetchImpl = okUrl();
    const v = makeVoiceClient({ fetchImpl, now: () => clock, token: async () => "t" });
    const a = await v.url(REF, "opt0", "x");
    expect(await v.url(REF, "opt0", "x")).toBe(a);
    clock = URL_TTL_MS + 1; // the page stayed open past the link's life
    const b = await v.url(REF, "opt0", "x");
    expect(b).not.toBe(a);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(URL_TTL_MS).toBeLessThan(SIGNED_SECONDS * 1000);
  });

  it("can force a fresh link (after a playback error)", async () => {
    const fetchImpl = okUrl();
    const v = makeVoiceClient({ fetchImpl, now: () => 0, token: async () => "t" });
    const a = await v.url(REF, "opt0", "x");
    expect(await v.url(REF, "opt0", "x", { fresh: true })).not.toBe(a);
  });

  it("remembers a part that is not voiced yet, so the next Listen does not ask again", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 202, json: async () => ({ queued: true }) }));
    const v = makeVoiceClient({ fetchImpl, now: () => 0, token: async () => "t" });
    await expect(v.url(REF, "stem", "S.")).rejects.toThrow();
    expect(v.peek(REF, "stem", "S.")).toEqual({ status: 202, after: undefined });
    await expect(v.url(REF, "stem", "S.")).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("frees a slot when the student moves on, and when a request never answers", async () => {
    const hanging = (url, init) => new Promise((resolve, reject) => {
      const stop = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      if (init?.signal?.aborted) { stop(); return; }
      init?.signal?.addEventListener("abort", stop, { once: true });
    });
    const fetchImpl = vi.fn(hanging);
    const v = makeVoiceClient({ fetchImpl, now: () => 0, token: async () => "t", fetchMs: 40 });
    const old = { kind: "question", id: 1, part: "question" };
    const stalled = [];
    for (let i = 0; i < 6; i++) stalled.push(v.url(old, `s${i}`, `words ${i}`).catch((e) => e.status));
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    const neu = { kind: "case", id: 2, part: "intro" };
    let nextFetch;
    const moved = new Promise((resolve) => { nextFetch = resolve; });
    fetchImpl.mockImplementation((url, init) => new Promise((resolve, reject) => {
      if (init?.signal?.aborted) { reject(new Error("aborted")); return; }
      nextFetch(() => resolve({ ok: true, status: 200, json: async () => ({ url: "https://signed.example/case" }) }));
    }));
    const next = v.url(neu, "intro", "The case begins.");
    const finish = await moved;
    finish();
    expect(fetchImpl).toHaveBeenCalledTimes(7);
    await expect(next).resolves.toBe("https://signed.example/case");
    expect(await Promise.all(stalled)).toEqual([0, 0, 0, 0, 0, 0]);
    fetchImpl.mockImplementation(hanging);
    const slow = v.url(neu, "step", "Next.").catch((e) => e.status);
    await new Promise((r) => setTimeout(r, 80));
    expect(await slow).toBe(0);
    expect(fetchImpl).toHaveBeenCalledTimes(8);
  });

  it("sends the item reference, part and words, never anything else", async () => {
    const fetchImpl = okUrl();
    await makeVoiceClient({ fetchImpl, now: () => 0, token: async () => "t" }).url(REF, "opt0", "x");
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ action: "speak", ref: REF, seg: "opt0", text: "x", token: "t" });
  });

  it("never auto-starts a reader that has been switched off", () => {
    expect(shouldAutoRead("case:12", true, 4)).toBe(true);
    expect(shouldAutoRead("off", true, 4)).toBe(false); // e.g. the case introduction after "Begin case"
    expect(shouldAutoRead("case:12", false, 4)).toBe(false);
    expect(shouldAutoRead("case:12", true, 0)).toBe(false);
  });
});

describe("one script for the screen and the server", () => {
  it("uses no lookbehind in the app's script: Safari before 16.4 cannot parse it, and the whole app would fail to load", () => {
    const src = readFileSync(new URL("../src/read-aloud-script.js", import.meta.url), "utf8");
    expect(src).not.toMatch(/\(\?<[=!]/);
  });

  it("builds the same words from a bank row as the screen shows", () => {
    expect(scriptFor(REF, ROW)).toEqual(questionSegments(ROW));
    const result = { correct: false, points: 0, max: 1 };
    expect(scriptFor({ kind: "question", id: 7, part: "feedback", result }, ROW).map((x) => x.text)).toEqual(["Incorrect.", "Rationale. Low potassium risks dysrhythmias."]);
    const cs = { title: "T", intro: "I.", vitals: [], labs: [], note: "", steps: [{ stem: "S?", options: ["a", "b"], type: "mc", answer: 0, rationale: "R." }] };
    expect(scriptFor({ kind: "case", id: 1, part: "step", step: 0 }, cs).map((x) => x.id)).toEqual(["stem", "instruction", "opt0", "opt1"]);
    expect(scriptFor({ kind: "card", id: 1, part: "back" }, { front: "F", back: "B" })).toEqual([{ id: "card-back", text: "Answer. B" }]);
  });

  it("accepts only results the screen can show", () => {
    expect(validResult({ correct: true, points: 1, max: 1 })).toBe(true);
    expect(validResult({ correct: false, points: 2, max: 4 })).toBe(true);
    expect(validResult({ correct: true, points: 0, max: 1 })).toBe(false);
    expect(validResult({ correct: false, points: 5, max: 4 })).toBe(false);
    expect(validResult({ correct: false, points: 0, max: 99 })).toBe(false);
  });
});

describe("the voice job workflow", () => {
  const wf = readFileSync(new URL("../../.github/workflows/pulsern-read-aloud.yml", import.meta.url), "utf8");
  it("runs only the default branch's code, in the paid environment, never on pull requests", () => {
    expect(wf).toContain("if: github.ref == 'refs/heads/main'");
    expect(wf).toContain("environment: pulsern-paid");
    expect(wf).not.toMatch(/pull_request/);
    expect(wf).toContain("persist-credentials: false");
    expect(wf).toMatch(/permissions:\s*\n\s*contents: read/);
  });
  it("runs the worker with a per-run limit, never cancelling a paid run midway", () => {
    expect(wf).toContain("node ops/read-aloud-worker.mjs");
    expect(wf).toContain("READ_ALOUD_MAX");
    expect(wf).toContain("READ_ALOUD_DAILY_USD");
    expect(wf).toContain("AWS_ACCESS_KEY_ID");
    expect(wf).toContain("AWS_SECRET_ACCESS_KEY");
    expect(wf).not.toContain("OPENAI_API_KEY");
    expect(wf).toContain("cancel-in-progress: false");
  });
  it("starts the next run itself only while the worker says there is more, on main, with no more than it needs", () => {
    expect(wf).toContain("if: always() && steps.voice.outputs.more == 'true'");
    expect(wf).toMatch(/if \[ "\$AFTER_FAILURE" = "true" \]; then sleep 600; fi/);
    // the worker stops starting passages in time for the pause and the next run to fit in the job
    const minutes = Number(/READ_ALOUD_MINUTES: "(\d+)"/.exec(wf)?.[1]);
    const timeout = Number(/timeout-minutes: (\d+)/.exec(wf)?.[1]);
    expect(minutes + 10 + 5).toBeLessThanOrEqual(timeout);
    expect(wf).toContain('gh workflow run pulsern-read-aloud.yml --ref main');
    expect(wf).toMatch(/permissions:\s*\n\s*contents: read\s*\n\s*actions: write/);
    expect(wf).not.toMatch(/contents: write|id-token|pull-requests: write/);
  });
});

describe("every part that can be read has something highlighted on screen", () => {
  /* A part refused by the voice check is shown, not voiced ("read this part
     on screen"), so every part id a script can produce must map to a
     highlighted element for its reader in App.jsx. */
  const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
  const exhibits = readFileSync(new URL("../src/exhibit-tabs.jsx", import.meta.url), "utf8");
  const family = (id) => partOf(id).replace(/\d+$/, "#");
  const target = (reader, fam) => {
    const lit = fam.includes("#") ? `ra(${reader}, \`${fam.replace("#", "${")}` : `ra(${reader}, "${fam}"`;
    if (fam === "exhibit#") return reader === "qReader" && app.includes("<ExhibitTabs tabs={ext.exhibit} reader={qReader} />") && exhibits.includes("ra(reader, `exhibit${i}`");
    return app.includes(lit) || (fam.startsWith("bt-") && app.includes(`ra(${reader}, \`bt-\${col.slot}\``)) || (fam.startsWith("card-") && app.includes(`ra(${reader}, show ? "card-back" : "card-front"`));
  };
  const types = [
    { ...ROW, type: "mc" }, { ...ROW, type: "sata", answer: [0] }, { ...ROW, type: "order", answer: [1, 0] },
    { type: "matrix", stem: "S.", extra: { rows: ["a"], columns: ["x", "y"] }, answer: [0] },
    { type: "cloze", stem: "S {0}.", extra: { dropdowns: [["a", "b"]] }, answer: [1] },
    { type: "bowtie", stem: "S.", extra: { actions: ["a"], conditions: ["c"], parameters: ["p"] }, answer: { actions: [0], condition: 0, parameters: [0] } },
    { type: "calc", stem: "S.", extra: { unit: "mL" }, answer: 1 },
    { type: "highlight", stem: "S.", extra: { tokens: ["t"] }, answer: [0] },
    { ...ROW, extra: { exhibit: [{ label: "Vitals", content: "BP 90/60" }] } },
  ];
  const WRONG = { correct: false, points: 0, max: 1 };
  it("the question reader and the explanation reader", () => {
    const q = new Set(types.flatMap((t) => questionSegments(t, { ...t, ...(t.extra ?? {}) }).map((x) => family(x.id))));
    const fb = new Set(types.flatMap((t) => questionFeedbackSegments(t, WRONG).map((x) => family(x.id))));
    expect([...q].filter((f) => !target("qReader", f))).toEqual([]);
    expect([...fb].filter((f) => !target("fbReader", f))).toEqual([]);
    expect(fb.has("correction")).toBe(true);
  });
  it("the case and flashcard readers", () => {
    const cs = { title: "T", intro: "I.", vitals: [["HR", "1"]], labs: [], note: "N.", steps: [{ stem: "S?", options: ["a"], type: "sata", answer: [0], rationale: "R." }] };
    expect(caseIntroSegments(cs).map((x) => family(x.id)).filter((f) => !target("introReader", f))).toEqual([]);
    expect(caseStepSegments(cs.steps[0]).map((x) => family(x.id)).filter((f) => !target("stepReader", f))).toEqual([]);
    expect(caseFeedbackSegments(cs.steps[0], WRONG).map((x) => family(x.id)).filter((f) => !target("caseFbReader", f))).toEqual([]);
    expect([...cardSegments({ front: "F", back: "B" }, false), ...cardSegments({ front: "F", back: "B" }, true)].map((x) => family(x.id)).filter((f) => !target("cardReader", f))).toEqual([]);
  });
});

describe("where read aloud appears", () => {
  const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
  it("is on practice questions, explanations, case studies and flashcards", () => {
    for (const label of ["Listen to the question", "Listen to the explanation", "Listen to the case", "Listen to this step", "Listen to the card", "Listen to the answer"]) expect(app).toContain(label);
  });
  it("is not in readiness exams", () => {
    const exam = readFileSync(new URL("../src/exam.jsx", import.meta.url), "utf8");
    expect(exam).not.toMatch(/read-aloud|useReadAloud|ReadAloudBar|speechSynthesis/);
  });
});
