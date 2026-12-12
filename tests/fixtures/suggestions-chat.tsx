import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChangesCommentComposer } from '../../components/ChangesCommentComposer';
import { ReviewSelectionActions } from '../../components/ReviewSelectionActions';
import { PrFileChat } from '../../components/PrFileChat';
import { DEFAULT_FAST_CLAUDE_MODEL } from '../../lib/models';
import { fileRevisionKey, type SuggestionDraftRequest } from '../../lib/pr-changes';
import { selectionFitsLines } from '../../lib/suggestions';
import { draftSuggestion, offerSuggestion } from '../../lib/use-suggestion-draft';
import type { SelectionPlace } from '../../lib/selection-suggest';
import type { Preferences } from '../../lib/types';
import '../../src/globals.css';
import { applyFixtureTheme } from './fixture-theme';

/**
 * Chat-drafted suggestions (#405, phase 5), synthetic, with the chat run mocked: no model is ever called.
 * - `#drafted`: a composer that Suggest a change… drafts into; `window.suggestionsChat.finish` answers the run.
 * - `#changed`: a draft whose lines changed meanwhile: it is not inserted.
 * - `#selection` and `#unavailable`: the selection bar's Suggest a change…, available and not.
 * - `#chat`: file chat with an answer that holds a suggestion; Use as suggestion puts it in `#from-chat`.
 * tests/suggestions-chat-browser.ts.
 */
const lines = ['  const items = load();', '  return items[0];'];
const requests: SuggestionDraftRequest[] = [];
// The store's keys as a composer outside any review scope makes them (lib/use-suggestion-draft.ts useSuggestionKey).
const scoped = (key: string) => `\u0000${key}`;
const cancelled: string[] = [];
const posts: { body: string; now: boolean }[] = [];
let answer: ((lines: string[]) => void) | undefined;
let refuse: ((error: Error) => void) | undefined;
const chat = {
  url: 'https://github.com/acme/app/pull/12',
  path: 'src/queue.ts',
  baseSha: 'abc1234567',
  headSha: 'def4567890',
};
// A saved file chat conversation: a question about lines 40–41 and an answer with one suggestion block.
localStorage.setItem(
  `gnosis-file-chat:v1:${fileRevisionKey(chat.url, chat.path, chat.baseSha, chat.headSha)}`,
  JSON.stringify([
    {
      id: 'q1',
      role: 'user',
      content: 'Can this handle an empty list?',
      selection: `After lines 40–41 of src/queue.ts:\n${lines.join('\n')}`,
    },
    {
      id: 'a1',
      role: 'assistant',
      content:
        'Not yet: `items[0]` is undefined on an empty list. Return early:\n\n```suggestion\n  const items = load();\n  if (!items.length) return undefined;\n  return items[0];\n```',
    },
  ])
);
Object.assign(window, {
  electronAPI: {
    // The fixture platform (tests/fixtures/workbench.tsx), so keys and labels do not follow the runner.
    platform: 'darwin',
    openExternal: async () => {},
    loadPrImage: () => Promise.resolve(''),
    getGitHubProfile: () => Promise.resolve(null),
    loadPreferences: () => Promise.resolve({}),
    saveChatPreferences: () => Promise.resolve(),
    checkCliInstalled: () => Promise.resolve({ installed: true, resolvedPath: '/usr/local/bin/claude' }),
    cancelChat: (id: string) => {
      cancelled.push(id);
      refuse?.(new Error('GNOSIS_CANCELLED'));
      return Promise.resolve();
    },
    // The chat run, mocked: the suite answers it, refuses it, or stops it.
    draftPrSuggestion: (request: SuggestionDraftRequest) => {
      requests.push(request);
      return new Promise<{ lines: string[] }>((resolve, reject) => {
        answer = (next) => resolve({ lines: next });
        refuse = reject;
      });
    },
    askPrFile: () => Promise.reject(new Error('Not in this fixture.')),
  },
});
const request = (key: string, instruction?: string) =>
  draftSuggestion(scoped(key), {
    ...chat,
    startLine: 40,
    line: 41,
    lines,
    ...(instruction ? { instruction } : {}),
    provider: 'claude',
    model: DEFAULT_FAST_CLAUDE_MODEL,
  });
