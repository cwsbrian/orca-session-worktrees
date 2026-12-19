# Session Worktrees (development)

A development build of the Orca sidebar panel that shows the distinct worktrees delegated by the currently selected Orca session, including historical delegations after their worker sessions close.

## Development mode

In Orca, open Settings → Plugins → Plugin settings → Development folders and add this folder. Review and enable the development plugin, then open the Session Worktrees panel. File edits reload the development folder.

Alternatively, from the project root in a regular local terminal:

```sh
orca plugin dev watch . --check --json
```

If Orca requests approval, review the actual permission list and use its returned approved command. The trusted worker reads local Orca metadata and can open the exact worktree, editor or existing worker session on a user action. The development folder can be removed from Development folders to unload it.

## Manual Orca workflow

Use Orca's supervised workflow to delegate work. Start a worker in a child worktree for fresh work, or continue the existing worker and worktree that own a task. Workers leave changes uncommitted unless Brian asks for a commit.

```sh
orca orchestration worker-start --environment local --worktree new-child --agent <agent> --spec-file <brief-path>
```

For a folder workspace, add `--repo id:<repo-id>` for the exact Git repository. Orca records the parent workspace for sidebar nesting. The panel uses Orca's session and delegation records to show the coordinator's worktrees.

## Worker session details

Each card shows one worker status alongside any linked PRs and tickets. A completed worker shows **Done** even if the Orca board is still in progress. Current activity appears only while a worker is working or waiting.

The Git line stays visible after the worker closes. The uncommitted file count covers staged, unstaged, untracked and conflicted paths. Ahead and behind compare locally stored refs without fetching. The reader checks the parent checkout's tracked submodule commits and skips nested submodule file changes. Folder projects, missing paths and repositories that require external clean filters show **Git unavailable**.

On local Orca 1.4.314, a card with one uniquely identified native Chat worker can show its current model, effort and provider-reported context percentage or token count. The read uses the runtime's version-checked `agentSession.options` and caches each result for five seconds. A card with several related sessions shows their count.

## Validation

- Select dedicated coordinator test sessions in this project. Confirm that only the worktrees delegated by the selected session appear.
- Delegate more than once to one worktree. Confirm that it appears once.
- Complete or close a dedicated worker and confirm that its worktree still appears with current PR, ticket and workflow metadata.
- Switch between coordinator sessions and confirm that earlier rows disappear and subsequent rows match the new coordinator.
- Verify worktree, code editor and session navigation only in the project's test sessions.

```sh
orca plugin test . --json
orca plugin check . --json
orca plugin validate . --json
```

Permanent installation follows Brian's review and approval of the development build.
