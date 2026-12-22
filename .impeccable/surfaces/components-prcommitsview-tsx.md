---
version: 1
slug: "components-prcommitsview-tsx"
primary_target: "components/PrCommitsView.tsx"
related_targets: ["components/CommitTimeline.tsx","components/LocalCommitsView.tsx","components/PrChangesView.tsx"]
---

# Commit comparison

Operate. A reviewer needs to find what changed in a commit and inspect the net result through the next fix. The approved direction combines A’s vertical timeline with B’s highlighted range from prototype/workbench-11-commits, commit 275bad03.

## Direction contract
seed: none (pinned)

THESIS. Connect selected commits directly to the net diff without taking vertical space away from code.

OWN-WORLD. Preserve Ink, Onest, JetBrains Mono and the existing shared file headers and code theme.

STORY. Pick a commit, extend the selection, inspect each message and change a merge parent. Keep Viewed marks separate for each comparison. New commits never displace the open patch.

FIRST VIEWPORT. Newest first above the file tree, beside the message and patch. The selected span ends at two rings. Each PR has its own rail. Local uncommitted changes stay outside the history.

SIGNATURE. A contiguous highlight joins the endpoints. Shift-click or extend with the keyboard while the list has focus. Compare range also works without a modifier.

QUALITY BAR. Keep review progress, copyable SHAs, timestamps, accessible status, sticky file headers, and space for the code on a laptop. The sections collapse independently.
