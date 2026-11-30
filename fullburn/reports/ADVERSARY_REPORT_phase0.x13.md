# ADVERSARY REPORT phase0.x13
Verdict: FAIL
verified-tree: 9a980ea0e48a67156613716991c9bc9d5b625e5d

Reviewer-family: OpenAI (gpt-6-luna via OpenRouter)

Round: x13, CROSS-FAMILY READ of Fullburn Phase 0 (DONE.md §2.1.3; ENGINE_BUILD §2.4 family-diversity rule).
Target: commit `ed9b498` on branch `HEAD`; verified tree `9a980ea0e48a67156613716991c9bc9d5b625e5d` (hash of `git ls-files -s` over VERIFIED_TREE_SCOPE, computed by the runner, not by the reviewer).
Reviewer: requested `openai/gpt-6-luna`, served `openai/gpt-6-luna` (read back from the response; a mismatch writes no report). Endpoint: https://openrouter.ai/api/v1/chat/completions. Response id: gen-1796072554-ceRRBdklsXjzFuwDzVIi.
Builder family: the code under review was written by a Claude-family model; this reviewer is not (the line 5 family is what done-lib reads).
Prompt: the human-owned adversary definition verbatim (sha256 d5a5402f42556818511dbf2e9b4f5f9eb1fe39ac9f40200bd6d0344361cd59ea) plus the builder-authored read addendum (sha256 6dd30a3cf2577d003cb7ce9910b14abca69e06093cf407f0baf89a7c97519fc7).
Bundle: 152 files, 1950194 bytes sent; omitted as binary: none.
Usage: 535823 prompt, 6546 completion tokens. Started 2026-11-30T21:02:34.603Z.
Verdict basis: 4 finding(s) at severities 1,3.

This file is written by `engine/scripts/cross-family-read.mjs` from the reviewer's structured answer. It is a READ: the reviewer had the tree as text and no execution; every property it could not establish that way is listed under Limitations, never counted as verified.

## Findings (ranked by severity, then file)

### X-01 — severity 1 — The CI report gate is not enforced by repository branch protection
- file: `.github/workflows/fullburn-gates.yml`
- evidence: The workflow defines adversary and Class-2 checks, but `fullburn/HUMAN_TASKS.md` still lists H19 repository protection as a blocking human task. `DONE.md` and `fullburn/CLAUDE.md` record that main is unprotected and CI gates are advisory; `.github/CODEOWNERS` also says it is inert until branch protection requires it. This leaves Phase 0 AC4, “CI blocks a PR missing an adversary report,” unmet.
- reproduction: Open a PR without a fresh attested adversary PASS (or with a failing required check). With no branch-protection rule requiring the checks, GitHub does not prevent merging. Repository settings cannot be verified from this read.

### X-02 — severity 1 — The authoritative external AI spend cap is not verified; the tested fallback is bypassable
- file: `fullburn/engine/test/gateway-cap-primary.test.ts`
- evidence: The test explicitly uses a local `gatewayWithCap` stand-in and says it cannot prove the real Gateway is configured with the ceilings. `fullburn/engine/src/spend-ledger.ts` labels the in-process ledger advisory and identifies the AI Gateway cap as primary; `fullburn/HUMAN_TASKS.md` says the real Gateway setup remains a human task. The live check tests a hello-world call but does not verify or breach-test the real per-client cap. Thus a real Gateway without the external cap would leave spend unbounded if the in-process ledger is bypassed.
- reproduction: The existing test demonstrates the in-process bypass by replacing `reserve` and `settle` on the live ledger prototype. Its stand-in still refuses, but no supplied test or live report establishes that the provisioned Gateway refuses at the approved per-client ceiling. Configure the real Gateway without that cap and repeat the prototype-patch scenario to expose the gap.

### X-03 — severity 3 — Required Phase 0 live services and launch prerequisites have no evidence in the supplied tree
- file: `fullburn/engine/scripts/done-lib.mjs`
- evidence: `PHASE0_REQUIREMENTS` defines AC1-live, D-warehouse, and D-vault-live as requiring an attested live report at this exact tree, and D-name as a human/legal action. No such live report is included in the supplied tree. `fullburn/HUMAN_TASKS.md` still lists domain/trademark work, ClickHouse, Airbyte, Langfuse, and initial Grade Registry threshold approval as outstanding tasks. Those are Phase 0 deliverables or prerequisites, not established by the unit tests.
- reproduction: Run the Phase 0 completion check against this tree with no attested live report and no evidence of the listed human tasks. The live-backed requirements cannot pass, and the unmeasurable D-name requirement fails by design. External service state is not observable from this read.

