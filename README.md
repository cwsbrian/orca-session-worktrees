# Session Worktrees

Session Worktrees is an Orca right-sidebar panel for monitoring the worktrees delegated by the selected agent session. Each worktree appears once and stays visible after its worker closes while Orca retains the delegation record.

Version 0.1.1 uses Orca's public Host API for worktree and terminal navigation and verifies read-only Chat details on Orca 1.4.315. [Version 0.1.1 source](https://github.com/cwsbrian/orca-session-worktrees/tree/v0.1.1)

## Install

Open **Settings → Plugins** in the Orca desktop app. Enable the community catalog if prompted, search for **Session Worktrees**, then review and approve its requested access. [Orca Community Directory](https://orca.dev/plugins/cwsbrian/orca-session-worktrees)

The plugin has been tested with **Orca 1.4.314 and 1.4.315 on macOS** using local workspaces. The plugin uses local Orca profile and orchestration data, including internal formats that can change across versions. On unverified Orca versions, worktree snapshots fall back to the local Orca CLI and Chat telemetry is unavailable. Other operating systems and remote workspaces are outside the supported scope.

## Use the panel

1. Open **Session Worktrees** in Orca's right sidebar.
2. Select the coordinator's native Chat tab or focused agent terminal pane.
3. Filter the list by worker or pull request status. Use the card's header icons to open the worktree in Orca or open its root in your configured external editor. The terminal icon focuses an unambiguous live worker terminal. For a native Chat worker, open the worktree and select the Chat tab in Orca.

Cards show worker status, linked pull requests and tickets, and short activity for workers that are working or waiting. The Git line shows uncommitted file counts and compares ahead and behind against local tracking refs. Git details may be unavailable for folder workspaces, missing paths, or repositories that require external clean filters.

## Review a pull request

Click **PR #…** on a card to open a read-only **PR Diff** tab in the pull request's worktree. The tab lists the changed files as a folder tree with their status (A, M, D, R) and shows the selected file side by side: the old version on the left, the new one on the right, removed lines red, added lines green, and a hatched filler where one side has no line. **Web** beside the label still opens the pull request in the browser.

The tab compares the merge base of the pull request's base branch and the worktree's `HEAD` with `HEAD`, which is what GitHub shows for a pushed branch, and its header names both commits. The base branch comes from `gh pr view`; when GitHub does not answer, the repository default branch (`origin/HEAD`) is used and the header says so. Nothing is fetched, so a base branch that is not in the clone gives a message instead of a diff, and uncommitted changes are not part of it. Binary files, files over 384 KiB per side and submodules show a placeholder. The diff tab is available for local Git worktrees; other cards keep the plain web link.

Opening a diff writes one small document, `.orca/pr-diff/PR-<number>.prdiff`, into that worktree, and `.orca/.gitignore` when `.orca/` is not ignored yet. If Git would report the document, nothing is written and the panel shows why. After the tab opens, Orca shows the pull request's worktree, so the panel follows the selection there; go back to the coordinator to see its list again.

A worktree with one identifiable native Chat worker can show the model, reasoning effort, and context usage when Orca and the provider report those fields. Session details are read-only. The panel has no model controls or Pause/Resume actions.

Start delegations explicitly through Orca. For example, from a coordinator session, start a worker in a new child worktree:

```sh
orca orchestration worker-start --environment local --worktree new-child --agent <agent> --spec-file <brief-path>
```

In a folder workspace, add `--repo id:<repo-id>` to select the exact Git repository for the child worktree. [Orca orchestration guide](https://api.onorca.dev/docs/cli/orchestration)

## Access and privacy

The plugin runs a **trusted worker** with your local OS account's access. It requests `workspace:read` and `workspace:write`. Opening a worktree, a pull request diff tab or focusing a terminal uses Orca's public Host API. The diff tab is a custom editor in an isolated frame; it gets only the pointer document and asks the worker for file lists and contents. The code editor button can launch the configured editor on the worktree directory.

The worker reads local SQLite state in read-only mode. Its authenticated local runtime adapter allows only the read methods `status.get`, `worktree.ps`, `agentSession.options`, and `session.tabs.list`.

The worker reads Git status and pull request diffs without fetching or modifying the index, and resolves a worktree only from Orca's own workspace list, never from a path in a document. Opening a diff runs `gh pr view` in the worktree, which asks GitHub for that pull request's base and head with your `gh` login; all other reads stay on the local machine. The only file the plugin writes into a worktree is the Git-ignored diff pointer described above. The plugin sends no telemetry.

## Development

To try a source checkout, add it under **Settings → Plugins → Development folders**, or run the development watcher from the repository root:

```sh
orca plugin dev watch . --check --json
```

Run the tests, render checks, and manifest validator:

```sh
orca plugin test . --json
orca plugin check . --json
orca plugin validate . --json
```

## License

[MIT](LICENSE)
