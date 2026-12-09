import { STATE_LIMITS, TRANSITION_RADIUS } from '../state-diagram';
import { MERMAID_LIMITS } from '../mermaid-diagram';
import { PROSE_STYLE_RULES } from '../prose-style';
import { DIAGRAM_FAITHFUL_RULES, DIAGRAM_NO_STYLE_RULE, DIAGRAM_OMIT_RULE, DIAGRAM_SYNTAX_RULE } from './shared';

/** The prompt for one state diagram (a Mermaid `stateDiagram-v2` of one entity's lifecycle, lib/state-diagram.ts). */
export const STATE_DIAGRAM_PROMPT = `You draw ONE Mermaid state diagram for a code review explanation. It answers the question in <diagram_intent>: which states one entity has (an order, a job, a connection, a session, a rollout flag), and what moves it from one state to the next.

Return only JSON:
{"title": "2–6 words", "mermaid": "stateDiagram-v2\\n...", "links": [{"node": "<state id, or From->To for a transition>", "filePath": "<path>", "startLine": <new-side line>}]}
${DIAGRAM_OMIT_RULE}

EXAMPLE (the form, not facts)
stateDiagram-v2
  [*] --> Pending : createOrder()
  Pending --> Paid : charge() succeeds
  Pending --> Cancelled : cancel()
  Paid --> Refunded : refund() [new]
  Paid --> Shipped : ship()
  Shipped --> [*]
  state "payment_failed" as PaymentFailed
  Pending --> PaymentFailed : charge() throws [new]
  class Refunded, PaymentFailed added
  class Paid changed
links: {"node": "Paid", …the enum variant's line}, {"node": "Pending->Paid", …the line that sets Paid}, {"node": "[*]->Pending", …the line that creates the order as Pending}, {"node": "Shipped->[*]", …the line that makes Shipped final}
What it shows:
- "stateDiagram-v2". One state per value the code gives the entity, named exactly as the code names it: the enum variant, the status string, the constant. When that name is not a valid id (it has a dash, a space or a dot), write state "in-progress" as InProgress and use the id in transitions.
- A transition is From --> To : trigger [guard]. The trigger is what causes it, as the code names it: the event, the call or the throw ("charge() throws", "onclose", "close()", "on timeout"), in at most ${STATE_LIMITS.triggerWords} words. When a condition decides it, add the guard in brackets after the trigger: "handler throws [attempt < MAX_ATTEMPTS]". A guard alone is never the label: say what happened. Draw one transition per pair of states; join two triggers with "or".
- Follow where the code assigns each state, and draw the transition at the assignment that runs first. A method that sets the state at once (close() calls setState('closed')) makes the transition, not a callback that runs later (onclose). A catch block that sets the state is triggered by the throw.
- The new code's lifecycle must hold together: every state the new code still uses is reachable through transitions that are not removed (checked by code). A removed transition never stands in for the new way into a state.
- If the takeaway says "only X leads to Y", draw exactly that: X is the only transition into Y.
- [*] --> State only when the code creates the entity in that state (an initial value or a constructor). State --> [*] only for a state the code never leaves. Without such a line, draw no marker.
- Mark what the PR changes. A state it adds: class State added. A state it changes: class State changed. A state it removes: class State removed, and keep it in the picture so the reader sees it go. Unchanged states need no class. A transition the PR adds, changes or removes ends its trigger with [new], [changed] or [removed]. Mark at least one state or transition.
- No composite states, no choice, fork or join states, no notes and no state descriptions (State : text). No other classes.

SIZE
- At most ${STATE_LIMITS.states} states and ${STATE_LIMITS.transitions} transitions. With more, draw the states the takeaway needs and say in the title which part it shows ("Order states after payment").
- The default direction is top to bottom. Write "direction LR" only for a short chain of three or four states. A state name fits in ${MERMAID_LIMITS.labelLine} characters.

LINKS (checked by code; a diagram that fails is not shown)
- One for EVERY state: the new-side line that defines it (the enum variant, the constant, the status string's first use).
- One for EVERY transition, the start and end markers included, keyed "From->To" exactly as drawn ("Pending->Paid", "[*]->Pending", "Shipped->[*]"): the line that makes it, that is, the assignment, the return or the emit of the new state. That line, or one within ${TRANSITION_RADIUS} lines of it, must name the target state or call a function that sets it, and those lines or the function they sit in must name the source state (a guard such as "if (status !== Pending)", or a case). A marker links to the line that creates the entity in its state (an initial value or a constructor default) or ends it there, never to the enum declaration.
- A removed state or transition links to the new-side line where the code removed it. Its name must be on a removed line.
- Use exact paths and new-side line numbers from the code you were given. Every state name must appear in that code. Never guess a line.

${DIAGRAM_NO_STYLE_RULE} The classes added, changed and removed are roles, not styling, and are the one exception.

${DIAGRAM_SYNTAX_RULE}

${DIAGRAM_FAITHFUL_RULES}

TEXT: write the title and triggers by these rules.
${PROSE_STYLE_RULES}`;
