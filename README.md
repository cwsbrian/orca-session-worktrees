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

Orca's stored pull request status can be out of date. For a GitHub pull request that Orca still reports as open or unknown, the panel asks the GitHub CLI (`gh`) for the current state and checks, and shows that answer on the card, in the filters and in the counts. The answer arrives shortly after the card and is reused for two minutes. Without an installed and signed-in `gh`, the panel keeps Orca's status.

A worktree with one identifiable native Chat worker can show the model, reasoning effort, and context usage when Orca and the provider report those fields. Session details are read-only. The panel has no model controls or Pause/Resume actions.

Start delegations explicitly through Orca. For example, from a coordinator session, start a worker in a new child worktree:

```sh
orca orchestration worker-start --environment local --worktree new-child --agent <agent> --spec-file <brief-path>
```

In a folder workspace, add `--repo id:<repo-id>` to select the exact Git repository for the child worktree. [Orca orchestration guide](https://api.onorca.dev/docs/cli/orchestration)

## Access and privacy

The plugin runs a **trusted worker** with your local OS account's access. It requests `workspace:read` and `workspace:write`. Opening a worktree or focusing a terminal uses Orca's public Host API. The code editor button can launch the configured editor on the worktree directory.

The worker reads local SQLite state in read-only mode. Its authenticated local runtime adapter allows only the read methods `status.get`, `worktree.ps`, `agentSession.options`, and `session.tabs.list`.

The worker reads Git status without fetching or modifying the index. Its only network use is the read-only `gh pr view` call for linked GitHub pull requests that Orca has not recorded as merged or closed, made with your own `gh` sign-in. All other data reads stay on the local machine. The plugin sends no telemetry.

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
