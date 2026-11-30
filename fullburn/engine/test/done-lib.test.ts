import { describe, expect, it } from "vitest";
// @ts-expect-error — plain .mjs module, typed loosely on purpose
import { ENGINE_REQUIREMENTS, LIVE_BACKED, META_CANARY_NAMES, PHASE0_REQUIREMENTS, liveRequirementCondition, canaryIsStale, class2Condition, splitReportsByFamily, completionSentence, automatedGateAck, reviewerRoundCondition, isNonClaudeFamily, lintCondition, metaVerdict, mutateCondition, parseArgs, parseMutate, parseOwed, parseVitest, preflightRefusals, renderReport, reportPath, reviewerFamily, verdict } from "../scripts/done-lib.mjs";

/** THE COMPLETION CHECKER'S DECISIONS, DRIVEN (DONE.md §3).
 *
 * `done.mjs` is the only thing in this project allowed to say "complete", and
 * DONE.md §0 records that self-assessment has failed near-universally here. So
 * every decision it makes is a pure function with a negative case: a checker
 * whose only exercised inputs are passing ones is the r9 defect at the top
 * level. */
describe("done-lib — the completion checker cannot be talked into a verdict", () => {
  it("accepts exactly the two targets and one flag", () => {
    expect(parseArgs(["phase"])).toEqual({ target: "phase", skipMutate: false });
    expect(parseArgs(["--", "engine", "--skip-mutate"])).toEqual({ target: "engine", skipMutate: true });
    for (const bad of [[], ["phase0"], ["phase", "engine"], ["phase", "--force"], ["--skip-mutate"]]) {
      expect(parseArgs(bad).error, `${JSON.stringify(bad)} was accepted`).toMatch(/usage/);
    }
  });

  /** MUTATION: stop refusing a dirty tree, or a marker. */
  it("refuses a dirty tree and a mid-harness marker; accepts a clean one", () => {
    expect(preflightRefusals({ porcelain: "", markerExists: false })).toEqual([]);
    // X7-01: a link in the protected tree refuses the run, naming it.
    expect(preflightRefusals({ porcelain: "", markerExists: false, regularFiles: { ok: false, reason: "fullburn/x (mode 120000, a symlink)" } })).toEqual(["fullburn/x (mode 120000, a symlink)"]);
    expect(preflightRefusals({ porcelain: "", markerExists: false, regularFiles: null as never }).length, "an unknown regular-file result was read as clean").toBe(1);
    expect(preflightRefusals({ porcelain: "?? x.ts\n", markerExists: false }).join(" ")).toMatch(/dirty/);
    expect(preflightRefusals({ porcelain: " M fullburn/PHASE\n", markerExists: false }).join(" ")).toMatch(/dirty/);
    expect(preflightRefusals({ porcelain: "", markerExists: true }).join(" ")).toMatch(/marker/);
    expect(preflightRefusals({ porcelain: "\n\n", markerExists: false })).toEqual([]);
  });

  it("reads vitest's summary and returns null for anything else", () => {
    expect(parseVitest("      Tests  407 passed (407)\n")).toEqual({ failed: 0, passed: 407, skipped: 0, total: 407 });
    expect(parseVitest("      Tests  3 failed | 404 passed (407)\n")).toEqual({ failed: 3, passed: 404, skipped: 0, total: 407 });
    // The shape a `-t`-filtered run prints; unread, every filtered condition was "unparseable".
    expect(parseVitest("      Tests  2 passed | 405 skipped (407)\n")).toEqual({ failed: 0, passed: 2, skipped: 405, total: 407 });
    expect(parseVitest("      Tests  1 failed | 1 passed | 405 skipped (407)\n")).toEqual({ failed: 1, passed: 1, skipped: 405, total: 407 });
    expect(parseVitest("no summary here")).toBe(null);
    expect(parseVitest("")).toBe(null);
  });

  /** MUTATION: drop the meta-check requirement from mutateCondition. */
  it("the harness counts only when BOTH canaries reported in the same run", () => {
    const good = "  ok   negative canary — a comment-only edit must SURVIVE  |  got SURVIVED\n  ok   negative canary — a comment REWRITE (from-text removed) must SURVIVE  |  got SURVIVED\n  ok   positive canary — a reverted guard must be CAUGHT  |  got CAUGHT\n214 mutations: 214 caught, 0 survived, 0 not found\n";
    expect(mutateCondition(parseMutate(good)).status).toBe("PASS");
    /** X2-11 (cross-family, 2026-09-24): the parser knew two canaries after the
     * harness had three, accepted an empty table, never reconciled the counts,
     * and never saw the exit code. MUTATION: X2-11a/b. */
    expect(META_CANARY_NAMES.length, "the canary names are not read from the harness's table").toBe(3);
    const twoCanaries = "  ok   negative canary — a comment-only edit must SURVIVE  |  got SURVIVED\n  ok   positive canary — a reverted guard must be CAUGHT  |  got CAUGHT\n214 mutations: 214 caught, 0 survived, 0 not found\n";
    expect(mutateCondition(parseMutate(twoCanaries)).status, "a transcript missing a canary passed").toBe("FAIL");
    expect(mutateCondition(parseMutate(good.replace("214 mutations: 214 caught", "0 mutations: 0 caught"))).status, "an empty table passed").toBe("FAIL");
    expect(mutateCondition(parseMutate(good.replace("214 caught", "200 caught"))).status, "a summary that does not add up passed").toBe("FAIL");
    expect(mutateCondition(parseMutate(good), 1).status, "a non-zero harness exit passed").toBe("FAIL");
    // MUTATION: DN-19 — the survivor's NAME must reach the row even when the
    // harness exits non-zero, which it always does when something survives.
    const withSurvivor = good.replace("214 mutations: 214 caught, 0 survived", "*** SURVIVED ***   X1-13 expected fields compare structurally\n214 mutations: 213 caught, 1 survived");
    expect(mutateCondition(parseMutate(withSurvivor), 1).observed, "a survivor was reported without its name").toContain("X1-13 expected fields compare structurally");
    expect(mutateCondition(parseMutate(good), 0).status).toBe("PASS");
    // A perfect summary with no meta-check is VOID, not a pass (DONE.md §1).
    expect(mutateCondition(parseMutate("214 mutations: 214 caught, 0 survived, 0 not found\n")).status).toBe("FAIL");
    expect(mutateCondition(parseMutate("  ok   positive canary\n214 mutations: 214 caught, 0 survived, 0 not found\n")).status).toBe("FAIL");
    // Survivors and stale entries fail.
    expect(mutateCondition(parseMutate(good.replace("0 survived", "1 survived"))).status).toBe("FAIL");
    expect(mutateCondition(parseMutate(good.replace("0 not found", "2 not found"))).status).toBe("FAIL");
    // No summary at all — the harness did not finish.
    expect(mutateCondition(parseMutate("  ok   negative canary\n  ok   positive canary\n")).status).toBe("FAIL");
    expect(mutateCondition(null).status).toBe("FAIL");
  });

  /** MUTATION: DN-16 — parseMutate stops collecting the stale names. */
  it("a failing harness names every stale and surviving entry, not only their counts", () => {
    const out =
      "  ok   negative canary — a comment-only edit must SURVIVE  |  got SURVIVED\n  ok   negative canary — a comment REWRITE (from-text removed) must SURVIVE  |  got SURVIVED\n  ok   positive canary — a reverted guard must be CAUGHT  |  got CAUGHT\n" +
      "CAUGHT             R1-01 something  |  1 failed\n" +
      "PATTERN-NOT-FOUND  AD-02 the root .claude tree is Class-2  (engine/scripts/gate-lib.mjs)\n" +
      "*** SURVIVED ***   R9-09 a guard nobody tests\n" +
      "PATTERN-NOT-FOUND  AD-03 the root .claude tree is in the CI scope  (engine/scripts/ci-scope.mjs)\n" +
      "\n229 mutations: 226 caught, 1 survived, 2 not found\n";
    const p = parseMutate(out);
    expect(p.stale).toEqual(["AD-02 the root .claude tree is Class-2", "AD-03 the root .claude tree is in the CI scope"]);
    expect(p.survivors).toEqual(["R9-09 a guard nobody tests"]);
    const c = mutateCondition(p);
    expect(c.status).toBe("FAIL");
    for (const name of [...p.stale, ...p.survivors]) expect(c.observed, `the condition dropped ${name}`).toContain(name);
    // A clean run names nothing, and a CAUGHT line is never mistaken for either.
    const clean = parseMutate("  ok   negative canary — a comment-only edit must SURVIVE  |  got SURVIVED\n  ok   negative canary — a comment REWRITE (from-text removed) must SURVIVE  |  got SURVIVED\n  ok   positive canary — a reverted guard must be CAUGHT  |  got CAUGHT\n" + "CAUGHT   PATTERN-NOT-FOUND-looking name  |  x\n229 mutations: 229 caught, 0 survived, 0 not found\n");
    expect(clean.stale).toEqual([]);
    expect(clean.survivors).toEqual([]);
  });

  /** MUTATION: DN-17 — lintCondition passes on a non-zero exit. */
  it("lint is PASS only when configured, exit 0 and no error line", () => {
    expect(lintCondition({ configured: false, code: 0, out: "" }).status).toBe("FAIL");
    expect(lintCondition({ configured: false, code: 0, out: "" }).observed).toMatch(/NOT CONFIGURED/);
    expect(lintCondition({ configured: true, code: 0, out: "" }).status).toBe("PASS");
    const finding = "  3:3  error  Promises must be awaited  @typescript-eslint/no-floating-promises\n✖ 1 problem (1 error, 0 warnings)\n";
    const failed = lintCondition({ configured: true, code: 1, out: finding });
    expect(failed.status).toBe("FAIL");
    expect(failed.observed).toContain("no-floating-promises");
    // A clean exit code with an error line in the output is still a FAIL — a
    // wrapper that swallowed the exit code cannot make the gate read green.
    expect(lintCondition({ configured: true, code: 0, out: finding }).status).toBe("FAIL");
    // A crash with no findings is a FAIL that says so.
    expect(lintCondition({ configured: true, code: 2, out: "" }).observed).toMatch(/exit 2/);
  });

  /** MUTATION: X1-12 — pass when the transition count is zero instead. */
  it("C8 is the class-2 gate's verdict; the transition count is information, never the decision", () => {
    expect(class2Condition({ ok: true, reason: "all approved" }, 3).status).toBe("PASS");
    expect(class2Condition({ ok: true, reason: "all approved" }, 3).observed).toContain("3 transition(s)");
    expect(class2Condition({ ok: false, reason: "2 unapproved" }, 0).status).toBe("FAIL");
    expect(class2Condition({ ok: false, reason: "2 unapproved" }, 0).observed).toContain("2 unapproved");
    expect(class2Condition(null, 0).status).toBe("FAIL");
    expect(class2Condition({ ok: "yes" }, 0).status).toBe("FAIL");
  });

  /** MUTATION: DN-18 — drop the meta-check reason from the row. */
  it("a failed meta-check's reason reaches the C5 row, and a failed meta-check is never a PASS whatever else printed", () => {
    const out = "  ok   negative canary — a comment-only edit must SURVIVE  |  got SURVIVED\n  FAIL negative canary — a comment REWRITE (from-text removed) must SURVIVE  |  got CAUGHT\n  ok   positive canary — a reverted guard must be CAUGHT  |  got CAUGHT\n\nMETA-CHECK FAILED: negative canary — a comment REWRITE (from-text removed) must SURVIVE expected SURVIVED, got CAUGHT.\nHARNESS RESULT IS VOID.\n";
    const p = parseMutate(out);
    expect(p.metaFailure).toMatch(/comment REWRITE/);
    const c = mutateCondition(p);
    expect(c.status).toBe("FAIL");
    expect(c.observed).toContain("comment REWRITE");
    // Even with a summary line present, a META-CHECK FAILED line is FAIL.
    expect(mutateCondition(parseMutate(out + "3 mutations: 3 caught, 0 survived, 0 not found\n")).status).toBe("FAIL");
  });

  /** X2-12 (cross-family, 2026-09-24): one non-Claude PASS satisfied both C2
   * and C3. The two reviews take two disjoint populations. MUTATION: X2-12. */
  it("same-family and cross-family reports are two disjoint populations", () => {
    const r9 = { name: "ADVERSARY_REPORT_phase0.r9.md", content: "# r9\nVerdict: PASS\nverified-tree: abc\n" };
    const claude = { name: "ADVERSARY_REPORT_phase0.r15.md", content: "# r15\nVerdict: PASS\nverified-tree: abc\n\nReviewer-family: Claude (same family as the builder)\n" };
    const x1 = { name: "ADVERSARY_REPORT_phase0.x1.md", content: "# x1\nVerdict: PASS\nverified-tree: abc\n\nReviewer-family: OpenAI (gpt-6-luna via OpenRouter)\n" };
    const { same, cross } = splitReportsByFamily([r9, claude, x1]);
    expect(same.map((r: { name: string }) => r.name)).toEqual([r9.name, claude.name]);
    expect(cross.map((r: { name: string }) => r.name)).toEqual([x1.name]);
    expect(splitReportsByFamily([x1]).same, "a cross-family report answered for the same-family review").toEqual([]);
  });

  /** X4-12: a nested checker or done-cli's cleanup deleted the PARENT's live
   * canary mid-measurement. MUTATION: X4-12. */
  it("a canary is removable only if it names no writer, this process, or a dead writer", () => {
    const alive = (p: number) => p === 4242;
    expect(canaryIsStale("/x/zz-done-meta-canary-4242.test.ts", 1, alive), "a live parent's canary was removed").toBe(false);
    expect(canaryIsStale("/x/zz-done-meta-canary-777.test.ts", 1, alive)).toBe(true);
    expect(canaryIsStale("/x/zz-done-meta-canary-1.test.ts", 1, alive)).toBe(true);
    expect(canaryIsStale("/x/.done-refusal-canary-4242", 1, alive)).toBe(false);
    expect(canaryIsStale("/x/zz-done-meta-canary.test.ts", 1, alive)).toBe(true);
  });

  it("reads the owed-approvals count, or null", () => {
    expect(parseOwed("No Class-2 paths changed. This PR owes no approval entries.")).toBe(0);
    expect(parseOwed("# Class-2 approvals owed — 65 entr(y|ies)\n# base-commit: x")).toBe(65);
    expect(parseOwed("")).toBe(null);
  });

  /** MUTATION: let a Claude family count as cross-family. */
  it("a cross-family read must NAME a non-Claude family on its own line", () => {
    expect(reviewerFamily("# report\nReviewer-family: OpenAI GPT-5\nVerdict: PASS\n")).toBe("OpenAI GPT-5");
    expect(reviewerFamily("Independent cross-family review …")).toBe(null);
    expect(isNonClaudeFamily("OpenAI GPT-5")).toBe(true);
    expect(isNonClaudeFamily("Google Gemini 2.5")).toBe(true);
    expect(isNonClaudeFamily("Claude Fable 5.1")).toBe(false);
    expect(isNonClaudeFamily("anthropic/claude-opus-5")).toBe(false);
    expect(isNonClaudeFamily("")).toBe(false);
    expect(isNonClaudeFamily(null)).toBe(false);
  });

  /** MUTATION: let C2 pass without the Astra read passing. Instruction of
   * 2026-10-06 (L53): every adversary round is GPT Astra's. */
  it("C2 passes only on the GPT Astra adversary's PASS at this tree", () => {
    expect(reviewerRoundCondition({ ok: true, reason: "r" }).status).toBe("PASS");
    expect(reviewerRoundCondition({ ok: false, reason: "stale" }).status, "a failing Astra read passed C2").toBe("FAIL");
    expect(reviewerRoundCondition({ ok: false, reason: "stale" }).observed).toContain("stale");
    expect(reviewerRoundCondition(undefined).status, "no Astra read passed C2").toBe("FAIL");
    expect(reviewerRoundCondition({ reason: "unmeasured" }).status).toBe("FAIL");
  });

  /** MUTATION: grant the automated ack without a C3 PASS. Ruling 2026-10-06
   * (L50) replaced the human ack with the cross-family adversary's verdict. */
  it("the automated gate ack is granted only by a cross-family PASS at this tree", () => {
    expect(automatedGateAck({ id: "C3", status: "PASS" }).ok).toBe(true);
    expect(automatedGateAck({ id: "C3", status: "FAIL" }).ok, "a failing adversary acked the gate").toBe(false);
    expect(automatedGateAck(undefined).ok, "a missing C3 row acked the gate").toBe(false);
    expect(automatedGateAck(null).ok).toBe(false);
    expect(automatedGateAck({ id: "C3" }).ok, "an unmeasured C3 acked the gate").toBe(false);
  });

  /** MUTATION: make verdict() ignore sub-results, or pass an empty list. */
  it("the verdict is PASS only when every condition AND sub-condition passes", () => {
    expect(verdict([{ id: "A", status: "PASS" }, { id: "B", status: "PASS", sub: [{ id: "B1", status: "PASS" }] }])).toEqual({ ok: true, failing: [] });
    expect(verdict([{ id: "A", status: "PASS" }, { id: "B", status: "PASS", sub: [{ id: "B1", status: "FAIL" }] }]).ok, "a failing sub-condition passed").toBe(false);
    expect(verdict([{ id: "A", status: "FAIL" }]).failing).toEqual(["A"]);
    // Nothing checked is not the same as everything passed.
    expect(verdict([]).ok, "an empty result set passed").toBe(false);
    expect(verdict(null).ok).toBe(false);
  });

  /** MUTATION: let the meta-check pass without the flip. */
  it("the meta-check needs the refusal AND a demonstrated PASS→FAIL flip", () => {
    expect(metaVerdict({ refusalTriggered: true, before: "PASS", after: "FAIL" }).ok).toBe(true);
    expect(metaVerdict({ refusalTriggered: false, before: "PASS", after: "FAIL" }).ok, "no refusal was accepted").toBe(false);
    expect(metaVerdict({ refusalTriggered: true, before: "PASS", after: "PASS" }).ok, "a checker blind to a planted failure passed its meta-check").toBe(false);
    // Already failing before the canary: the flip is not demonstrated, and a
    // checker that says FAIL to everything would look exactly like this.
    expect(metaVerdict({ refusalTriggered: true, before: "FAIL", after: "FAIL" }).ok, "an always-FAIL checker passed its meta-check").toBe(false);
    expect(metaVerdict({ refusalTriggered: true, before: "FAIL", after: "FAIL" }).reason).toMatch(/VOID/);
  });

  it("the requirement maps are non-empty and every unmeasurable entry says why", () => {
    expect(PHASE0_REQUIREMENTS.length).toBeGreaterThan(10);
    for (const r of PHASE0_REQUIREMENTS) {
      if (r.command === null) expect(r.why, `${r.id} is unmeasurable with no reason`).toMatch(/.{20,}/);
      else expect(r.command[0]).toBe("vitest");
    }
    expect(ENGINE_REQUIREMENTS.length).toBeGreaterThan(5);
    for (const e of ENGINE_REQUIREMENTS) expect(e.why).toMatch(/.{10,}/);
    // The five ACs are all present, by id.
    for (const ac of ["AC1-contract", "AC1-live", "AC2", "AC3", "AC4-gate", "AC4-enforced", "AC5"]) {
      expect(PHASE0_REQUIREMENTS.map((r: { id: string }) => r.id)).toContain(ac);
    }
  });

  it("the report names the tree, prints every row, and never prints the completion sentence on a FAIL", () => {
    const base = { target: "phase", phase: "0", tree: "abc123", branch: "b", startedAt: "t", meta: { ok: true, reason: "r" } };
    const failing = renderReport({ ...base, results: [{ id: "C1", title: "t1", status: "FAIL", command: "c", observed: "o" }], verdictOut: { ok: false, failing: ["C1"] }, artifact: null });
    expect(failing).toContain("INCOMPLETE");
    expect(failing).toContain("| C1 |");
    expect(failing, "a FAIL report printed the completion sentence").not.toContain("every other gate decided by the automated adversary");
    expect(failing).toContain("status update, not a completion claim");
    const passing = renderReport({ ...base, results: [{ id: "C1", title: "t1", status: "PASS", command: "c", observed: "o" }], verdictOut: { ok: true, failing: [] }, artifact: "reports/x.md" });
    expect(passing).toContain(completionSentence("phase", "abc123", "reports/x.md"));
    expect(reportPath("phase", "0", "abcdef1234567890")).toBe("reports/DONE_phase0_abcdef123456.md");
    expect(reportPath("engine", "0", "abcdef1234567890")).toBe("reports/DONE_engine_abcdef123456.md");
  });
});