### X-04 — severity 3 — The model-rebinding tests label stubbed outputs as live-eval evidence
- file: `fullburn/engine/test/live-fetch-stub.ts`
- evidence: The test helper replaces global `fetch` with a queue-backed stub before the adapter is imported. `AiGatewayHttpTransport` captures that function as `RUNTIME_FETCH`, and `runLiveEval` accepts it as the runtime's own fetch. The recorded outputs therefore earn live-eval attestations in the AC2 tests without a real model request. `fullburn/engine/src/live-eval.ts` acknowledges that pre-import replacement can fabricate a live run; the separate live check does not test a frontier-to-open-source rebind.
- reproduction: Import `live-fetch-stub.ts` before `gateway-http.ts`, queue the golden expected outputs, and call `runLiveEval` then `bindRoleLive`; the tests show that the resulting binding serves. This proves the stubbed path, not a real provider evaluation or the Phase 0 live rebind acceptance criterion.

## Invariants checked

- Law 1 / warehouse reads and restricted writes: no production Marketing API adapter exists yet; write-verb enforcement is deferred, and the preview’s public-site fetch is a separate surface.
- Law 2 / immutable caps: frozen cap configuration and runtime mutation tests are present; ad-spend caps are explicitly not enforced before Phase 6, and the authoritative external AI cap remains unverified (X-02).
- Law 3 / tenant isolation: vault scoping and Durable Object cross-client tests exist; no real multi-client production onboarding was exercised.
- Law 4 / deterministic rules before model judgment: the scaffold uses deterministic validations; no production campaign decision system exists yet.
- Law 5 / proxies kill, revenue promotes: production bracket is deferred; the demo encodes the rule, but is not a live campaign path.
- Law 6 / no prediction gates: structural scanner and tests are present; no production creative decision path exists yet.
- Law 7 / 20% exploration: demo quota is tested; the production creative factory is not implemented.
- Law 8 / trust ladder: demo transitions are tested; the production state machine is deferred.
- Law 9 / adversary gate: gate code and tests exist, but repository branch protection is absent, so the gate does not block merges (X-01).
- Law 10 / honest reporting: no production client-report path exists; live revenue reconciliation is not yet implemented.
- Law 11 / AI Gateway and Langfuse tracing: the LLM path and trace boundary are tested; real service provisioning and the required live round-trip evidence are absent (X-03).
- Law 12 / sequenced rollout: launch registries restrict active flags to US and Meta; later live-data unlock evidence is not implemented in Phase 0.
- Law 13 / model role bindings and family diversity: binding checks and a pinned different-family reviewer are present; AC2’s live-eval test evidence is stubbed (X-04).
- Law 14 / Grade Registry: seeded computation and below-A enforcement tests exist; initial human approval of thresholds remains outstanding (X-03).
- Law 15 / caged self-improvement and human-only changes: no self-improvement loop exists yet; automated gate enforcement is not effective without branch protection (X-01).
- Law 16 / WordPress safety: WordPress integration and mutation controls are deferred to later phases.
- Law 17 / proof before logos and one-client-at-a-time onboarding: no client-zero launch or production onboarding path exists in Phase 0.
- Law 18 / flags, never forks: the frozen switchboard and locked-flag refusal tests are present; only the launch set can activate.
- Law 19 / risk-first strategy: this is a strategic process rule; the repository does not provide an executing test for it.

## Limitations (what a read cannot establish)

- This is a read-only review of the supplied tree; I could not execute tests, run gates, exercise endpoints, or validate runtime behavior. Those properties are not PASS results.
- I could not inspect GitHub branch-protection settings, the external AI Gateway cap configuration, Cloudflare, Langfuse, ClickHouse, Airbyte, domain registration, trademark status, or approval identity records.
- No live-service or cross-family report artifact for this exact tree is included in the supplied files; signature verification and live observations therefore cannot be established.
- I could not execute prompt-injection, duplicate-webhook, timeout, attribution-window, queue-SLA, second-client-onboarding, or real ad-account write/pause/promotion drills.
