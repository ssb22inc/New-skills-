# Decisions

Newest first. One entry per decision: what, why, who decided.

## 2026-11-30 - Memory lives in the repository, not in `~/.claude`
- The context layer is `memory/` at the repository root, committed to git.
- Reason: cloud sessions run in throwaway containers, so anything under `~/.claude` is lost when the session ends. Git is the only storage that survives.
- Decided by: Claude, while setting up at the human's request. Inference, open to change.

## 2026-11-30 - `memory/` and the root `CLAUDE.md` stay outside `.claude/`
- Reason: `.claude/agents/` is a Fullburn Class-2 path and `.claude/` is code-owned. Keeping memory elsewhere means routine memory updates never touch a gated path.
- Decided by: Claude. Inference.

## 2026-11-30 - Project files are loaded through the root `CLAUDE.md`
- The root file imports the index and `active-work.md`; `fullburn/CLAUDE.md` and `pulsern/CLAUDE.md` were left unedited.
- Reason: Claude Code reads parent-directory `CLAUDE.md` files, so a session started in a subproject still gets the pointer, and `fullburn/CLAUDE.md` is Class-2.
- Decided by: Claude. Inference.
