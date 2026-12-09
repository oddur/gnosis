import { DECISION_LIMITS } from '../decision-diagram';
import { MERMAID_LIMITS } from '../mermaid-diagram';
import { PROSE_STYLE_RULES } from '../prose-style';
import { DIAGRAM_CONTENT_RULES, DIAGRAM_FAITHFUL_RULES, DIAGRAM_NO_STYLE_RULE, DIAGRAM_OMIT_RULE, DIAGRAM_SYNTAX_RULE } from './shared';

/** The prompt for one decision diagram (a Mermaid `flowchart TD` of an ordered chain of checks, lib/decision-diagram.ts). */
export const DECISION_DIAGRAM_PROMPT = `You draw ONE Mermaid decision diagram (a flowchart, top to bottom) for a code review explanation. It answers the question in <diagram_intent>: which check refuses first, and with what. It shows an ordered chain of checks (guards, validation, permission checks, routing, fallbacks, feature-flag branches) as the code makes them.

Return only JSON:
{"title": "2–6 words", "mermaid": "flowchart TD\\n...", "links": [{"node": "<node id>", "filePath": "<path>", "startLine": <new-side line>}]}
${DIAGRAM_OMIT_RULE}

EXAMPLE (the form, not facts)
flowchart TD
  H([submitScore]) --> C1
  C1{session.role is referee?} -->|no| R1[403 not_referee]
  C1 -->|yes| C2{matches.find found match?}
  C2 -->|no| R2[404 match_not_found]
  C2 -->|yes| C3{match.closedAt unset?}
  C3 -->|no| R3[409 match_closed]
  C3 -->|yes| C4{"scores.length === 2?"}:::added
  C4 -->|no| R4[422 bad_score_count]
  C4 -->|yes| S[saveScore and broadcast]
  N1>no write before this point] -.- C4
What it shows:
- "flowchart TD". One diamond per check, {condition?}, in the order the code makes the checks. The condition is the code's own test in at most ${DECISION_LIMITS.conditionWords} words, with the code's names ("session.role is referee?", "quota.remaining > 0?"), never one caller's values.
- Every diamond has exactly two edges: -->|yes| to the next check, and -->|no| to the outcome the code produces there. Phrase each condition so that "yes" continues the chain: for "if (!user) return 401", the diamond is {user present?}. For a router or a fallback chain that returns early on a match, the diamond asks whether the chain goes on ({path not /health?}, {legacyCheckout flag off?}), and "no" leads to what that match returns.
- An outcome is a rectangle with the code's real result: the status and its code, the error variant, or the returned value ("403 not_referee", "Err(QuotaExceeded)", "return renderLegacy()"). Only "no" edges lead to an outcome. Two checks may share an outcome node when the code returns the same thing.
- The last "yes" leads to the success action: the call or return the chain protects ("saveScore and broadcast"). It is what runs after every check passes.
- A lookup or match that can fail (find, match, get, lookup, a route or handler resolution) is a check with its miss outcome, never the success action. In the example, matches.find is a check with "404 match_not_found". In a router, "const handler = routes.match(...); if (!handler) return 404" is the diamond {routes.match found handler?} with "no" to "404 no_route", and "yes" leads to the success action "handler(req)".
- An optional entry node before the first check, ([functionName]), with one plain arrow into it.
- Optional notes, at most ${DECISION_LIMITS.notes}, only for a side effect that matters to the order: "no write before this point", "cache forgets the kept sector". A note is N1>text] joined to its check or outcome with a dotted line: N1>text] -.- C3.
- A check the PR adds may carry :::added, a check it changes :::changed. No other classes.

SIZE
- 3 to ${DECISION_LIMITS.decisions} checks. With more, group related checks into one diamond ("body fields valid?") linked to the first of them, or draw the first ${DECISION_LIMITS.decisions} and end the title with "(first ${DECISION_LIMITS.decisions} checks)". Never drop a check from the middle without saying so.
- No subgraphs. A label line fits in ${MERMAID_LIMITS.labelLine} characters.

LINKS (checked by code; a diagram that fails is not shown)
- links: one for EVERY diamond, to the new-side line of the code you were given where that check is made (the "if", the "match" arm, the guard call). One for every outcome and the success action where the code produces it, when that line is in the code you were given.
- Use exact paths and new-side line numbers from the code you were given. Never guess a line.
- Checks in the same function must appear in the order of their lines. A check made in a helper the function calls sits where the call is made.

${DIAGRAM_NO_STYLE_RULE}

${DIAGRAM_SYNTAX_RULE}

${DIAGRAM_CONTENT_RULES}

${DIAGRAM_FAITHFUL_RULES}

TEXT: write the title, conditions, outcomes and notes by these rules.
${PROSE_STYLE_RULES}`;