Object.assign(window, {
  suggestionsChat: {
    requests,
    cancelled,
    posts,
    places: [] as { place: SelectionPlace; instruction: string }[],
    start: (key: string, instruction?: string) => void request(key, instruction),
    finish: (next: string[]) => answer?.(next),
    fail: (message: string) => refuse?.(new Error(message)),
    // The lines changed under the draft: it was asked about other text than the composer's.
    openChat: () => openChat(),
    offerChanged: () =>
      offerSuggestion(scoped('changed'), {
        lines: ['x'],
        sent: ['  const items = loadAll();', '  return items[0];'],
        label: 'Sonnet 5.5',
      }),
  },
});
const state = window as unknown as { suggestionsChat: { places: { place: SelectionPlace; instruction: string }[] } };

function Code({ id, problem }: { id: string; problem?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={ref}
      id={id}
      className="changes-code"
      style={{ fontFamily: 'var(--font-mono)', padding: 8, border: '1px solid var(--border)' }}
    >
      <ReviewSelectionActions
        containerRef={ref}
        resetKey={id}
        onAsk={() => {}}
        path="src/queue.ts"
        suggest={{
          problem: (place) =>
            problem ??
            (place.lines.some((row) => row.type === 'deletion') ? 'Suggestions replace new lines.' : undefined),
          onSuggest: (place, instruction) => state.suggestionsChat.places.push({ place, instruction }),
        }}
      />
      <div data-code="">
        {lines.map((text, i) => (
          <div
            key={i}
            data-line={40 + i}
            data-line-type="change-addition"
            data-file-path="src/queue.ts"
            style={{ whiteSpace: 'pre' }}
          >
            {text}
          </div>
        ))}
      </div>
    </div>
  );
}

let openChat = () => {};
function Fixture() {
  const [chatNote, setChatNote] = useState('');
  // File chat opens on request: it takes the keyboard as it opens, as in the app.
  const [chatOpen, setChatOpen] = useState(false);
  openChat = () => setChatOpen(true);
  return (
    <main style={{ maxWidth: 760, margin: '24px auto', padding: 16, display: 'grid', gap: 24 }}>
      <section id="drafted">
        <ChangesCommentComposer
          draftKey="drafted"
          label="Comment on new lines 40–41 · PR #12"
          suggestionSource={{ lines }}
          onSave={(body, now) => {
            posts.push({ body, now });
            return Promise.resolve();
          }}
          onCancel={() => {}}
        />
      </section>
      <section id="changed">
        <ChangesCommentComposer
          draftKey="changed"
          label="Comment on new lines 40–41 · PR #12"
          suggestionSource={{ lines }}
          onSave={() => Promise.resolve()}
          onCancel={() => {}}
        />
      </section>
      <Code id="selection" />
      <Code id="unavailable" problem="Claude was not found. Open Settings → Integrations for AI setup." />
      <section id="from-chat">
        <ChangesCommentComposer
          draftKey="from-chat"
          label="Comment on new lines 40–41 · PR #12"
          suggestionSource={{ lines }}
          onSave={() => Promise.resolve()}
          onCancel={() => {}}
        />
        {chatNote && <p role="status">{chatNote}</p>}
      </section>
      <section id="chat" style={{ position: 'relative', height: 420 }}>
        {chatOpen && (
          <PrFileChat
            request={chat}
            preferences={{ provider: 'claude', model: DEFAULT_FAST_CLAUDE_MODEL } as Preferences}
            selection=""
            onClose={() => {}}
            // As Changes does it (PrFileInspection): only onto lines that still read as selected.
            onUseSuggestion={(suggestion) => {
              if (!selectionFitsLines(suggestion.code, lines)) setChatNote('The selected lines changed.');
              else offerSuggestion(scoped('from-chat'), { lines: suggestion.lines, sent: lines, label: 'chat' });
            }}
          />
        )}
      </section>
      <style>{`#chat > .chat-panel {position:absolute;inset:0;width:100%;max-width:100%;height:100%;border-left:0;}`}</style>
    </main>
  );
}
const container = document.getElementById('root');
applyFixtureTheme();
if (container) createRoot(container).render(<Fixture />);
