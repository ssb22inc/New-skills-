# Infrastructure

Where things run and where secrets live. Never record a secret's value.

## Repository
- GitHub: `ssb22inc/New-skills-`, default branch `main`.
- `main` has a ruleset; see `HANDOFF.md` (L37 / H19) for its current state before assuming a merge will go through.
- Code owners: `.github/CODEOWNERS`.

## CI (`.github/workflows/`)
- Fullburn: `fullburn-ci`, `fullburn-gates`, `fullburn-live`, `fullburn-preview`, `cross-family-read`.
- PulseRN: `pulsern-ci` (runs on `pulsern/**` and workflow changes) plus scheduled content, review, SEO, SMS and keepalive workflows.

## Hosting and services (from each project's own documents)
- PulseRN: Vercel (app and `/api` functions), Supabase, OpenRouter through `/api/ai`. Live site: https://www.pulsern.app
- Fullburn: Cloudflare Workers, Durable Objects, Workflows, AI Gateway. Not live.
- Haven: Next.js with Supabase and Stripe; AWS EKS, Helm and Terraform definitions in the tree.

## Secrets
- PulseRN: `OPENROUTER_API_KEY` and `SUPABASE_SERVICE_ROLE_KEY` exist only in Vercel environment variables and GitHub Actions secrets.
- Human instruction, 2026-10-06 (`HANDOFF.md`): leave every API key un-rotated until told otherwise.
