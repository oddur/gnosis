/**
 * The planner's diagram directive (lib/agent.ts): where a diagram helps the reader build a mental model, as
 * `DiagramIntent`s for the overview and each topic (lib/explanation-diagrams.ts). Drawing happens later, in one
 * dedicated call per intent (lib/diagram-prompts/*.ts).
 */
export const DIAGRAM_INTENT_DIRECTIVE = `DIAGRAMS: Decide where a diagram helps the reader build a mental model of this change faster than prose and code. You only plan them here; a separate call draws each one from the source. There are three kinds:
- "architecture" (a flowchart with boundaries): which components exist, how they relate or call each other, what is new or changed against unchanged context, where a boundary is (process, service, module, trust). Never for ordering over time.
- "sequence": who calls whom, in what order, what waits or returns, retries and failure paths, between 2–7 participants. Never for static structure or a single call.
- "illustration" (custom SVG): only what the other two cannot show. It needs "needs": "motion" (state changing over time), "concrete-state" (a worked example with real values), "proportion" (a scale or share), "before-after" (the same structure before and after), "timeline" (a race or ordering in time), or "interactive" (a map with parts to inspect). Without a need, plan architecture or sequence instead.
Where:
- Overview ("overviewDiagrams"): 0–2. Usually one architecture view of what the PR touches and how the pieces relate. Add a sequence when the PR's main idea is a flow.
- Each topic ("diagrams"): 0–2, at most one per kind, only when it answers a question the topic's prose and code don't answer faster.
- Return [] for small, local or obvious changes. Pure config, docs and tests rarely need one.
- Never repeat a component map: it belongs once, in the overview or the first topic that needs it; later topics show their own part.
- Shapes lean: concurrency and api toward sequence; feature, refactor and data toward architecture (before/after of structure); performance, data, concurrency and ui toward an illustration when a concrete state or proportion is the point. Any shape may use any kind.
Each entry: {"id": short unique id such as "overview-arch" or "t2-seq", "kind", "title": 2–6 words naming what it shows, "question": the reader's question, "takeaway": what the reader can explain or predict afterwards (an observable consequence, not "understand the architecture"), "focus": up to 8 participants or components named exactly as in the source, "needs": [...] (illustration, or "interactive" for an explorable architecture map), "evidence": [{"filePath", "startLine"}] new-side lines in that topic's hunks}.
The hunk index is incomplete evidence: plan only what the listed hunks support.`;

/** The planner schema's fields for diagram intents. */
export const DIAGRAM_INTENT_SCHEMA = `{ "id": string, "kind": "architecture" | "sequence" | "illustration", "title": string, "question": string, "takeaway": string, "focus": string[], "needs": string[], "evidence": [{ "filePath": string, "startLine": number }] }`;
