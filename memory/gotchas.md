# Gotchas

Recurring traps and their fixes. Check here before debugging. Add an entry the
moment you hit one. Format: symptom, cause, fix, project.

## Repository-wide
- **No `gh` CLI in cloud sessions** except for search. Use the GitHub MCP tools for pull requests, issues and CI.
- **`fullburn-ci` has no `paths:` filter, on purpose.** It runs on every push and decides scope inside the job (`fullburn/engine/scripts/ci-scope.mjs`). Do not add a filter; an invariant test fails if one appears.
- **Root `.claude/agents/`, `.github/workflows/fullburn-*`, `DONE.md` and everything Class-2 under `fullburn/` are gated.** Check `CLASS2_PATTERNS` in `fullburn/engine/scripts/gate-lib.mjs` before editing near them.

## Fullburn
- See the lessons list in `fullburn/CLAUDE.md`; it is the maintained record. Add here only what is not already there.

## PulseRN
- **Calendar dates are local, never UTC.** `toISOString().slice(0,10)` breaks streaks and due dates (rule 4 in `pulsern/CLAUDE.md`).

## Haven
(none recorded yet)
