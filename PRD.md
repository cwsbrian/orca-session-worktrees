# Orca Session Worktrees

## Background

A coordinator in Orca delegates work to agents running in other worktrees and sessions. While looking at the coordinator, the user needs to know which worktrees it delegated, how those worktrees are progressing, and whether their tickets and pull requests have been completed, even after the delegated sessions close.

The initial local investigation verified exact parent pane relationships in Orca's session projection. Subsequent development-mode testing verified selection detection for native Chat and terminal panes, exact navigation to an existing Chat and terminal, and read access to the complete workspace list. The installed Orca also retains delegation records in its orchestration database, including the creator pane and target worktree ID after a dispatch completes.

## Goal

**Automatically show the worktrees delegated by the currently selected Orca session in a compact right-sidebar list.** Each worktree remains visible after its worker session finishes or closes while its delegation record remains available. Use English for all interface labels, status text and errors. Names, branches, ticket titles and activity supplied by Orca retain their original values.

## User flow

1. Select a coordinator's native Chat tab or agent terminal pane in local macOS Orca.
2. The right sidebar automatically shows the distinct worktrees associated with that session's direct delegations, including completed delegations and worktrees in other repositories.
3. Each row shows the worktree's current branch, workflow and runtime status, linked tickets, PR existence and current PR status when known, and recent task activity when available.
4. Open a worktree in Orca or in the configured code editor. When a related existing worker session can be uniquely identified, offer direct navigation to that session.
5. Switch to another coordinator, including one in the same workspace. The previous worktree list clears and the panel loads the newly selected coordinator's relationships.

## List layout

The selected session name is displayed beneath the Session Worktrees heading. The header summarizes the worktree count, working count and waiting count. Each worktree occupies a compact entry, with the branch or workspace name, status, PR and ticket links, and actions.

```text
Session Worktrees
Coordinator name
3 worktrees · 1 working · 0 waiting

feature/FRE-393-booking-date-preview
Done · In review · Delegation completed
PR #42 · Open · Checks passed
FRE-393
[Open] [Code] [Session]
```

One worktree appears once even if the coordinator delegated multiple worker sessions to it. A historical worktree missing from the current workspace snapshot is visibly unavailable. Keep the interface usable at narrow sidebar widths.

Use compact cards with semantic status colors. Working worktrees have an animated activity spinner and an amber status indicator. Waiting and review states use warning colors, completed and merged states use success colors, and failures use danger colors. PR status and checks have individual badges. Place Open, Code and Session icon buttons at the right of each card header, with accessible labels and English tooltips.

The header places a compact filter dropdown beside the selected session name. Its options show the counts for All, Working, Waiting, Done, Inactive, In review, Open PR, Merged and Failed. Counts always represent the full linked worktree list, and only the selected filter's rows are paginated. Categories can overlap because worktree activity, workflow and PR states are independent. Reset to All when selecting a different coordinator.

## MVP requirements

| Area | Behavior |
| --- | --- |
| Focused session | Detect the selected native Chat or actual focused agent terminal pane in local macOS Orca. Use its exact session or pane identity. |
| Delegation membership | Combine current exact parent relationships and durable Orca delegation records. Use the recorded target worktree identity to deduplicate rows. A completed or closed worker does not remove its worktree. Use a recorded creator session ID when available and the exact creator pane key for legacy records. |
| Nested delegation | Directly delegated worktrees are the default list. A worker's own delegated worktrees may be explored beneath the associated worktree using exact recorded relationships. |
| Current worktree | Show current Git branch, fallback workspace name, current runtime/sidebar and workflow status, and the most recent delegation result when available. Do not infer completion from an open terminal. |
| Tickets | Display all explicitly linked issues or tickets, with recorded keys, titles when available and original URLs. |
| Pull requests | Display explicitly linked or detected PRs/MRs, their recorded numbers, titles, URLs and current status when available. Include check status when Orca supplies it. A historical completed delegation can still show an open or merged PR. |
| Activity | Show one bounded useful line from current related worker activity or historical task title. |
| Open | Open the exact worktree in Orca, even when no worker session is open. |
| Code | Open the exact worktree root in the configured external code editor. |
| Session | Open the exact existing related worker Chat or terminal pane when the target can be uniquely identified. Report a missing or ambiguous target. |
| Refresh | Automatically update selection and worktree metadata. Clear previous rows on selection changes and discard delayed responses for previous selections. |
| Empty and errors | Distinguish no active agent, no delegated worktrees, unavailable worktree and failed data lookup. Recover automatically on a subsequent successful read. |
| Scale | Filter and deduplicate on the worker, bound activity content and responses to less than 1 MiB, and paginate large lists. |

## Implementation direction

- Use the read-only local profile selection adapter for precise Chat and terminal pane selection until Orca provides a public equivalent. [Focused session API request](https://github.com/stablyai/orca/issues/55425)
- Join current `orca worktree ps --json` rows to durable local orchestration records by exact worktree ID and recorded creator identity. Current `paneKey` and `parentPaneKey` relationships supplement historical records. Never infer membership from branch, ticket, title or worktree lineage alone.
- Use Orca's current workspace and linked-item metadata for branch, workflow, issue and PR information. [Orca worktrees and linked work](https://orca.dev/docs/model/worktrees#sidebar-layout)
- Use public workspace/terminal focus functionality and the verified internal Chat tab activation path when necessary. Verify the actual selected identity after a session navigation. [Plugin host API](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-host-api.md)
- Read SQLite consistently, including WAL when present, and support the installed local profile format. On unsupported formats show a recoverable error.

## Acceptance criteria

- Selecting coordinator A and B in the same workspace displays their respective delegated worktrees within three seconds. Quickly switching A → B → A cannot leave another coordinator's rows visible.
- A terminal split's focused pane and a native Chat selection use their exact identity. Ordinary terminals without a selected agent display the no-active-agent state.
- Multiple worker sessions in the same delegated worktree produce one entry. Worktrees remain visible after a worker finishes or closes, and their current PR/ticket/workflow state remains visible.
- A worktree in another repository is included when the exact creator relationship is recorded. Unrelated worktrees do not appear.
- A worktree with a linked open or merged PR or a linked ticket shows the recorded status and original link. Worktrees without recorded links show appropriate empty labels.
- Open and Code target the exact worktree root; Session targets an existing related pane or Chat. An unavailable worktree or missing session produces a clear error.
- Large local workspace snapshots and repeated polling do not exceed the panel response limit. A selected session with many worktrees can be paginated.
- Validate the development-mode UI in dedicated test sessions in this project. Brian reviews the actual visual and functional behavior before permanent local installation.

## Out of scope

Remote Orca hosts, launching or stopping agents from the panel, sending messages, granting agent permissions, token/cost analytics and a global project dashboard. Detailed PR review comment management remains outside MVP.
