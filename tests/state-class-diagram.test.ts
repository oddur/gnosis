import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lintState, outlineState, stateLinkIssues, stateSetters, stateWithinLimits, type DiagramNodeLink } from '../lib/state-diagram';
import { classLinkIssues, classWithinLimits, lintClass, memberName, outlineClass } from '../lib/class-diagram';
import { mermaidNodeId } from '../lib/mermaid-diagram';
import { mentions, readContextSource } from '../lib/diagram-context-source';
import {
  diagramTextAlternative,
  draftDiagram,
  LINK_LIMIT,
  mermaidKindOf,
  normalizeDiagramIntent,
  normalizeDiagramIntents,
  normalizeExplanationDiagram,
  orderDiagrams,
  type DiagramIntent,
} from '../lib/explanation-diagrams';
import { drawDiagram, type DiagramPipelineDeps } from '../lib/diagram-pipeline';
import { DIAGRAM_CRITIC_PROMPT } from '../lib/illustration-review';
import { STATE_DIAGRAM_PROMPT } from '../lib/diagram-prompts/state';
import { CLASS_DIAGRAM_PROMPT } from '../lib/diagram-prompts/class';
import { DIAGRAM_INTENT_DIRECTIVE, DIAGRAM_INTENT_EXAMPLES, DIAGRAM_INTENT_PROMPT, DIAGRAM_INTENT_SCHEMA } from '../lib/diagram-prompts/intents';
import { DIAGRAM_TOKENS, prepareMermaid } from '../lib/diagram-theme';
import { topToBottomSource } from '../lib/diagram-direction';
import { DEFAULT_CODEX_MODEL } from '../lib/models';
import type { GenerateOptions } from '../lib/provider';

// ── A synthetic order lifecycle ───────────────────────────────────────────────────────────────────────────────────

const STATUS = 'src/orders/order-status.ts';
const SERVICE = 'src/orders/order-service.ts';
const STATE_CONTEXT = `<diff_hunks>
--- ${STATUS} (modified) [h1]
@@ -1,6 +1,7 @@
 export enum OrderStatus {
   Pending = 'pending',
   Paid = 'paid',
+  Refunded = 'refunded',
   Shipped = 'shipped',
-  Lost = 'lost',
+  PaymentFailed = 'payment_failed',
 }

--- ${SERVICE} (modified) [h2]
@@ -10,9 +10,20 @@
   async create(cart: Cart): Promise<Order> {
     return this.orders.insert({ cart, status: OrderStatus.Pending });
   }
   async pay(order: Order): Promise<void> {
+    if (order.status !== OrderStatus.Pending) throw new Error('not_pending');
     try {
       await this.gateway.charge(order.total);
       await this.markPaid(order);
+    } catch {
+      await this.orders.update(order.id, { status: OrderStatus.PaymentFailed });
     }
   }
+  async refund(order: Order): Promise<void> {
+    if (order.status !== OrderStatus.Paid) return;
+    await this.gateway.refund(order.chargeId);
+    await this.orders.update(order.id, { status: OrderStatus.Refunded });
+  }
+  private async markPaid(order: Order): Promise<void> {
+    await this.orders.update(order.id, { status: OrderStatus.Paid });
+  }
</diff_hunks>`;

const LIFECYCLE = `stateDiagram-v2
  [*] --> Pending : create()
  Pending --> Paid : charge() succeeds
  Pending --> PaymentFailed : charge() throws [new]
  Paid --> Refunded : refund() [new]
  class Refunded, PaymentFailed added`;

const at = (file: string, map: Record<string, number>): DiagramNodeLink[] =>
  Object.entries(map).map(([node, startLine]) => ({ node, filePath: file, startLine }));
const STATE_LINKS = [
  ...at(STATUS, { Pending: 2, Paid: 3, Refunded: 4, PaymentFailed: 6 }),
  ...at(SERVICE, { '[*]->Pending': 11, 'Pending->Paid': 17, 'Pending->PaymentFailed': 19, 'Paid->Refunded': 25 }),
];
const stateSource = readContextSource(STATE_CONTEXT);
const stateIssues = (source: string, links: DiagramNodeLink[], definitionsIn?: Parameters<typeof stateLinkIssues>[2]['definitionsIn']) =>
  stateLinkIssues(outlineState(source), links, { source: stateSource, definitionsIn });
const replaceLink = (links: DiagramNodeLink[], node: string, change?: Partial<DiagramNodeLink>) =>
  change ? links.map((link) => (link.node === node ? { ...link, ...change } : link)) : links.filter((link) => link.node !== node);

void test('the context source: new-side text, added lines and removed lines, read by contextNewSideLines', () => {
  assert.equal(stateSource.text(STATUS, 4), "  Refunded = 'refunded',");
  assert.ok(stateSource.added.get(STATUS)?.has(4) && !stateSource.added.get(STATUS)?.has(5));
  assert.deepEqual(stateSource.removed.get(STATUS), ["  Lost = 'lost',"]);
  assert.equal(stateSource.text(SERVICE, 28), '    await this.orders.update(order.id, { status: OrderStatus.Paid });');
  assert.ok(!stateSource.lines.get(SERVICE)?.has(30), 'no line after the hunk');
});

void test('a state diagram reads as states, transitions with triggers and tags, roles and markers', () => {
  const outline = outlineState(`${LIFECYCLE}\n  state "payment_failed" as PaymentFailed\n  Refunded --> [*]`);
  assert.deepEqual(outline.states.map((state) => [state.id, state.label, state.role]), [
    ['Pending', 'Pending', undefined],
    ['Paid', 'Paid', undefined],
    ['PaymentFailed', 'payment_failed', 'added'],
    ['Refunded', 'Refunded', 'added'],
  ]);
  assert.deepEqual(outline.transitions.map((t) => [t.from, t.to, t.trigger, t.role]), [
    ['[*]', 'Pending', 'create()', undefined],
    ['Pending', 'Paid', 'charge() succeeds', undefined],
    ['Pending', 'PaymentFailed', 'charge() throws', 'added'],
    ['Paid', 'Refunded', 'refund()', 'added'],
    ['Refunded', '[*]', undefined, undefined],
  ]);
  assert.deepEqual(lintState(LIFECYCLE).issues, []);
  assert.ok(stateWithinLimits(outline));
});

