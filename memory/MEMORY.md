# Memory index

Routing table. Keep under 100 lines. Read only the files the task needs.

| If you are... | Read |
|---|---|
| Starting any session | `memory/active-work.md` |
| Working on Fullburn | `memory/projects/fullburn.md`, then `HANDOFF.md`, `DONE.md`, `fullburn/CLAUDE.md` |
| Working on PulseRN | `memory/projects/pulsern.md`, then `pulsern/CLAUDE.md` |
| Working on Haven | `memory/projects/haven.md`, then `haven/README.md` |
| Debugging | `memory/gotchas.md` first |
| Choosing a tool, changing process or architecture | `memory/decisions.md` |
| Touching CI, branches, secrets or hosting | `memory/infra.md` |
| Wondering what happened recently | `memory/worklog.md` |

## Repository at a glance
- Three independent projects share this repository: `fullburn/`, `pulsern/`, `haven/`.
  They must not be mixed (human instruction, 2026-10-06, recorded in `HANDOFF.md`).
- `README.md` at the root is the leftover GitHub Skills exercise text, not project documentation.

## Standing human preferences
- The authoritative list for Fullburn is the "How the human wants to be told things" section of `HANDOFF.md`.
- Add repository-wide preferences here as they are given, with the date.
