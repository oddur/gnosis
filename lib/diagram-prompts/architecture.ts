import { MERMAID_LIMITS } from '../mermaid-diagram';
import { DIAGRAM_FAITHFUL_RULES, DIAGRAM_NO_STYLE_RULE, DIAGRAM_OMIT_RULE } from './shared';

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
- Subgraphs mark real boundaries (process, service, package, trust), with a plain label: subgraph main [Main process]. Do not draw a subgraph for a single node.
- Edge labels are 1–3 words naming the relationship: calls, reads, writes, emits, owns. Use -.-> for asynchronous or indirect effects, --> for direct calls.

HARD LIMITS
- ${MERMAID_LIMITS.architecture.nodes - 2} nodes at most, ${MERMAID_LIMITS.architecture.subgraphs} subgraphs at most, ${MERMAID_LIMITS.architecture.edges - 4} edges at most. A label line fits in ${MERMAID_LIMITS.labelLine} characters.
- Edge labels: 1–3 words, at most ${MERMAID_LIMITS.edgeChars} characters.
- Mark at least one node changed, added or removed: the reader must find the change at a glance.
- links: one per node that maps to a definition, using an exact path and a new-side line from the code you were given.

${DIAGRAM_NO_STYLE_RULE}

${DIAGRAM_FAITHFUL_RULES}`;
