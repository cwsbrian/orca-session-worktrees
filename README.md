# Session Worktrees (development)

A development build of the Orca sidebar panel that shows the distinct worktrees delegated by the currently selected Orca session, including historical delegations after their worker sessions close.

## Development mode

In Orca, open Settings → Plugins → Plugin settings → Development folders and add this folder. Review and enable the development plugin, then open the Session Worktrees panel. File edits reload the development folder.

Alternatively, from the project root in a regular local terminal:

```sh
orca plugin dev watch . --check --json
```

If Orca requests approval, review the actual permission list and use its returned approved command. The trusted worker reads local Orca metadata and can open the exact worktree, editor or existing worker session on a user action. The development folder can be removed from Development folders to unload it.

## Validation

- Select dedicated coordinator test sessions in this project. Confirm that only the worktrees delegated by the selected session appear.
- Delegate more than once to one worktree. Confirm that it appears once.
- Complete or close a dedicated worker and confirm that its worktree still appears with current PR, ticket and workflow metadata.
- Switch between coordinator sessions and confirm that earlier rows disappear and subsequent rows match the new coordinator.
- Verify worktree, code editor and session navigation only in the project's test sessions.

```sh
orca plugin test . --json
orca plugin check . --json
```

Permanent installation follows Brian's review and approval of the development build.
