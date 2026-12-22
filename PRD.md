# Orca Session Worktrees

## Background

A coordinator in Orca delegates work to agents running in other worktrees and sessions. While looking at the coordinator, the user needs to know which worktrees it delegated, how those worktrees are progressing, and whether their tickets and pull requests have been completed, even after the delegated sessions close.

Orca's session projection provides exact parent pane relationships. Its orchestration database retains the creator pane and target worktree ID after a dispatch completes.

## Goal

**Automatically show the worktrees delegated by the currently selected Orca session in a compact right-sidebar list.** Each worktree remains visible after its worker session finishes or closes while its delegation record remains available. Use English for all interface labels, status text and errors. Display names, branches, ticket keys and activity from Orca in their original language.

## User flow

1. Select a coordinator's native Chat tab or agent terminal pane in local macOS Orca.
2. The right sidebar automatically shows the distinct worktrees associated with that session's direct delegations, including completed delegations and worktrees in other repositories.
3. Each row shows the branch, one worker lifecycle status, linked PRs and tickets, and current activity for working or waiting workers.
4. Open a worktree in Orca or in the configured code editor. Offer direct focus for a uniquely identified live worker terminal. For native Chat, open the worktree and select the Chat tab in Orca.
5. Switch to another coordinator, including one in the same workspace. The previous worktree list clears and the panel loads the newly selected coordinator's relationships.

## List layout

The selected session name and status filter are displayed beneath the Session Worktrees heading. Each card starts with the branch or fallback workspace name and the available Open, Code and Terminal actions.

```text
Session Worktrees
Coordinator name
feature/example-worktree                  [Open] [Code]
Done
14 uncommitted files · Ahead 2
gpt-6.2-sol (high) · 68% context
PR #42 · In review
DEMO-42
```

One worktree appears once even if the coordinator delegated multiple worker sessions to it. A historical worktree missing from the current workspace snapshot is visibly unavailable. Keep the interface usable at narrow sidebar widths.

Working worktrees have an animated spinner and an amber badge. Waiting and review states use warning colors, completed and merged states use success colors, and failures use danger colors. An open PR can show In review when tracked by the board. Failed checks appear beside the PR link. Keep icon labels and tooltips in English.

The filter dropdown shows counts for All, Working, Waiting, Done, Inactive, In review, Open PR, Merged and Failed. Counts use the same lifecycle status as the card and include the full linked worktree list. PR and review filters can also match a Done card. Reset to All when selecting a different coordinator.

## MVP requirements

| Area | Behavior |
| --- | --- |
| Focused session | Detect the selected native Chat or actual focused agent terminal pane in local macOS Orca. Use its exact session or pane identity. |
| Delegation membership | Combine current exact parent relationships and durable Orca delegation records. Use the recorded target worktree identity to deduplicate rows. A completed or closed worker does not remove its worktree. Use a recorded creator session ID when available and the exact creator pane key for legacy records. |
| Nested delegation | Show direct delegations only. To see a worker's own delegated worktrees, select that worker's session. |
| Current worktree | Show the branch or fallback workspace name. A live working or waiting worker takes precedence over historical completion. Show Done for a completed dispatch or done worker without live active work, even while the board is in progress. |
| Tickets | Show the recorded keys and original URLs for linked issues or tickets. |
| Pull requests | Show linked or detected PR/MR numbers, URLs and meaningful status. Show failed checks when supplied. |
| Activity | Show one short line from a currently working or waiting worker when useful. |
| Open | Open the exact worktree in Orca, even when no worker session is open. |
| Code | Open the exact worktree root in the configured external code editor. |
| Terminal | Focus the exact live related worker terminal when the target can be uniquely identified. Report a missing or ambiguous target if it changes. |
| Refresh | Automatically update selection and worktree metadata. Clear previous rows on selection changes and discard delayed responses for previous selections. |
| Empty and errors | Distinguish no active agent, no delegated worktrees, unavailable worktree and failed data lookup. Recover automatically on a subsequent successful read. |
| Scale | Filter and deduplicate on the worker, bound activity content and responses to less than 1 MiB, and paginate large lists. |

