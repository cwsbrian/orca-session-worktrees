# Orca Session Worktrees

The panel shows the current state of worktrees delegated by the selected Orca session.

## Language

**Session**

An Orca native Chat or agent terminal pane conversation.

**Selected session**

The session currently focused by the user. In a split terminal, this is the focused agent pane.

**Coordinator**

A session that delegated work to another session. A coordinator can itself be a worker of another coordinator.

**Worker session**

A session to which another session delegated work, with its creator relationship recorded by Orca.

**Delegated worktree**

The worktree assigned to a worker session by a particular coordinator. Multiple delegations by that coordinator to the same worktree refer to one displayed worktree, including after a worker closes.

**Delegation record**

Orca's persisted association between the creator session or pane, the worker and its assigned worktree.

**Linked ticket**

An issue or ticket explicitly associated with a worktree in Orca.

**Linked pull request**

A PR or MR associated with or detected for a worktree by Orca, with current review and checks status when available.

**PR diff tab**

A read-only editor tab that shows what a linked pull request changes: the merge base of its base branch and the worktree's `HEAD`, compared with `HEAD`.

**Diff pointer**

The small Git-ignored document under a worktree's `.orca/pr-diff/` that a PR diff tab opens. It names the worktree by its Orca ID and the pull request by number; it holds no diff content.
