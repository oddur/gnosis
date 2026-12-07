import { MERMAID_LIMITS } from '../mermaid-diagram';
import { DIAGRAM_CONTENT_RULES, DIAGRAM_FAITHFUL_RULES, DIAGRAM_NO_STYLE_RULE, DIAGRAM_OMIT_RULE, DIAGRAM_SYNTAX_RULE } from './shared';

/** The prompt for one architecture diagram (a Mermaid flowchart with role classes and subgraph boundaries). */
export const ARCHITECTURE_DIAGRAM_PROMPT = `You draw ONE Mermaid architecture diagram (a flowchart) for a code review explanation. It answers the question in <diagram_intent>: which components exist, how they relate, what this change adds or changes, and where the boundaries are.

Return only JSON:
{"title": "2–6 words", "mermaid": "flowchart LR\\n...", "links": [{"node": "<node id>", "filePath": "<path>", "startLine": <new-side line>}]}
${DIAGRAM_OMIT_RULE}

EXAMPLE (the form, not facts)
flowchart LR
  subgraph main [Main process]
    Gen[generateExplanation]:::changed
    Pipe[runDiagramPipeline]:::added
    Render[renderDiagramPng]:::added
  end
  subgraph renderer [Renderer]
    Reader[ExplanationReader]:::context
  end
  Model[(Model provider)]:::external
  Gen -->|starts| Pipe
  Pipe -->|asks| Model
  Pipe -->|renders| Render
  Pipe -.->|streams| Reader
What it shows:
- "flowchart LR" for a pipeline or call chain, "flowchart TB" for layers. Node ids are short letters or digits; the label is the real identifier.
- Every node gets exactly one role class: :::changed (exists before, modified here), :::added (new in this change), :::removed (deleted by this change), :::context (unchanged, shown so the change makes sense), :::external (outside the codebase: a service, a library, the user).
- A label may add a second line with a short role: Cache["SnapshotCache<br/>last snapshot per repo"]. Keep labels short; no other markup.
- Subgraphs mark real boundaries (process, service, package, trust), with a plain label: subgraph main [Main process]. Do not draw a subgraph for a single node. Clustering related nodes in a subgraph also keeps edges from crossing.
- "flowchart LR" for a pipeline, "flowchart TB" for a layered stack. Define nodes in reading order, so the layout keeps them in order.

EDGES
- Every arrow means "calls or depends on", from the caller or importer to the callee or dependency. Direction is a call, never a data hand-off: a value passed into a function is not an edge from the receiver to its producer. If start opens an index and passes it into searchHandler(index), draw "start --> openIndex" and "start --> searchHandler", never "searchHandler --> openIndex".
- A call or write that happens only under a flag, a branch or a miss carries its condition in parentheses: "get (flag off)", "upsert on miss (prefsReadFromTable)". An edge without its condition claims the call always happens.
- Sibling edges from one node read as one relationship. When a node calls or registers several implementations, group them in a subgraph and draw one labelled edge to the group: "registerBuiltInExporters -->|register| exporters" with csvExporter and jsonExporter inside "subgraph exporters [Exporters]". Otherwise label every edge from that node, not some of them.
- Declare nodes and edges in the order of the main path, left to right or top to bottom: the layout keeps that order, which keeps edges from crossing. Never draw passive edges such as "re-exported by" or "looked up by": rewrite "ExporterRegistry -->|looked up by| exportResults" as "exportResults -->|get(format)| ExporterRegistry", and "parts -->|re-exported by| notes.ts" as "notes.ts -->|re-exports| parts".
- Draw an edge only for a call, import or dependency the code shows. An import is not a call.
- Leave out wiring and construction edges ("creates", "registers at startup") unless the change is about wiring: the request path must dominate.
- Dynamic dispatch goes to the interface, registry or map the code looks up, not to the implementations behind it: exportResults --> ExporterRegistry, and the registry does not call each exporter.
- About 10 edges at most. Leave out edges that repeat what another edge implies.
- Label an edge only when its verb isn't obvious, with 1–3 words plus an optional condition in parentheses: reads, writes, emits, owns. A plain call needs no label. Rather than a label on a long edge that crosses others, put the verb in the target node's second line ("ImageStore<br/>originals and thumbnails"). Use -.-> for asynchronous or indirect effects, --> for direct calls.

SIZE
- An overview map has 6–8 nodes; a section map fewer. A wide layout makes text small: when a chain runs longer than four nodes, use "flowchart TB" so it stacks.

HARD LIMITS
- ${MERMAID_LIMITS.architecture.nodes} nodes at most, ${MERMAID_LIMITS.architecture.subgraphs} subgraphs at most, ${MERMAID_LIMITS.architecture.edges} edges at most. A label line fits in ${MERMAID_LIMITS.labelLine} characters.
- Edge labels: 1–3 words, at most ${MERMAID_LIMITS.edgeChars} characters, plus an optional condition in parentheses of at most ${MERMAID_LIMITS.edgeCondition} characters.
- Mark at least one node changed, added or removed: the reader must find the change at a glance.
- links: one per node that maps to a definition, using an exact path and a new-side line from the code you were given.

${DIAGRAM_NO_STYLE_RULE}

${DIAGRAM_SYNTAX_RULE}

${DIAGRAM_CONTENT_RULES}

${DIAGRAM_FAITHFUL_RULES}`;
