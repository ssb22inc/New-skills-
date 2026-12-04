/* The isolation diagram is a concept explainer: it never outlines a row
   as "needed for this client" (Sol, rounds 1–5). */
import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isolation } from "../src/diagrams/isolation.jsx";
import { MATCHERS, proposePairs } from "../src/diagrams/match.js";

describe("no client-specific precaution is read from question text", () => {
  it.each([
    "A client has measles and a negative rubella test.",
    "A newborn has congenital infection caused by rubella virus.",
    "The client has head lice. Effective treatment was completed 48 hours ago.",
    "A client is admitted with suspected pulmonary tuberculosis.",
  ])("%s", (stem) => {
    expect(MATCHERS.isolation.extract(stem)).toBeNull();
    expect(proposePairs({ stem: `${stem} Which precautions should the nurse implement?`, options: [], rationale: "" }))
      .toEqual([{ d: "isolation", p: null }]);
  });
  /* PR #156 review: checking for the label alone would pass the old
     unlabelled outline too. Patient-specific params must change NOTHING. */
  it.each([["airborne"], ["contact"], ["droplet"], ["airborne", "contact"]])("draws the same diagram with params { types: %s } as with none", (...types) => {
    const draw = (params) => renderToStaticMarkup(React.createElement(isolation.Diagram, params === undefined ? {} : { params }));
    expect(draw({ types })).toBe(draw(undefined));
    expect(draw({ types })).not.toContain("Needed for this client");
  });
});

/* PR #133 review, finding 10: the overview listed chickenpox under airborne
   only; the contact requirement appeared only in the last step. */
describe("chickenpox is shown as airborne + contact wherever it appears", () => {
  it("in the static diagram, its description, the airborne step and the facts", async () => {
    const React = (await import("react")).default;
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { isolation } = await import("../src/diagrams/isolation.jsx");
    const html = renderToStaticMarkup(React.createElement(isolation.Diagram, {}));
    expect(html).toMatch(/chickenpox[^<]*<\/text>(?:<text[^>]*>)?\(\+\u00a0contact\)|chickenpox \(\+\u00a0contact\)/);
    expect(html).toMatch(/<desc[^>]*>[^<]*Chickenpox and disseminated zoster need airborne and contact precautions/);
    const step = isolation.steps.find((s) => s.key === "airborne");
    expect(step.caption).toMatch(/Chickenpox also needs contact precautions/);
    expect(step.narration).toMatch(/contact precautions/);
    expect(isolation.facts.join(" ")).toMatch(/airborne AND contact/);
  });
});

describe("step descriptions carry what the step shows (Sol, round 11)", () => {
  it("gives the contact step every example on its row", async () => {
    const { STEP_DESC } = await import("../src/diagrams/isolation.jsx");
    for (const name of ["MRSA", "VRE", "C. diff", "scabies", "head lice", "RSV", "congenital rubella"]) expect(STEP_DESC.contact).toContain(name);
    expect(isolation.steps.every((s) => typeof s.desc === "string" && s.desc.length > 20)).toBe(true);
  });
  it("is the image description in the player", async () => {
    const { Explainer } = await import("../src/explainer.jsx");
    const html = renderToStaticMarkup(React.createElement(Explainer, { diagram: isolation, startInPlayer: true, initialStep: 1 }));
    expect(html).toMatch(/<desc[^>]*>Contact: spread by touch\. [^<]*VRE[^<]*scabies/);
  });
});

/* Review of 2026-12-04 (isolation, major): "Chickenpox or zoster: cover
   lesions" hid the zoster rule. The diagram now shows, and narrates, when
   shingles needs airborne plus contact and when standard precautions do. */
describe("shingles (zoster) is not one answer", () => {
  it("shows all three cases on the diagram, in the player step, its caption and its narration", async () => {
    const React = (await import("react")).default;
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { isolation } = await import("../src/diagrams/isolation.jsx");
    const html = renderToStaticMarkup(React.createElement(isolation.Diagram, {}));
    const flat = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(flat).toMatch(/Disseminated: airborne and contact precautions/);
    expect(flat).toMatch(/Localized, immunocompromised client: airborne and contact precautions until dissemination is ruled out/);
    expect(flat).toMatch(/Localized, immunocompetent client: standard precautions, with the lesions covered/);
    const step = isolation.steps.find((s) => s.key === "zoster");
    expect(step, "a zoster step").toBeTruthy();
    expect(step.focus).toContain("zoster");
    for (const text of [step.caption, step.narration, step.desc]) {
      expect(text).toMatch(/disseminated/i);
      expect(text).toMatch(/immunocompromised/i);
      expect(text).toMatch(/immunocompetent/i);
      expect(text).toMatch(/standard precautions/i);
    }
    // the whole-diagram description carries it too
    expect(html).toMatch(/<desc[^>]*>[^<]*localized zoster in an immunocompetent client needs standard precautions/);
  });
  it("never says all shingles is airborne, and keeps lesion cover as the immunocompetent case only", async () => {
    const { isolation } = await import("../src/diagrams/isolation.jsx");
    const all = JSON.stringify([isolation.steps, isolation.facts]);
    expect(all).not.toMatch(/(?<!localized )zoster[^."]*needs? airborne(?! and contact)/i);
  });
  it("draws the panel inside the canvas, so no row or panel overlaps it", async () => {
    const React = (await import("react")).default;
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { isolation } = await import("../src/diagrams/isolation.jsx");
    const html = renderToStaticMarkup(React.createElement(isolation.Diagram, {}));
    const vb = Number(/viewBox="0 0 360 ([\d.]+)"/.exec(html)[1]);
    const ys = [...html.matchAll(/<rect[^>]*\by="([\d.]+)"[^>]*\bheight="([\d.]+)"/g)].map((m) => Number(m[1]) + Number(m[2]));
    expect(Math.max(...ys)).toBeLessThanOrEqual(vb);
  });
});
