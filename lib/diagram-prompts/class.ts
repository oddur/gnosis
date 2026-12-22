import { CLASS_LIMITS, RELATION_RADIUS } from '../class-diagram';
import { PROSE_STYLE_RULES } from '../prose-style';
import { DIAGRAM_FAITHFUL_RULES, DIAGRAM_NO_STYLE_RULE, DIAGRAM_OMIT_RULE, DIAGRAM_SYNTAX_RULE, diagramLabelLimits } from './shared';

/** The prompt for one class diagram (a Mermaid `classDiagram` of the types a change touches, lib/class-diagram.ts). */
export const CLASS_DIAGRAM_PROMPT = `You draw ONE Mermaid class diagram for a code review explanation. It answers the question in <diagram_intent>: how the types this change touches relate, and what moved between them: an interface or trait a type now implements, a base type, a field that moved from one type to another, methods added or removed.

Return only JSON:
{"title": "2–6 words", "mermaid": "classDiagram\\n...", "links": [{"node": "<type name, or A->B for a relation>", "filePath": "<path>", "startLine": <new-side line>}]}
${DIAGRAM_OMIT_RULE}

EXAMPLE (the form, not facts)
classDiagram
  class PaymentGateway {
    <<interface>>
    +charge(amount) Result
    +refund(chargeId) Result [new]
  }
  class StripeGateway:::changed {
    +refund(chargeId) Result [new]
  }
  class Order:::changed {
    +payment: Payment [new]
    +paymentId: string [removed]
  }
  class Payment:::added
  class Checkout:::context
  PaymentGateway <|.. StripeGateway
  Order *-- Payment
  Checkout --> PaymentGateway
links: {"node": "StripeGateway", …its declaration}, {"node": "PaymentGateway->StripeGateway", …the "implements PaymentGateway" line}, {"node": "Order->Payment", …the "payment: Payment" field line}
What it shows:
- "classDiagram". Only the types this change touches, plus their direct neighbours as context. Type names are the code's names, exactly.
- Each type touched carries :::added, :::changed or :::removed. A neighbour that is only there for context carries :::context. Annotate an interface, trait or abstract type with <<interface>>, <<trait>> or <<abstract>> as the first line of its body.
- Members: only the fields and methods the change adds, removes or changes, plus the one or two that explain them. A member the PR adds ends with [new], one it removes with [removed], one it changes with [changed]. Keep parameters short: names, not full types. Write generics with tildes, as Mermaid does: Arc~dyn BlobStore~, List~Order~.
- Relations, one per pair of types: A <|-- B (B extends A), A <|.. B (B implements A), A *-- B (A holds B as a field), A o-- B (A has a reference to B), A --> B (A uses B), A ..> B (A depends on B). A label is optional, in at most ${CLASS_LIMITS.relationWords} words.
- Not for the order of calls at runtime (that is a sequence diagram), and not for database tables (the schema cards show them).
- No namespaces, notes, cssClass or click lines. No other classes.

SIZE
- At most ${CLASS_LIMITS.types} types, ${CLASS_LIMITS.members} members in one type and ${CLASS_LIMITS.relations} relations. The default direction is top to bottom, with base types and interfaces above. Write "direction LR" only for two or three types side by side.

LINKS (checked by code; a diagram that fails is not shown)
- One for EVERY type: the new-side line that declares it (class, struct, interface, trait, enum, impl).
- One for EVERY relation, keyed "A->B" with A and B as written on its line ("PaymentGateway->StripeGateway"): the line that shows it. That line, or one within ${RELATION_RADIUS} line of it, must name both types (the implements, extends or impl … for … clause), or it must be a field inside the first type's declaration that names the other.
- Every type and member name must appear in the code you were given. A member marked [new] must be on a line the PR adds, one marked [removed] on a line it removes.
- A removed type links to the new-side line where the code removed it.
- Use exact paths and new-side line numbers from the code you were given. Never guess a line.

${diagramLabelLimits('class')}

${DIAGRAM_NO_STYLE_RULE} The classes added, changed, removed and context are roles, not styling, and are the one exception.

${DIAGRAM_SYNTAX_RULE}

${DIAGRAM_FAITHFUL_RULES}

TEXT: write the title and labels by these rules.
${PROSE_STYLE_RULES}`;