/** X7-12 (GPT-6 Astra, 2026-10-09): the vault deliverable described a KV
 * store while vault-crypto.ts requires compare-and-swap, which KV lacks. The
 * requirement text and the code's own statement must agree. */
describe("the vault deliverable names the store the code requires (X7-12)", () => {
  it("D-vault-live asks for a Durable Object, not KV", async () => {
    const req = PHASE0_REQUIREMENTS.flatMap((r: { id: string; sub?: { id: string; what: string }[] }) => [r, ...(r.sub ?? [])]).find((r: { id: string }) => r.id === "D-vault-live") as { what: string; why: string } | undefined;
    expect(req, "D-vault-live is gone").toBeDefined();
    expect(req!.what).toMatch(/Durable Object/);
    expect(`${req!.what} ${req!.why}`).not.toMatch(/\bin KV\b|KV namespace/);
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(new URL("../src/vault-crypto.ts", import.meta.url), "utf8")).toMatch(/production CipherStore must be a Durable Object/);
  });
});

describe("live-backed requirements (2026-10-23): AC1-live and D-warehouse read the attested live report", () => {
  const tree = "c".repeat(40);
  const rows = ["cloudflare-token", "gateway-hello-world", "langfuse-trace", "clickhouse-query", "airbyte-token"].map((id) => ({ id, status: "PASS", observed: "" }));
  const ok = { file: "reports/L.md", live: { verdict: "PASS", tree, rows }, tree, provenance: { ok: true, reason: "attested by fullburn-live.yml" } };

  it("passes only with a PASS report at this tree whose bytes are attested", () => {
    expect(liveRequirementCondition("AC1-live", ok).status).toBe("PASS");
    expect(liveRequirementCondition("D-warehouse", ok).status).toBe("PASS");
    const fails: [string, object][] = [
      ["another tree", { ...ok, live: { ...ok.live, tree: "d".repeat(40) } }],
      ["unattested", { ...ok, provenance: { ok: false, reason: "no attestation" } }],
      ["not checked", { ...ok, provenance: null }],
      ["FAIL verdict", { ...ok, live: { ...ok.live, verdict: "FAIL" } }],
      ["no report", { ...ok, file: null, live: null }],
    ];
    for (const [why, ev] of fails) expect(liveRequirementCondition("AC1-live", ev).status, why).toBe("FAIL");
  });

  it("each requirement needs ITS OWN checks to have passed", () => {
    const noTrace = { ...ok, live: { ...ok.live, rows: rows.map((r) => (r.id === "langfuse-trace" ? { ...r, status: "FAIL" } : r)) } };
    expect(liveRequirementCondition("AC1-live", noTrace).status).toBe("FAIL");
    expect(liveRequirementCondition("D-warehouse", noTrace).status).toBe("PASS");
    const noAirbyte = { ...ok, live: { ...ok.live, rows: rows.filter((r) => r.id !== "airbyte-token") } };
    expect(liveRequirementCondition("D-warehouse", noAirbyte).observed).toContain("airbyte-token did not pass");
    expect(liveRequirementCondition("D-name", ok).status).toBe("FAIL");
    expect(Object.keys(LIVE_BACKED).sort()).toEqual(["AC1-live", "D-vault-live", "D-warehouse"]);
  });
});
