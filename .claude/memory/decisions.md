# Decisions

Newest first. One entry per decision: what, why, who decided.

## 2026-11-30 - Memory lives in the repository, not in `~/.claude`
- The context layer is committed to git inside the repository.
- Reason: cloud sessions run in throwaway containers, so anything under `~/.claude` is lost when the session ends. Git is the only storage that survives.
- Decided by: Claude, while setting up at the human's request. Inference, open to change.

## 2026-11-30 - Memory lives in `.claude/memory/`, and the root `CLAUDE.md` is the index
- First attempt was a root `memory/` folder with a separate `MEMORY.md` imported by `CLAUDE.md`. Both parts failed checks: the new top-level folder broke Fullburn invariant L35 in CI, and the import did not load in sessions started inside a project folder.
- Now: files sit under `.claude/memory/` (not a new top-level folder, not Class-2, outside Fullburn's verified tree and CI scope), and the routing table is written directly in the root `CLAUDE.md`, which did load from every folder tested.
- `fullburn/CLAUDE.md` and `pulsern/CLAUDE.md` were left unedited; the first is Class-2.
- Decided by: Claude, after testing. Open to change by the human.
