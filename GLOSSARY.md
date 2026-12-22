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

A PR or MR associated with or detected for a worktree by Orca, with current review and checks status when available. For a GitHub PR that Orca has not recorded as merged or closed, the state and checks reported by the GitHub CLI replace Orca's stored values.
