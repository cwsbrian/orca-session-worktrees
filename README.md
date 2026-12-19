# Session Worktrees

Session Worktrees is an Orca right-sidebar panel for monitoring the worktrees delegated by the selected agent session. Each worktree appears once and stays visible after its worker closes while Orca retains the delegation record.

## Install

Open **Settings → Plugins** in the Orca desktop app. Enable the community catalog if prompted, search for **Session Worktrees**, then review and approve its requested access. [Orca Community Directory](https://orca.dev/plugins/cwsbrian/orca-session-worktrees)

Version 0.1.0 was tested with **Orca 1.4.314 on macOS** using local workspaces. The plugin uses local Orca profile and orchestration data, including internal formats that can change across versions. Other Orca versions and operating systems are unverified. Remote workspaces are outside the supported scope.

## Use the panel

1. Open **Session Worktrees** in Orca's right sidebar.
2. Select the coordinator's native Chat tab or focused agent terminal pane.
3. Filter the list by worker or pull request status. Use the card's header icons to open the worktree in Orca, open its root in your configured external editor, or switch to the existing worker Chat or terminal when the target is clear.

Cards show worker status, linked pull requests and tickets, and short activity for workers that are working or waiting. The Git line shows uncommitted file counts and compares ahead and behind against local tracking refs. Git details may be unavailable for folder workspaces, missing paths, or repositories that require external clean filters.

A worktree with one identifiable native Chat worker can show the model, reasoning effort, and context usage when Orca and the provider report those fields. Session details are read-only. The panel has no model controls or Pause/Resume actions.

Start delegations explicitly through Orca. For example, from a coordinator session, start a worker in a new child worktree:

```sh
orca orchestration worker-start --environment local --worktree new-child --agent <agent> --spec-file <brief-path>
```

In a folder workspace, add `--repo id:<repo-id>` to select the exact Git repository for the child worktree. [Orca orchestration guide](https://api.onorca.dev/docs/cli/orchestration)

## Access and privacy

The plugin runs a **trusted worker** with your local OS account's access. Orca asks for `workspace:read` to identify workspaces, sessions, and linked work, and `workspace:write` for the user-initiated worktree and terminal navigation actions. The worker reads local Orca state and uses the authenticated local runtime for snapshots, Chat metadata, and Chat navigation. The code editor button can launch the configured editor on the worktree directory.

The worker reads Git status without fetching or modifying the index. All plugin data reads stay on the local machine. The plugin sends no telemetry.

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