void test('the state lint: a guard in brackets is not counted as trigger words; every live state is reachable', () => {
  const issues = (source: string) => lintState(source).issues.join('\n');
  assert.doesNotMatch(issues(LIFECYCLE.replace('charge() throws [new]', 'handler throws [attempt < MAX_ATTEMPTS] [new]')), /longer than/);
  // A state entered only by a removed transition looks unreachable in the new code.
  const socket = `stateDiagram-v2
  [*] --> idle
  idle --> connecting : connect()
  connecting --> open : onopen
  open --> reconnecting : onclose [new]
  reconnecting --> connecting : timer [new]
  open --> closed : onclose [removed]`;
  assert.match(issues(socket), /State closed is entered only by removed transitions/);
  assert.doesNotMatch(issues(`${socket}\n  reconnecting --> closed : close()`), /entered only|cannot be reached/);
  // With a start marker, a live state must be reachable from it.
  assert.match(issues(`${LIFECYCLE}\n  Shipped --> Refunded : refund() [new]`), /Shipped cannot be reached from the start marker/);
  // A removed state may be unreachable; transitions into it do not count as the way in.
  assert.doesNotMatch(issues(`${LIFECYCLE}\n  Paid --> Lost : lose() [removed]\n  class Lost removed`), /Lost/);
});