## Implementation direction

- Use the read-only local profile selection adapter for precise Chat and terminal pane selection until Orca provides a public equivalent. [Focused session API request](https://github.com/stablyai/orca/issues/55425)
- Join the current local worktree snapshot to durable orchestration records by exact worktree ID and recorded creator identity. Use the validated read-only snapshot on Orca 1.4.314 and 1.4.315, with `orca worktree ps --json` as the fallback. Current `paneKey` and `parentPaneKey` relationships supplement historical records.
- Use Orca's current workspace and linked-item metadata for branch, workflow, issue and PR information. [Orca worktrees and linked work](https://orca.dev/docs/model/worktrees#sidebar-layout)
- Use only the public `workspace.open`, `terminal.focus` and `editor.open` Host API methods for navigation in Orca. Verify the actual selected pane after terminal focus. [Plugin host API](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-host-api.md)
- Read SQLite consistently, including WAL when present, and support the installed local profile format. On unsupported formats show a recoverable error.

## Acceptance criteria

- Selecting coordinator A and B in the same workspace displays their respective delegated worktrees within three seconds. Quickly switching A → B → A cannot leave another coordinator's rows visible.
- A terminal split's focused pane and a native Chat selection use their exact identity. Ordinary terminals without a selected agent display the no-active-agent state.
- Multiple worker sessions in the same delegated worktree produce one entry. Worktrees remain visible after a worker finishes or closes, and their current PR/ticket/workflow state remains visible.
- A worktree in another repository is included when the exact creator relationship is recorded. Unrelated worktrees do not appear.
- A worktree with a linked open or merged PR or a linked ticket shows the recorded status and original link. Worktrees without linked work omit those rows.
- Open and Code target the exact worktree; the terminal action targets an existing live related pane. An unavailable worktree or missing terminal produces a clear error.
- Large local workspace snapshots and repeated polling do not exceed the panel response limit. A selected session with many worktrees can be paginated.
- Validate the development-mode UI using dedicated test sessions.

## Out of scope

Remote Orca hosts, launching or stopping agents from the panel, sending messages, granting agent permissions, token/cost analytics and a global project dashboard. Detailed PR review comment management remains outside MVP.

## Pull request diff follow-up

Review a worker's pull request without leaving Orca. Clicking the PR on a card opens a read-only tab in the main area, in the pull request's worktree.

| Area | Behavior |
| --- | --- |
| Open | The worker writes a pointer document (workspace ID and PR number) under the worktree's Git-ignored `.orca/pr-diff/`, opens it with `editor.open` and shows the worktree with `workspace.open`. Clicking the same PR again reuses and refreshes the tab. A worktree where Git would report the pointer is left untouched. |
| Comparison | The merge base of the PR's base branch and `HEAD`, against `HEAD`. Take the base from `gh pr view` (the recorded base commit when present locally, else `origin/<base>`, else the local branch); fall back to `origin/HEAD` and say so; never fetch. Show a message instead of a diff when no base is known. The header names what is compared and notes a local `HEAD` that differs from the PR head. |
| File list | A folder tree with single-child folders joined and A/M/D/R status. |
| File view | Old and new side by side with line numbers, red removed and green added lines, changed text marked inside a replaced line, hatched filler rows, horizontal scrolling for long lines, and previous/next change. Read-only. |
| Limits | The file list first, each file's content on selection; every response under 1 MiB. Binary files, files over 384 KiB per side and submodules show a placeholder. The line diff is the plugin's own (Myers, linear space, with a work budget) and has no dependencies. |
| Trust | The tab's document and requests are untrusted input: the worker resolves the worktree from Orca's workspace list, requires the PR to be linked to it, and accepts only object IDs for file contents. |

Syntax highlighting, review comments and editing are out of scope.

## Worker session details follow-up

Show the current model, effort when known and provider-reported context usage on one line for a uniquely identified related session. Prefer the reported percentage and use a token count when the percentage is unavailable. Show a session count for multiple related workers.
