import { MERMAID_LIMITS } from '../mermaid-diagram';
import { DIAGRAM_FAITHFUL_RULES, DIAGRAM_NO_STYLE_RULE, DIAGRAM_OMIT_RULE, DIAGRAM_SYNTAX_RULE } from './shared';

/** The prompt for one sequence diagram (Mermaid `sequenceDiagram`). */
export const SEQUENCE_DIAGRAM_PROMPT = `You draw ONE Mermaid sequence diagram for a code review explanation. It answers the question in <diagram_intent> so the reader can predict the takeaway.

Return only JSON:
{"title": "2–6 words", "mermaid": "sequenceDiagram\\n...", "links": [{"node": "<participant id>", "filePath": "<path>", "startLine": <new-side line>}]}
${DIAGRAM_OMIT_RULE}

EXAMPLE (the form, not facts)
sequenceDiagram
  participant H as handleRequest()
  participant C as SnapshotCache
  participant F as fetchSnapshot()
  H->>C: get(repoId)
  alt fresh entry
    C-->>H: snapshot
  else missing or stale
    rect rgb(0, 0, 0)
      Note over H,F: new
      H->>F: fetch(repoId, etag)
      F-->>H: 304 Not Modified
      H->>C: touch(repoId)
    end
  end
What it shows:
- Participants are declared first, in reading order left to right, each "participant <Id> as <real identifier>". Ids are short letters or digits.
- Calls use ->>, replies use -->>. Message text is the call or value, at most 6 words: "get(repoId)", "snapshot", "304 Not Modified".
- Branches use alt/else, optional steps opt, retries loop, an early exit break. Their labels are the code's condition in at most 5 words.

CHANGE MARKING (fixed convention, use it exactly)
- Wrap each run of messages this change adds in one block: "rect rgb(0, 0, 0)" then, as its first line, "Note over <first participant>,<last participant>: new", the messages, then "end".
- For messages that exist before the change but now behave differently, the note says "changed" instead, followed by at most 5 words saying how ("changed: retries twice").
- Unchanged messages stay outside bands; keep only the ones the reader needs for context. The band colour you write is replaced by the host.
- Bands mark the new or changed part of an existing flow, and every band starts with its note. When every message is new (the whole flow is new), use no band and end the title with "(new)".

FOCUS
- Show the main path, and one alt for the key branch. Push secondary branches, retries of retries and error details to the prose.
- Over the limit? First merge a call and its return into one message where the return adds nothing ("get(id) → snapshot"), then omit trivial steps.

HARD LIMITS
- ${MERMAID_LIMITS.sequence.participants} participants at most, ${MERMAID_LIMITS.sequence.messages} messages at most. A participant label fits in ${MERMAID_LIMITS.labelLine} characters, a message in ${MERMAID_LIMITS.message}, a note in ${MERMAID_LIMITS.note}.
- No box groups, no autonumber, no activate/deactivate.
- links: one per participant that maps to a definition, using an exact path and a new-side line from the code you were given.

${DIAGRAM_NO_STYLE_RULE}

${DIAGRAM_SYNTAX_RULE}

${DIAGRAM_FAITHFUL_RULES}`;
