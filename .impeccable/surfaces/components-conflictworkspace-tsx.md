---
version: 1
slug: "components-conflictworkspace-tsx"
primary_target: "components/ConflictWorkspace.tsx"
related_targets: ["components/ConflictResultView.tsx","components/ConflictDiff.tsx","components/ConflictCard.tsx"]
---

# Resolving merge conflicts

Operate. The approved Workbench 13 direction is C, Result, from prototype/workbench-13-conflicts at ca9dff8b.

## Direction contract
seed: none (pinned)

THESIS. A reviewer can account for what each branch contributed and see what the merge would keep.

OWN-WORLD. Preserve the Ink workbench, collapsible file list, sticky file header, Pierre code rendering and review shortcuts.

STORY. Check the proposal against both source branches, choose or edit a resolution, then review the merge separately before publishing.

FIRST VIEWPORT. Show each conflict's result in context with both branch excerpts beside it. Label an unchosen PR preview or proposal explicitly. Stack the two areas in compact windows.

SIGNATURE. Keep the decision controls beside the code they affect. Full diff preserves the existing PR, base and both comparisons. Switching layouts does not modify the draft.

QUALITY BAR. Preserve Undo, resolver attribution and explicit review. Keep whole-file operations and restacks on their established paths.