void test('the state lint fails closed: header, composites, choices, notes, triggers, markers and marks', () => {
  const issues = (source: string) => lintState(source).issues.join('\n');
  assert.match(issues(LIFECYCLE.replace('stateDiagram-v2', 'stateDiagram')), /stateDiagram-v2/);
  assert.match(issues(`${LIFECYCLE}\n  state Paid {\n  Captured --> Settled : settle()\n  }`), /composite/);
  assert.match(issues(`${LIFECYCLE}\n  state Check <<choice>>`), /choice/);
  assert.match(issues(`${LIFECYCLE}\n  note right of Paid : money taken`), /No notes/);
  assert.match(issues(`${LIFECYCLE}\n  Paid : money taken`), /descriptions/);
  assert.match(issues(`${LIFECYCLE}\n  Paid --> Pending`), /has no trigger/);
  assert.match(issues(`${LIFECYCLE}\n  Paid --> Pending : the customer asks the shop for a refund`), /longer than 5 words/);
  assert.match(issues(`${LIFECYCLE}\n  [*] --> Paid : import()`), /at most one start/);
  assert.match(issues(`${LIFECYCLE}\n  Paid --> Refunded : again()`), /drawn 2 times/);
  assert.match(issues(LIFECYCLE.replace(/ \[new\]/g, '').replace(/\n {2}class .*$/, '')), /Mark what the PR adds/);
  const many = ['stateDiagram-v2', ...Array.from({ length: 11 }, (_, i) => `  S${i} --> S${i + 1} : step${i}() [new]`)].join('\n');
  assert.match(issues(many), /Too many states \(12/);
  assert.equal(stateWithinLimits(outlineState(many)), false);
});

void test('the state check passes a diagram whose states and transitions are linked to the lines that make them', () => {
  // Pending->Paid links to the markPaid() call: markPaid sets Paid, so the call counts as the setter.
  assert.deepEqual(stateIssues(LIFECYCLE, STATE_LINKS), []);
  // With outlines, the setter is found by its definition.
  const definitionsIn = (file: string) => (file === SERVICE ? [
          { kind: 'method', name: 'pay', start: 13, end: 21 },
          { kind: 'method', name: 'refund', start: 22, end: 26 },
          { kind: 'method', name: 'markPaid', start: 27, end: 29 },
        ] : undefined);
  assert.deepEqual(stateIssues(LIFECYCLE, STATE_LINKS, definitionsIn), []);
  // A removed state links to where it was removed, and a removed line names it.
  assert.deepEqual(stateIssues(`${LIFECYCLE}\n  class Lost removed`, [...STATE_LINKS, ...at(STATUS, { Lost: 6 })]), []);
  // An end marker linked to a line that names its state.
  assert.deepEqual(stateIssues(`${LIFECYCLE}\n  Refunded --> [*]`, [...STATE_LINKS, ...at(SERVICE, { 'Refunded->[*]': 25 })]), []);
});

void test('the state check fails closed: names, links, transition lines and markers', () => {
  const issues = (source: string, links = STATE_LINKS) => stateIssues(source, links).join('\n');
  // A state the code does not have.
  assert.match(issues(`${LIFECYCLE}\n  Paid --> Cancelled : cancel()`, [...STATE_LINKS, ...at(SERVICE, { Cancelled: 11, 'Paid->Cancelled': 11 })]), /"Cancelled" is not in the code/);
  // A state without a link, or linked to a line the writer never saw, or to a line that does not name it.
  assert.match(issues(LIFECYCLE, replaceLink(STATE_LINKS, 'Refunded')), /State Refunded .* has no link/);
  assert.match(issues(LIFECYCLE, replaceLink(STATE_LINKS, 'Refunded', { startLine: 40 })), /order-status\.ts:40, which is not a line/);
  assert.match(issues(LIFECYCLE, replaceLink(STATE_LINKS, 'Refunded', { filePath: SERVICE, startLine: 11 })), /does not name "Refunded"/);
  // A transition without a link, or linked to a line that neither names its target nor calls a setter of it.
  assert.match(issues(LIFECYCLE, replaceLink(STATE_LINKS, 'Paid->Refunded')), /Transition Paid --> Refunded has no link/);
  assert.match(issues(LIFECYCLE, replaceLink(STATE_LINKS, 'Pending->Paid', { startLine: 11 })), /neither name "Paid" nor call a function that sets it/);
  // A start or end marker needs a line that shows the initial or terminal state.
  assert.match(issues(LIFECYCLE, replaceLink(STATE_LINKS, '[*]->Pending')), /start marker .* has no link/);
  assert.match(issues(`${LIFECYCLE}\n  Paid --> [*]`), /end marker .* has no link/);
  assert.match(issues(`${LIFECYCLE}\n  Paid --> [*]`, [...STATE_LINKS, ...at(SERVICE, { 'Paid->[*]': 11 })]), /end marker Paid --> \[\*\] .* sets or handles "Paid"/);
  // A state marked removed that no removed line names.
  assert.match(issues(`${LIFECYCLE}\n  class Paid removed`), /marked removed, but no removed line/);
});

// ── A synthetic interface extraction ──────────────────────────────────────────────────────────────────────────────

const GATEWAY = 'payments/payment-gateway.ts';
const STRIPE = 'payments/stripe-gateway.ts';
const CHECKOUT = 'checkout/checkout-service.ts';
const CLASS_CONTEXT = `<diff_hunks>
--- ${GATEWAY} (added) [h1]
@@ -0,0 +1,4 @@
+export interface PaymentGateway {
+  charge(amountCents: number): Promise<string>;
+  refund(chargeId: string): Promise<void>;
+}

--- ${STRIPE} (modified) [h2]
@@ -1,6 +1,7 @@
-export class StripeGateway {
+import type { PaymentGateway } from './payment-gateway';
+export class StripeGateway implements PaymentGateway {
   async charge(amountCents: number): Promise<string> {
     return this.client.charge(amountCents);
   }
-  async capture(id: string): Promise<void> {}
+  async refund(chargeId: string): Promise<void> {}
 }

--- ${CHECKOUT} (modified) [h3]
@@ -1,4 +1,4 @@
 export class CheckoutService {
-  constructor(private readonly stripe: StripeGateway) {}
+  constructor(private readonly gateway: PaymentGateway) {}
   async checkout() {}
 }
</diff_hunks>`;

const TYPES = `classDiagram
  class PaymentGateway:::added {
    <<interface>>
    +charge(amountCents) string
    +refund(chargeId) void [new]
  }
  class StripeGateway:::changed {
    +refund(chargeId) void [new]
    +capture(id) void [removed]
  }
  class CheckoutService:::changed {
    -gateway: PaymentGateway [new]
  }
  PaymentGateway <|.. StripeGateway
  CheckoutService --> PaymentGateway`;

const CLASS_LINKS = [
  ...at(GATEWAY, { PaymentGateway: 1 }),
  ...at(STRIPE, { StripeGateway: 2, 'PaymentGateway->StripeGateway': 2 }),
  ...at(CHECKOUT, { CheckoutService: 1, 'CheckoutService->PaymentGateway': 2 }),
];
const classSource = readContextSource(CLASS_CONTEXT);
const classIssues = (source: string, links = CLASS_LINKS, definitionsIn?: Parameters<typeof classLinkIssues>[2]['definitionsIn']) =>
  classLinkIssues(outlineClass(source), links, { source: classSource, definitionsIn }).join('\n');

void test('a class diagram reads as types with roles, annotations and tagged members, and relations with their subject', () => {
  const outline = outlineClass(TYPES);
  assert.deepEqual(outline.types.map((type) => [type.id, type.role, type.annotation, type.members.map((m) => `${m.name}${m.role ? `:${m.role}` : ''}`)]), [
    ['PaymentGateway', 'added', 'interface', ['charge', 'refund:added']],
    ['StripeGateway', 'changed', undefined, ['refund:added', 'capture:removed']],
    ['CheckoutService', 'changed', undefined, ['gateway:added']],
  ]);
  assert.deepEqual(outline.relations.map((r) => [r.subject, r.kind, r.object]), [
    ['StripeGateway', 'implements', 'PaymentGateway'],
    ['CheckoutService', 'association', 'PaymentGateway'],
  ]);
  assert.deepEqual(lintClass(TYPES).issues, []);
  assert.ok(classWithinLimits(outline));
});

void test('the class lint fails closed: header, sizes, namespaces, notes, labels and marks', () => {
  const issues = (source: string) => lintClass(source).issues.join('\n');
  assert.match(issues(TYPES.replace('classDiagram', 'flowchart LR')), /must start with "classDiagram"/);
  assert.match(issues(`${TYPES}\n  namespace payments {\n  }`), /No namespaces/);
  assert.match(issues(`${TYPES}\n  note for Order "holds the charge"`), /No notes/);
  assert.match(issues(`${TYPES}\n  CheckoutService --> StripeGateway : calls it directly every time`), /must be 1–3 words/);
  assert.match(issues(`${TYPES}\n  CheckoutService ..> PaymentGateway`), /joined by 2 relations/);
  assert.match(issues(TYPES.replace(/:::\w+/g, '').replace(/ \[\w+\]/g, '')), /Mark what the change adds/);
  const nine = ['classDiagram', ...Array.from({ length: 9 }, (_, i) => `  class T${i}:::added`)].join('\n');
  assert.match(issues(nine), /Too many types \(9/);
  assert.equal(classWithinLimits(outlineClass(nine)), false);
});

void test('the class check passes types, members and relations the code shows', () => {
  assert.equal(classIssues(TYPES), '');
  // A relation key may name its ends either way round.
  assert.equal(classIssues(TYPES, replaceLink(CLASS_LINKS, 'PaymentGateway->StripeGateway', { node: 'StripeGateway->PaymentGateway' })), '');
  // With outlines, a type's link may sit anywhere in its definition.
  const definitionsIn = (file: string) => (file === STRIPE ? [{ kind: 'class', name: 'StripeGateway', start: 2, end: 7 }] : undefined);
  assert.equal(classIssues(TYPES, replaceLink(CLASS_LINKS, 'StripeGateway', { startLine: 4 }), definitionsIn), '');
});

void test('the class check fails closed: names, members, change tags, type links and relation lines', () => {
  // A type or a member the code does not have.
  assert.match(classIssues(`${TYPES}\n  class Ledger:::added`, [...CLASS_LINKS, ...at(GATEWAY, { Ledger: 1 })]), /Type Ledger is not in the code/);
  assert.match(classIssues(TYPES.replace('+capture(id) void [removed]', '+settle(id) void')), /Member "\+settle\(id\) void" of StripeGateway is not in the code/);
  // [new] on a member no added line names, [removed] on one no removed line names.
  assert.match(classIssues(TYPES.replace('-gateway: PaymentGateway [new]', '+checkout() [new]')), /marked \[new\], but no line the PR adds names "checkout"/);
  assert.match(classIssues(TYPES.replace('+charge(amountCents) string', '+charge(amountCents) string [removed]')), /marked \[removed\], but no line the PR removes names "charge"/);
  // A type linked off its declaration, to an import, or outside the definition the outlines know.
  assert.match(classIssues(TYPES, replaceLink(CLASS_LINKS, 'StripeGateway', { startLine: 4 })), /StripeGateway links to .*:4, which is not its definition/);
  assert.match(classIssues(TYPES, replaceLink(CLASS_LINKS, 'PaymentGateway', { filePath: STRIPE, startLine: 1 })), /PaymentGateway links to .*stripe-gateway\.ts:1, which is not its definition/);
  const definitionsIn = (file: string) => (file === GATEWAY ? [{ kind: 'interface', name: 'PaymentGateway', start: 1, end: 4 }] : undefined);
  assert.match(classIssues(TYPES, replaceLink(CLASS_LINKS, 'PaymentGateway', { filePath: STRIPE, startLine: 2 }), definitionsIn), /PaymentGateway links to .*stripe-gateway\.ts:2, which is not its definition/);
  // A relation without a link, or linked to a line that shows neither both names nor a field.
  assert.match(classIssues(TYPES, replaceLink(CLASS_LINKS, 'CheckoutService->PaymentGateway')), /Relation CheckoutService → PaymentGateway .* has no link/);
  assert.match(classIssues(TYPES, replaceLink(CLASS_LINKS, 'PaymentGateway->StripeGateway', { startLine: 4 })), /Relation PaymentGateway → StripeGateway .* shows neither both names/);
  assert.match(classIssues(TYPES, replaceLink(CLASS_LINKS, 'PaymentGateway->StripeGateway', { startLine: 30 })), /not a line of the code you were given/);
});

// ── Saved diagrams, intents, drawing and the renderer ────────────────────────────────────────────────────────────

void test('saved state and class diagrams normalize as drawn: roles and annotations kept, styling and unknown roles removed', () => {
  const state = normalizeExplanationDiagram({ id: 's', kind: 'state', title: 'Order states', question: 'q', takeaway: 't', mermaid: `${LIFECYCLE}\n  classDef added fill:red\n  class Paid shiny\n  Paid --> Shipped:::glow : ship()`, links: STATE_LINKS, status: 'ready' });
  assert.equal(state?.kind, 'state');
  assert.match(state.mermaid ?? '', /class Refunded, PaymentFailed added/);
  assert.doesNotMatch(state.mermaid ?? '', /classDef|shiny|glow/);
  assert.ok(state.links?.some((link) => link.node === 'Pending->Paid'), 'transition links are kept');
  const types = normalizeExplanationDiagram({ id: 'c', kind: 'class', title: 'Gateway types', question: 'q', takeaway: 't', mermaid: `${TYPES}\n  cssClass "Order" shiny\n  class Order:::glow\n  style Order fill:red`, status: 'ready' });
  assert.equal(types?.kind, 'class');
  assert.match(types.mermaid ?? '', /<<interface>>/);
  assert.match(types.mermaid ?? '', /class StripeGateway:::changed \{/);
  assert.doesNotMatch(types.mermaid ?? '', /cssClass|glow|style/);
  assert.equal(normalizeExplanationDiagram({ id: 'c', kind: 'class', title: 'x', mermaid: `${TYPES}\n  %%{init: {}}%%`, status: 'ready' })?.kind, 'class', 'directives are stripped');
  assert.doesNotMatch(normalizeExplanationDiagram({ id: 'c', kind: 'class', title: 'x', mermaid: `${TYPES}\n  click Order href "#x"`, status: 'ready' })?.mermaid ?? '', /click/);
  assert.equal(normalizeExplanationDiagram({ id: 'c', kind: 'class', title: 'x', mermaid: `${TYPES}\n  Order : +docs https://example.test`, status: 'ready' }), null, 'a URL is never shown');
  // Older kinds read as before, and the order puts architecture first.
  assert.deepEqual(orderDiagrams([{ kind: 'sequence' }, { kind: 'state' }, { kind: 'class' }, { kind: 'architecture' }]).map((d) => d.kind), ['architecture', 'class', 'state', 'sequence']);
  assert.deepEqual(['state', 'class', 'decision', 'sequence'].map((kind) => mermaidKindOf(kind as DiagramIntent['kind'])), ['state', 'class', 'architecture', 'sequence']);
});

const intentOf = (kind: 'state' | 'class') =>
  normalizeDiagramIntent({ id: `s1-${kind}`, kind, title: 'Order states', question: 'Which states exist?', takeaway: 'A failed charge is final.', focus: ['OrderStatus'], evidence: [{ filePath: STATUS, startLine: 4 }] }, 'x') as DiagramIntent;

void test('intents accept "state" and "class"; the intent prompt, schema and examples offer both', () => {
  assert.equal(intentOf('state').kind, 'state');
  assert.equal(intentOf('class').kind, 'class');
  const intents = normalizeDiagramIntents([{ kind: 'sequence', question: 'q', takeaway: 't' }, { kind: 'state', question: 'q', takeaway: 't' }, { kind: 'class', question: 'q', takeaway: 't' }], 's1');
  assert.deepEqual(intents.map((intent) => intent.kind), ['state', 'sequence'], 'one per kind; a sequence is kept before a class, and state shows before sequence');
  for (const kind of ['state', 'class']) {
    assert.ok(DIAGRAM_INTENT_DIRECTIVE.includes(`"${kind}"`), `the directive offers "${kind}"`);
    assert.ok(DIAGRAM_INTENT_SCHEMA.includes(`"${kind}"`), `the schema offers "${kind}"`);
    assert.ok(DIAGRAM_INTENT_EXAMPLES.includes(`"${kind}"`), `an example plans a "${kind}"`);
    assert.ok(DIAGRAM_INTENT_PROMPT.includes(DIAGRAM_INTENT_DIRECTIVE));
  }
  assert.match(STATE_DIAGRAM_PROMPT, /stateDiagram-v2/);
  assert.match(CLASS_DIAGRAM_PROMPT, /classDiagram/);
});

void test('a drawn state or class diagram keeps links to its states, transitions, types and relations, and has a text version', () => {
  const state = draftDiagram(intentOf('state'), { title: 'Order states', mermaid: LIFECYCLE, links: [...STATE_LINKS, { node: 'Nowhere', filePath: STATUS, startLine: 1 }] });
  assert.deepEqual(state.issues, []);
  assert.deepEqual(state.diagram?.links?.map((link) => link.node).sort(), STATE_LINKS.map((link) => link.node).sort());
  const text = diagramTextAlternative(state.diagram ?? { id: '', kind: 'state', title: '', question: '', takeaway: '', status: 'ready' });
  assert.match(text, /States: .*PaymentFailed \(new\)/);
  assert.match(text, /Starts at Pending/);
  assert.match(text, /- Paid → Refunded: refund\(\) \(new\)/);
  const types = draftDiagram(intentOf('class'), { title: 'Gateway types', mermaid: TYPES, links: CLASS_LINKS });
  assert.deepEqual(types.issues, []);
  assert.equal(types.diagram?.links?.length, CLASS_LINKS.length);
  const typeText = diagramTextAlternative(types.diagram ?? { id: '', kind: 'class', title: '', question: '', takeaway: '', status: 'ready' });
  assert.match(typeText, /- StripeGateway implements PaymentGateway/);
  assert.match(typeText, /capture\(id\) void \(removed\)/);
  assert.ok(draftDiagram(intentOf('state'), { mermaid: 'flowchart LR\n  A --> B' }).issues.some((issue) => /stateDiagram-v2/.test(issue)));
});

void test('the renderer marks state and class roles with words as well as colour, and turns a wide one top to bottom', () => {
  const state = prepareMermaid(LIFECYCLE, 'state', DIAGRAM_TOKENS.light, false);
  assert.match(state, /class Refunded added/);
  assert.match(state, /state "Refunded \(new\)" as Refunded/);
  assert.match(state, /classDef added/);
  const types = prepareMermaid(`${TYPES}\n  class Payment:::added`, 'class', DIAGRAM_TOKENS.dark, true);
  assert.match(types, /<<new>> Payment/);
  assert.doesNotMatch(types, /<<new>> PaymentGateway/, 'an annotated type keeps its annotation');
  assert.match(types, /classDef changed/);
  assert.equal(topToBottomSource(`${LIFECYCLE}\n  direction LR`)?.includes('direction TB'), true);
  assert.equal(topToBottomSource(LIFECYCLE), undefined, 'a state diagram drawn top to bottom stays');
  assert.match(topToBottomSource(`classDiagram\n  direction RL\n  A <|-- B`) ?? '', /direction TB/);
});

void test('Rust: impl Trait for Type declares the type, not the trait, and a struct field shows what the struct holds', () => {
  const MOD = 'src/storage/mod.rs';
  const S3 = 'src/storage/s3.rs';
  const UPLOAD = 'src/upload.rs';
  const context = `<diff_hunks>
--- ${MOD} (modified) [h1]
@@ -1,1 +1,4 @@
 pub use s3::S3Store;
+pub trait BlobStore {
+    fn put(&self, key: &str, bytes: &[u8]) -> io::Result<()>;
+}

--- ${S3} (modified) [h2]
@@ -1,3 +1,5 @@
 pub struct S3Store {
     bucket: String,
 }
+impl BlobStore for S3Store {
+}

--- ${UPLOAD} (modified) [h3]
@@ -1,5 +1,5 @@
 pub struct Uploader {
     max_bytes: usize,
     retries: u32,
-    s3: S3Store,
+    store: Arc<dyn BlobStore>,
 }
</diff_hunks>`;
  const diagram = `classDiagram
  class BlobStore:::added {
    <<trait>>
    +put(key, bytes) [new]
  }
  class S3Store:::changed
  class Uploader:::changed {
    -store: Arc~dyn BlobStore~ [new]
    -s3: S3Store [removed]
  }
  BlobStore <|.. S3Store
  Uploader *-- BlobStore`;
  const links = [
    ...at(MOD, { BlobStore: 2 }),
    ...at(S3, { S3Store: 1, 'BlobStore->S3Store': 4 }),
    ...at(UPLOAD, { Uploader: 1, 'Uploader->BlobStore': 4 }),
  ];
  const check = (map: DiagramNodeLink[]) => classLinkIssues(outlineClass(diagram), map, { source: readContextSource(context) }).join('\n');
  assert.equal(check(links), '', 'the field on line 4 sits in Uploader, three lines below its declaration');
  assert.match(check(replaceLink(links, 'BlobStore', { filePath: S3, startLine: 4 })), /BlobStore links to .*s3\.rs:4, which is not its definition/);
  assert.equal(check(replaceLink(links, 'S3Store', { startLine: 4 })), '', 'impl BlobStore for S3Store declares S3Store');
  assert.match(check(replaceLink(links, 'Uploader->BlobStore', { filePath: S3, startLine: 2 })), /shows neither both names nor a member of Uploader/);
});

void test('the pipeline: a grounded state diagram is shown; one whose transition still misses its line after the fix is dropped', async () => {
  const image = { mediaType: 'image/png' as const, base64: 'png' };
  const answer = (links: DiagramNodeLink[]) => JSON.stringify({ title: 'Order states', mermaid: LIFECYCLE, links });
  const run = async (intent: DiagramIntent, context: string, draws: string[]) => {
    const calls: GenerateOptions[] = [];
    const generate = (options: GenerateOptions) => {
      calls.push(options);
      const next = options.systemPrompt === DIAGRAM_CRITIC_PROMPT ? JSON.stringify({ verdict: 'accept', findings: [] }) : draws.shift();
      return next === undefined ? Promise.reject(new Error('unexpected call')) : Promise.resolve(next);
    };
    const deps: DiagramPipelineDeps = { generate, model: DEFAULT_CODEX_MODEL, renderMermaid: () => Promise.resolve({ issues: [], images: [image] }) };
    return { outcome: await drawDiagram({ placeId: 'slide-1', context }, intent, deps), calls };
  };
  const shown = await run(intentOf('state'), STATE_CONTEXT, [answer(STATE_LINKS)]);
  assert.equal(shown.outcome.status, 'ready');
  assert.equal(shown.calls[0].systemPrompt, STATE_DIAGRAM_PROMPT);
  assert.equal(shown.outcome.attempts[0].withinLimits, true);
  const wrong = replaceLink(STATE_LINKS, 'Pending->Paid', { startLine: 11 });
  const fixed = await run(intentOf('state'), STATE_CONTEXT, [answer(wrong), answer(STATE_LINKS)]);
  assert.equal(fixed.outcome.status, 'ready');
  assert.match(fixed.calls[1].content, /neither name "Paid"/);
  const dropped = await run(intentOf('state'), STATE_CONTEXT, [answer(wrong), answer(wrong)]);
  assert.equal(dropped.outcome.status, 'dropped');
  assert.equal(dropped.outcome.failedChecks, true);
  assert.match(dropped.outcome.reason ?? '', /Pending --> Paid/);
  assert.ok(!dropped.calls.some((call) => call.systemPrompt === DIAGRAM_CRITIC_PROMPT), 'never reviewed, never shown');
  // A class diagram goes through its own prompt and check the same way.
  const types = await run(intentOf('class'), CLASS_CONTEXT, [JSON.stringify({ title: 'Gateway types', mermaid: TYPES, links: CLASS_LINKS })]);
  assert.equal(types.outcome.status, 'ready');
  assert.equal(types.calls[0].systemPrompt, CLASS_DIAGRAM_PROMPT);
  const unlinked = JSON.stringify({ title: 'Gateway types', mermaid: TYPES, links: replaceLink(CLASS_LINKS, 'CheckoutService->PaymentGateway') });
  const typesDropped = await run(intentOf('class'), CLASS_CONTEXT, [unlinked, unlinked]);
  assert.equal(typesDropped.outcome.status, 'dropped');
  assert.match(typesDropped.outcome.reason ?? '', /has no link/);
});

// ── Review round 1 ───────────────────────────────────────────────────────────────────────────────────────────────

void test('a full state diagram keeps every link: unknown nodes go before the limit', () => {
  const ids = Array.from({ length: 10 }, (_, i) => `S${i}`);
  const pairs: Array<[number, number]> = [...ids.slice(1).map((_, i) => [i, i + 1] as [number, number]), [9, 0], [0, 2], [1, 3], [2, 4], [3, 5], [4, 6], [5, 7]];
  const source = ['stateDiagram-v2', ...pairs.map(([a, b]) => `  S${a} --> S${b} : step${a}() [new]`)].join('\n');
  const real = [...ids, ...pairs.map(([a, b]) => `S${a}->S${b}`)].map((node, i) => ({ node, filePath: STATUS, startLine: i + 1 }));
  assert.equal(real.length, LINK_LIMIT, 'ten states and sixteen transitions');
  const junk = Array.from({ length: 6 }, (_, i) => ({ node: `Nowhere${i}`, filePath: STATUS, startLine: 1 }));
  const drawn = draftDiagram(intentOf('state'), { title: 'All states', mermaid: source, links: [...junk, ...real] });
  assert.equal(drawn.diagram?.links?.length, LINK_LIMIT);
});

void test('a state named by a phrase is found in the code, by its words in order', () => {
  assert.ok(mentions("status = 'payment_failed'", 'payment failed'));
  assert.ok(mentions('OrderStatus.PaymentFailed', 'payment failed'));
  assert.ok(!mentions('the payment was not failed', 'payment failed'));
  assert.ok(!mentions(new Set(['payment', 'failed']), 'payment failed'), 'a token set cannot place words in order');
  const phrased = LIFECYCLE.replace('class Refunded', 'state "payment failed" as PaymentFailed\n  class Refunded');
  assert.deepEqual(stateIssues(phrased, STATE_LINKS), []);
});

void test('an aliased new state is renamed in place, never declared twice', () => {
  const prepared = prepareMermaid(`${LIFECYCLE}\n  state "payment_failed" as PaymentFailed`, 'state', DIAGRAM_TOKENS.light, false);
  const declarations = prepared.split('\n').filter((line) => /as PaymentFailed\s*$/.test(line));
  assert.deepEqual(declarations, ['  state "payment_failed (new)" as PaymentFailed']);
  assert.match(prepared, /state "Refunded \(new\)" as Refunded/, 'a state without an alias gets one declaration');
});

void test('with outlines, an impl block belongs to its type: a trait never links to impl Trait for Type', () => {
  const MOD = 'src/storage/mod.rs';
  const S3 = 'src/storage/s3.rs';
  const context = `<diff_hunks>
--- ${MOD} (modified) [h1]
@@ -1,1 +1,4 @@
 pub use s3::S3Store;
+pub trait BlobStore {
+    fn put(&self, key: &str) -> io::Result<()>;
+}

--- ${S3} (modified) [h2]
@@ -1,3 +1,5 @@
 pub struct S3Store {
     bucket: String,
 }
+impl BlobStore for S3Store {
+}
</diff_hunks>`;
  const diagram = `classDiagram\n  class BlobStore:::added\n  class S3Store:::changed\n  BlobStore <|.. S3Store`;
  const definitionsIn = (file: string) =>
    file === MOD
      ? [{ kind: 'trait', name: 'BlobStore', start: 2, end: 4 }]
      : file === S3
        ? [
            { kind: 'struct', name: 'S3Store', start: 1, end: 3 },
            { kind: 'impl', name: 'BlobStore for S3Store', start: 4, end: 5 },
          ]
        : undefined;
  const links = [...at(MOD, { BlobStore: 2 }), ...at(S3, { S3Store: 4, 'BlobStore->S3Store': 4 })];
  const check = (map: DiagramNodeLink[]) => classLinkIssues(outlineClass(diagram), map, { source: readContextSource(context), definitionsIn }).join('\n');
  assert.equal(check(links), '', 'S3Store may link to its impl block');
  assert.match(check(replaceLink(links, 'BlobStore', { filePath: S3, startLine: 4 })), /BlobStore links to .*s3\.rs:4, which is not its definition/);
});

void test('without outlines, a field named type does not end the search for its type declaration', () => {
  const FILE = 'src/upload.ts';
  const context = `<diff_hunks>
--- ${FILE} (modified) [h1]
@@ -1,4 +1,6 @@
 export class Uploader {
   kind: string;
   type: string;
+  store: BlobStore;
 }
+export interface BlobStore {}
</diff_hunks>`;
  const diagram = `classDiagram\n  class Uploader:::changed\n  class BlobStore:::added\n  Uploader *-- BlobStore`;
  const links = at(FILE, { Uploader: 1, BlobStore: 6, 'Uploader->BlobStore': 4 });
  assert.equal(classLinkIssues(outlineClass(diagram), links, { source: readContextSource(context) }).join('\n'), '');
});

void test('a transition into or out of a removed state is checked against the removed lines', () => {
  const lost = `${LIFECYCLE}\n  Shipped --> Lost : lose()\n  class Lost removed`;
  const links = [...STATE_LINKS, ...at(STATUS, { Shipped: 5, Lost: 6, 'Shipped->Lost': 5 })];
  assert.deepEqual(stateIssues(lost, links), [], 'Lost is on a removed line, so any given line may link it');
  const paid = `${LIFECYCLE}\n  class Paid removed`;
  assert.match(stateIssues(paid, STATE_LINKS).join('\n'), /to or from the removed state "Paid", but no removed line names "Paid"/);
});

void test('class diagram generics keep their types as Mermaid tildes', () => {
  const saved = normalizeExplanationDiagram({
    id: 'c',
    kind: 'class',
    title: 'Generics',
    mermaid: `${TYPES}\n  Uploader : -store: Arc<dyn BlobStore>\n  Uploader : -index: Map<string, List<Order>>`,
    status: 'ready',
  });
  assert.match(saved?.mermaid ?? '', /-store: Arc~dyn BlobStore~/);
  assert.match(saved?.mermaid ?? '', /-index: Map~string, List~Order~~/);
  assert.match(saved?.mermaid ?? '', /PaymentGateway <\|\.\. StripeGateway/, 'relation arrows are not generics');
});

// ── Review round 2 ───────────────────────────────────────────────────────────────────────────────────────────────

void test('a generic method is named by its name, not its return type', () => {
  assert.deepEqual(memberName('+get~T~(key) Result'), { name: 'get', method: true });
  assert.deepEqual(memberName('+map~K, List~V~~(entries) Map'), { name: 'map', method: true });
  assert.deepEqual(memberName('-store: Arc~dyn BlobStore~'), { name: 'store', method: false });
});

void test('a relation never passes on an import, or on a line in its subject that is not a field or a clause', () => {
  const FILE = 'src/checkout.ts';
  const context = `<diff_hunks>
--- ${FILE} (modified) [h1]
@@ -1,2 +1,9 @@
+import { CheckoutService, PaymentGateway } from './types';
+
 export class Checkout {
+  gateway: PaymentGateway;
+  run() {
+    return this.gateway.charge(PaymentGateway.MIN);
+  }
 }
+export interface PaymentGateway {}
</diff_hunks>`;
  const check = (diagram: string, links: DiagramNodeLink[]) => classLinkIssues(outlineClass(diagram), links, { source: readContextSource(context) }).join('\n');
  // Both names on an import line, and nothing else near it.
  const imported = `classDiagram\n  class CheckoutService:::changed\n  class PaymentGateway:::added\n  CheckoutService --> PaymentGateway`;
  assert.match(check(imported, at(FILE, { CheckoutService: 1, PaymentGateway: 9, 'CheckoutService->PaymentGateway': 1 })), /Relation CheckoutService → PaymentGateway .* shows neither/);
  // Inside Checkout: the field shows the relation, a call that names the type does not.
  const held = `classDiagram\n  class Checkout:::changed\n  class PaymentGateway:::added\n  Checkout --> PaymentGateway`;
  const links = at(FILE, { Checkout: 3, PaymentGateway: 9, 'Checkout->PaymentGateway': 4 });
  assert.equal(check(held, links), '');
  assert.match(check(held, replaceLink(links, 'Checkout->PaymentGateway', { startLine: 6 })), /Relation Checkout → PaymentGateway .* shows neither/);
});

void test('a marker never links to a declaration; a transition names its source; a predicate is not a setter', () => {
  // The start marker on the enum variant fails; on the line that creates the order it passes (STATE_LINKS).
  assert.match(stateIssues(LIFECYCLE, replaceLink(STATE_LINKS, '[*]->Pending', { filePath: STATUS, startLine: 2 })).join('\n'), /start marker .*\(a declaration does not count\)/);
  // The same line drawn as leaving Shipped: neither the lines around it nor refund() name Shipped.
  const fromShipped = LIFECYCLE.replace('Paid --> Refunded : refund() [new]', 'Shipped --> Refunded : refund() [new]');
  const shippedLinks = [...replaceLink(STATE_LINKS, 'Paid->Refunded', { node: 'Shipped->Refunded' }), ...at(STATUS, { Shipped: 5 })];
  assert.match(stateIssues(fromShipped, shippedLinks).join('\n'), /nor its function name "Shipped", the state it leaves/);
  // A predicate that compares a state does not set it.
  const predicate = `<diff_hunks>
--- src/order.ts (added) [h1]
@@ -0,0 +1,6 @@
+  isShipped(): boolean {
+    return this.status === OrderStatus.Shipped;
+  }
+  ship(): void {
+    this.status = OrderStatus.Shipped;
+  }
</diff_hunks>`;
  assert.deepEqual([...stateSetters('Shipped', { source: readContextSource(predicate) })], ['ship']);
});

void test('the code the checks read is the code only: never the PR description or the old side', () => {
  const context = `<pr_description>Adds a Cancelled status.</pr_description>
<file_contents_before>
  <file path="src/order.ts">
export enum OrderStatus { Archived }
  </file>
</file_contents_before>
${STATE_CONTEXT}`;
  const source = readContextSource(context);
  assert.ok(!mentions(source.all, 'Cancelled') && !mentions(source.all, 'Archived'));
  assert.ok(mentions(source.all, 'Refunded') && mentions(source.all, 'Lost'), 'new-side and removed lines are kept');
  const cancelled = `${LIFECYCLE}\n  Paid --> Cancelled : cancel()`;
  assert.match(
    stateLinkIssues(outlineState(cancelled), STATE_LINKS, { source }).join('\n'),
    /"Cancelled" is not in the code/,
    'a state only the description names is not in the code'
  );
});

// Captured from Mermaid 11.12.3 in Electron, rendering the browser fixture's diagrams with the app's config: the g.node
// elements have no data-id, and their ids carry the kind's prefix, the node id and a counter.
const RENDERED = {
  state:
    '<g class="node default" id="state-root_start-0" transform="translate(171.08984375, 15)"><circle class="state-start" r="7"></circle></g>' +
    '<g class="node  statediagram-state" id="state-Free-3"></g><g class="node changed statediagram-state" id="state-Held-5"></g><g class="node added added statediagram-state" id="state-Waiting-5"></g>',
  class:
    '<g class="node default" id="classId-BatchScheduler-0" transform="translate(168.705078125, 78.5)"><g class="basic label-container"></g></g>' +
    '<g class="node default added" id="classId-CommandQueue-2"></g><g class="node default changed" id="classId-Dispatcher-4"></g>',
  architecture: '<g class="node default" id="flowchart-app-state-store-0"></g><g class="node default" id="flowchart-B-1"></g>',
} as const;
const renderedIds = (fragment: string) => [...fragment.matchAll(/<g class="node[^"]*" id="([^"]+)"/g)].map((match) => match[1]);

void test('node ids as Mermaid 11.12 renders them map back to the diagram ids that links name', () => {
  assert.deepEqual(renderedIds(RENDERED.state).map((id) => mermaidNodeId(id, 'state')), ['root_start', 'Free', 'Held', 'Waiting']);
  assert.deepEqual(renderedIds(RENDERED.class).map((id) => mermaidNodeId(id, 'class')), ['BatchScheduler', 'CommandQueue', 'Dispatcher']);
  assert.deepEqual(renderedIds(RENDERED.architecture).map((id) => mermaidNodeId(id, 'architecture')), ['app-state-store', 'B']);
});

void test('a node id loses only its own kind prefix: a flowchart node may be called app-state-store', () => {
  assert.equal(mermaidNodeId('gnosis-diagram-3-flowchart-app-state-store-4', 'architecture'), 'app-state-store');
  assert.equal(mermaidNodeId('flowchart-classId-cache-1', 'architecture'), 'classId-cache');
  assert.equal(mermaidNodeId('app-state-store', 'architecture'), 'app-state-store', 'a data-id is the id');
  assert.equal(mermaidNodeId('gnosis-diagram-7-state-Held-2', 'state'), 'Held');
  assert.equal(mermaidNodeId('gnosis-diagram-8-classId-CommandQueue-0', 'class'), 'CommandQueue');
});

void test('a place keeps a sequence before a state or class diagram, and shows them in display order', () => {
  const keep = normalizeDiagramIntents(
    [
      { kind: 'class', question: 'q', takeaway: 't' },
      { kind: 'sequence', question: 'q', takeaway: 't' },
      { kind: 'architecture', question: 'q', takeaway: 't' },
    ],
    's1'
  );
  assert.deepEqual(keep.map((intent) => intent.kind), ['architecture', 'sequence']);
});
