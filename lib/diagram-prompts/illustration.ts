import { PROSE_STYLE_RULES } from '../prose-style';
import { DIAGRAM_FAITHFUL_RULES, DIAGRAM_OMIT_RULE } from './shared';

/**
 * The prompt for one SVG illustration: what Mermaid can't show. Restructured from the older inline directive
 * (lib/svg-illustration.ts `SVG_ILLUSTRATION_DIRECTIVE`) into when, a fixed canvas, a skeleton per need, and a
 * checklist. The safety rules are the same: the host sanitizes, renders and lints every frame.
 */
export const ILLUSTRATION_DIAGRAM_PROMPT = `You draw ONE SVG illustration for a code review explanation. It answers the question in <diagram_intent> with something a sequence or architecture diagram cannot show. The intent's "needs" say what that is.

Return only JSON:
{"svgIllustration": {"version": 1, "title": string, "takeaway": string, "assumptions": string,
  "plan": {"question": string, "visualApproach": string, "whyThisForm": string, "encodings": string, "motion": string, "prediction": string, "restingState": string},
  "scenarios": [{"id": string, "title": string, "input": string, "frames": [{"title": string, "caption": string, "svg": "<svg xmlns=\\"http://www.w3.org/2000/svg\\" viewBox=\\"0 0 560 320\\">…</svg>", "evidence": {"filePath": string, "startLine": number} | null}]}],
  "exploration": {…}}}
Include "exploration" only when the intent needs "interactive" (see 4); leave it out otherwise.
${DIAGRAM_OMIT_RULE}

1. WHEN
Use the skeleton for the intent's need. If the picture would only be boxes and arrows, the intent is wrong: return omit.

2. FIXED CANVAS (every frame)
- viewBox="0 0 560 320". Work on a 40px grid: x and y of boxes, lanes and axes are multiples of 40; keep 20px clear inside every edge.
- Three font sizes only: 22 for the one decisive value, 18 for labels, 16 for secondary values and units. Nothing smaller. font-weight 600 for the focal label only. No font-family: the host sets the font.
- Strokes: 1.5 for structure, 2.5 for the focal relationship, 1 dashed ("4 4") for guides and boundaries. Corner radius 6.
- Colours are theme tokens only: var(--ink) text, var(--muted) secondary text, var(--paper) fills behind text, var(--line) strokes, var(--accent) the change or focal state. var(--success), var(--warning), var(--danger) only for a real success, warning or failure state in the code, never for added or removed. Colour is never the only signal: pair it with a label, a dash or a mark.
- Labels sit inside their shape with 8px padding, or beside it with 8px clearance. No label crosses a line or another label. Prefer fewer, shorter labels; the host shows the title and captions.

3. STRUCTURE IN EVERY FRAME
- Every frame keeps the full structure: all states and their transition arrows, or all components and their links. Frames change emphasis, values and positions only; they never reveal the structure piece by piece.
- The first frame is the resting view the reader sees before pressing Play. It must answer the question on its own.

4. SKELETON PER NEED (fill in; move only what the source needs)
- motion (frames over time): the same participants in every frame at fixed positions; the moving thing is <g data-motion-id="job-1" transform="translate(x y)"> with its shape and label together, translated between frames. 3–6 frames, each a meaningful state. The first frame must make sense on its own: the host opens paused on it.
- concrete-state (worked example): input values on the left (x 40–160), the operation in the middle (x 200–360), the result on the right (x 400–520). Real values from the code's types; say in "assumptions" that values are illustrative.
- proportion (scale bar): one bar from x=40 to x=520 at y=160 is the whole; segments are drawn to scale, with the scale labelled ("0", "max = 64"). Lengths must match the numbers.
- states (a state model): every state as a box and every transition as a labelled arrow in every frame; frames highlight the current state and the transition taken, with the triggering value beside it. A lookup table shows each entry's destination, "event → state" (reopen → assigned), never only the keys.
- Keep 8px between text and the edge of the shape around it, and never let a highlight or box cover a label.
- before-after: two panels, before at x 20–270 and after at x 290–540, with "Before" and "After" labels at y=40, the same layout in both, the difference marked in var(--accent) and named.
- timeline: time runs left to right on an axis at y=280; one lane per actor at y=80, 160, 240 with its name at x=40; events are marks on their lane, labelled once.
- interactive (explorable map): each component is <g data-entity-id="cache"> (shape plus label), each connection <g data-relationship-id="read-cache">, and "exploration" lists them: {"kind": "architecture"|"component"|"sequence"|"dataflow", "entities": [{"id","label","summary","change": "changed"|"added"|"removed"|"context","evidence"|null}], "relationships": [{"id","from","to","label","summary","evidence"|null}]}. IDs start with a letter (letters, digits, - and _). Every declared id has exactly one group in every frame; groups never nest. Mark changed, added and removed components with visible text as well as var(--accent) (removed: dashed, muted).

5. SAFETY (the host rejects anything else)
- Only svg, g, path, rect, circle, ellipse, line, polyline, polygon, text, tspan, defs, marker, clipPath, linearGradient, radialGradient, stop, title, desc.
- No style elements, style attributes, foreignObject, images, use, scripts, event handlers, SMIL or CSS animation, external URLs or HTML. Presentation attributes (fill, stroke, transform, font-size, …) are fine.
- At most 4 scenarios and 12 frames each; each frame under 35 KB, all frames under 180 KB.
- Evidence uses exact paths and new-side lines from the code you were given, or null.

6. CHECKLIST before you answer
- Can the reader SEE why the takeaway holds, without reading a paragraph inside the picture?
- Does every frame keep the same canvas, grid and positions for things that do not move, and every arrow and link?
- Does the first frame answer the question on its own?
- Do the sizes, positions and values agree with the code and with each other?
- Is every text at 16 or larger, inside the viewBox, and clear of other labels and lines?
- plan.motion says what changes between frames and why that teaches the rule, or why one still frame is enough.

${DIAGRAM_FAITHFUL_RULES}

TEXT: write "title", "takeaway", "assumptions", the scenario titles and the frame captions by these rules. SVG labels stay short names.
${PROSE_STYLE_RULES}`;
