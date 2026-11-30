# Gotchas

Recurring traps and their fixes. Check here before debugging. Add an entry the
moment you hit one. Format: symptom, cause, fix, project.

## Repository-wide
- **GitHub access in cloud sessions is `gh api` (REST) only.** The built-in GitHub MCP tools were retired (seen 2026-11-30) and `gh pr`, `gh issue` and other GraphQL commands are refused. CI for a commit: `gh api repos/ssb22inc/New-skills-/commits/<sha>/check-runs`.
- **A new top-level directory turns `fullburn-ci` red.** Invariant L35 in `fullburn/engine/test/invariants/invariants.test.ts` requires the top-level product folders to be exactly `haven` and `pulsern` beside the verified ones. Symptom: `verify` fails on "every behavioural claim in the ledger still holds", and `mutation-harness` fails its meta-check because the suite is already red. Fix: put the files under an existing folder. Hit on 2026-11-30 by adding a root `memory/`.
- **`@path` imports in the root `CLAUDE.md` did not load in sessions started inside `pulsern/` or `fullburn/`** (tested 2026-11-30 with headless sessions; they did load from the root). Keep anything every session must see written directly in the root `CLAUDE.md`.
- **`fullburn-ci` has no `paths:` filter, on purpose.** It runs on every push and decides scope inside the job (`fullburn/engine/scripts/ci-scope.mjs`). Do not add a filter; an invariant test fails if one appears.
- **Root `.claude/agents/`, `.github/workflows/fullburn-*`, `DONE.md` and everything Class-2 under `fullburn/` are gated.** Check `CLASS2_PATTERNS` in `fullburn/engine/scripts/gate-lib.mjs` before editing near them.

## Fullburn
- See the lessons list in `fullburn/CLAUDE.md`; it is the maintained record. Add here only what is not already there.

## PulseRN
- **Calendar dates are local, never UTC.** `toISOString().slice(0,10)` breaks streaks and due dates (rule 4 in `pulsern/CLAUDE.md`).

## Haven
(none recorded yet)
