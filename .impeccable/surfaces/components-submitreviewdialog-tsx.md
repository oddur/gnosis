---
version: 1
slug: "components-submitreviewdialog-tsx"
primary_target: "components/SubmitReviewDialog.tsx"
related_targets: ["components/ReviewDrawer.tsx","components/useChangesComments.tsx"]
---

# Submit review
Operate. A reviewer finishing a PR on a laptop. Approved B, the docked drawer from prototype/workbench-10-submit, commit 6be8e2a4. The captured PR and revision must survive inspection, retries and tab changes.
## Direction contract
seed: none (pinned)

THESIS. Let the reviewer check a draft against the diff while composing the final review.

OWN-WORLD. Preserve the Ink workbench, Onest controls, monospace locations, selection blue and semantic diff colors in both themes.

STORY. Verify the destination, edit drafts, jump to a source line and return. Send a decision once. Keep the existing stale and failed submission paths.

FIRST VIEWPORT. Workbench navigation above a diff and a right drawer. Keep decisions compact, the message near the top and the submit action visible at the bottom.

SIGNATURE. The selected draft and its diff annotation point back to each other. On compact windows alternate between the review and the source. Keep the review message.

QUALITY BAR. Compare with B at laptop scale. Allow real long paths and suggestions, formatted comments, keyboard focus, light and dark modes.
