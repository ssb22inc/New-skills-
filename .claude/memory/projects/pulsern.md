# PulseRN

Adaptive NCLEX-RN study platform. Directory: `pulsern/`. Live: https://www.pulsern.app

## Status
Active. The most recent merges on `main` as of 2026-11-30 are PulseRN content and SEO work (pull requests #191 to #195).

## Read before working
1. `pulsern/CLAUDE.md` (guardrails, non-negotiable rules, owner amendments)
2. `pulsern/PULSERN_BUILD.md` (specification), `pulsern/PULSERN_PROMPTS.md` (execution order)
3. `pulsern/HUMAN_TASKS.md`

## Key facts
- Stack: Vite, React 18, Supabase, Vercel serverless functions in `pulsern/api`, OpenRouter through `/api/ai`.
- Commands (run in `pulsern/`): `npm run dev`, `npm test` (must be green before every commit), `npm run build`.
- Never remove, rename or weaken an existing feature; the protected list is at the top of `pulsern/CLAUDE.md`.
- The persisted-state shape is frozen; clinical content goes through the adversarial review gate, with the owner RN keeping rejection authority.

## Current work
(update when a session picks PulseRN up)

## Recent changes
- 2026-11-28 - #195 DOAC reversal rows and five RN-approved clinical rewrites
- 2026-11-28 - #194 NCSBN scoring-models citation; new "Inside the app" headline
- 2026-11-28 - #193 RN-approved guide edits with six corrections
- 2026-11-28 - #192 SEO: titles, RN author schema, About page, copy fixes
- 2026-11-28 - #191 SEO: real 404s, 410 for retired comparison pages, slash redirects

## Active branches
(none recorded)

## Blockers
(none recorded)
