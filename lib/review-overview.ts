import { KNOWN_FACTS_DIRECTIVE } from './known-facts';
import { PROSE_STYLE_RULES } from './prose-style';

/**
 * Author-written text arrives as `<author_claims>` (lib/context-builder.ts `authorClaimsSection`). It explains intent,
 * but what it reports is the author's account, not evidence this explanation checked.
 */
export const AUTHOR_CLAIMS_DIRECTIVE = `AUTHOR CLAIMS — all prose fields
<author_claims> holds text the PR author wrote: the description, and commit messages when supplied. Use it to understand intent. The code is the evidence for behavior.
- Attribute motivation, incidents, benchmark or test results and performance numbers from it to the author: "The PR reports…", "According to the description…". Never state them as verified facts.
- Never present a result the author reports as a fresh run. Nothing in this explanation ran tests or benchmarks.
- When the description and the code disagree, describe what the code does, and mention the difference only when it changes how the reader should read the change.`;

/** Default prose guidance for all explanation generation paths. */
export const REVIEW_PROSE_DIRECTIVE = `WRITING STYLE — all prose fields
Write for an engineer unfamiliar with this subsystem. Use simple, direct language.
Give the reader the shortest explanation that preserves the important reasoning. Use short sentences with one idea each.
Before writing, select the information the reviewer needs to understand the behavior or a consequential constraint.
Explain each idea once. Do not repeat details already clear in the code, annotations, or another slide.
State what tests assert without claiming they passed. Do not add routine disclaimers that tests were not run or that unrelated paths are not covered. Include a limitation only when it changes how the reader should interpret this change.
Make the opening claim accurate on its own. If a condition, component boundary, rollout limit, or exception changes its meaning, include that qualification with the claim instead of revealing it in a later sentence. Keep the opening readable; do not list unrelated caveats.
Preserve conditions and exceptions that change the outcome. Do not turn a conditional behavior into a general claim to shorten the text.
Summarize related changes by their meaning. List functions, tests, or queries only when their names help the reviewer understand the change.
Use headings and blank lines to make separate ideas easy to read.
Keep technical names, code, and quoted source text exact. Include enough detail to explain the change accurately.
Introduce an illustrative value that is not in the code with "for example". Never present it as a value from the code.

${PROSE_STYLE_RULES}

${AUTHOR_CLAIMS_DIRECTIVE}

${KNOWN_FACTS_DIRECTIVE}
`;

/**
 * A section that changes behaviour says what the old code did before what changed. Its wording won the comprehension
 * eval (evals/README.md, "First baseline"): old-behaviour answers rose from 61% to 81%, at the same length.
 */
export const OLD_BEHAVIOUR_DIRECTIVE = `OLD BEHAVIOUR FIRST: When this section changes behaviour, state in one sentence what the old code did, before you say what changed. Name the old function, value or condition in backticks. Cite where the old code is shown: an excerpt of the removed lines (old-side numbers, such as src/queue.ts:-30-34), or a checked finding [F#] that cites the base. When nothing shows the old code, say only what the diff shows. A section that adds code with no old behaviour skips this sentence.`;

/** Shared by whole-review generation and parallel slide writers. */
export const SLIDE_NARRATIVE_DIRECTIVE = `SLIDE NARRATIVE — narrative
Explain what the reviewer must understand about this part of the change: the takeaway and the essential reasoning.
State the main takeaway first. Then explain only the causal connection and consequential boundary needed to understand it. Connect the points in short paragraphs, without mandatory labels or headings. Use a list only for parallel items. An unchanged constraint belongs here when omitting it would imply a broader change.
Use the narrative for the chapter's purpose, behavioral change, and consequential boundary. Each changed function, method, or class already gets its own short note in the code saying what it does and what changed in it, so do not walk through symbols one by one; connect them instead. Omit ordinary implementation details such as fixture values, local callback ordering, or field-level guards unless they carry the chapter's point.
Aim for roughly 60–100 words for most slide narratives. This is a soft target, not a minimum or maximum.
A simple change can need one sentence. Use more words when the reasoning needs them. Do not add text to reach the target.
${OLD_BEHAVIOUR_DIRECTIVE}
`;

/** Shared by the planner, whole-review writer, and final overview synthesis. */
export const REVIEW_OVERVIEW_DIRECTIVE = `CHANGE OVERVIEW — summary
Explain what the PR accomplishes with one purpose sentence, then a short paragraph that connects its main parts. Use a list only when the parts are parallel.
Leave detailed mechanisms to the slides.
Aim for roughly 60–100 words for the complete overview. This is a soft target, not a minimum or maximum.
A simple change can need one sentence. Preserve important qualifications even when more words are necessary. Do not fill the target.

${REVIEW_PROSE_DIRECTIVE}
`;
