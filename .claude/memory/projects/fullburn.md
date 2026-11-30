# Fullburn

Marketing engine. Directory: `fullburn/`.

## Status
Do not read status from this file. Run the completion checker and read `HANDOFF.md`:

    cd fullburn && npm run done -- <current phase>

`HANDOFF.md` is the contract for state and wins over any prose, including this file.

## Read before working
1. `DONE.md` (what "complete" means)
2. `fullburn/CLAUDE.md` (the laws and the lessons list)
3. `HANDOFF.md` (state, open findings, standing human instructions)
4. `fullburn/ENGINE_BUILD.md` (what to build), `fullburn/HUMAN_TASKS.md` (what only the human can do)

## Key facts
- Stack: Cloudflare Workers, Durable Objects, Workflows, AI Gateway, Vectorize, R2. TypeScript, Vitest, ESLint.
- The `engine-adversary` agent (`.claude/agents/`) must be run before any phase, feature or fix is called done.
- Review must come from a different model family than the builder; see `HANDOFF.md`.
- Class-2 files need human approval. The list is `CLASS2_PATTERNS` in `fullburn/engine/scripts/gate-lib.mjs`.

## Current work
(update when a session picks Fullburn up)

## Recent changes
(newest first, last 10, dated; link the commit or pull request, state no verdicts)

## Blockers
See the open findings table in `HANDOFF.md`.
