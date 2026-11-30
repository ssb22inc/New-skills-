# Active work

Live coordination between sessions. Path: `.claude/memory/active-work.md` from the repository root. Add your entry when you start, update it as
you go, remove it when you finish. An entry left behind means a session ended
without cleaning up: check that branch for unfinished or unpushed work.

Sessions see each other's entries only once they are pushed and fetched, so run
`git fetch origin main && git show origin/main:.claude/memory/active-work.md` for the
merged view, and check open pull requests for work still on branches.

Entry format:

    ### [project] - short task name
    - **Started**: YYYY-MM-DD HH:MM
    - **Branch**: branch-name
    - **Doing**: one line
    - **Files touched**: paths
    - **Status**: working | blocked (why) | waiting on human

## In Progress

(none)
