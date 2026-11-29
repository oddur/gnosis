import { useState } from 'react';
import { SearchableSelect } from './SearchableSelect';
import {
  CUSTOM_COMMAND_LIMIT,
  EDITOR_KINDS,
  JETBRAINS_IDES,
  customCommandProblem,
  type EditorKind,
  type EditorPreference,
  type JetBrainsIde,
} from '../lib/editor-preference';

const KIND_LABELS: Record<EditorKind, string> = {
  vscode: 'VS Code',
  cursor: 'Cursor',
  zed: 'Zed',
  jetbrains: 'JetBrains',
  custom: 'Custom command',
};
const KIND_HELP: Record<EditorKind, string> = {
  vscode: 'Opens through the vscode:// link VS Code registers.',
  cursor: 'Opens through the cursor:// link Cursor registers.',
  zed: 'Opens through the zed:// link Zed registers.',
  jetbrains: 'Opens through JetBrains Toolbox, in the project named after your clone’s folder.',
  custom: 'Runs the program directly, without a shell. {path}, {line} and {column} each fill one argument.',
};

/**
 * Settings › Integrations › Editor (#405 phase 2): which editor **Open in <editor>** launches. Files open from the
 * repository's linked local clone (Repository settings › Local clone).
 */
export function EditorSettings({
  value,
  onChange,
}: {
  value: EditorPreference;
  /** `save: false` stages a typed command; it saves on blur, as the program paths below do. */
  onChange: (next: EditorPreference, save?: boolean) => void;
}) {
  const [touched, setTouched] = useState(false);
  const problem = value.kind === 'custom' ? customCommandProblem(value.command) : undefined;
  return (
    <section className="flex flex-col items-start gap-3" aria-labelledby="editor-title" data-editor-settings="">
      <h3 id="editor-title" className="text-sm font-medium">
        Editor
      </h3>
      <div className="settings-field">
        <span id="editor-kind-label">Open files in</span>
        <div
          role="group"
          aria-labelledby="editor-kind-label"
          aria-describedby="editor-kind-description"
          className="flex flex-wrap gap-x-4 gap-y-2"
        >
          {EDITOR_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={value.kind === kind}
              onClick={() => {
                if (kind !== 'custom') setTouched(false);
                onChange({ ...value, kind, ...(kind === 'jetbrains' ? { jetbrainsIde: value.jetbrainsIde ?? 'idea' } : {}) });
              }}
              className={`text-sm pb-0.5 border-b transition-colors ${
                value.kind === kind
                  ? 'text-foreground border-[var(--ring)]'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              {KIND_LABELS[kind]}
            </button>
          ))}
        </div>
        <p id="editor-kind-description" className="settings-description">
          {KIND_HELP[value.kind]} Files open from the repository’s local clone, set in Repository settings.
        </p>
      </div>
      {value.kind === 'jetbrains' && (
        <div className="settings-field">
          <label htmlFor="editor-jetbrains-ide">JetBrains IDE</label>
          <SearchableSelect
            id="editor-jetbrains-ide"
            label="JetBrains IDE"
            value={value.jetbrainsIde ?? 'idea'}
            options={JETBRAINS_IDES.map((ide) => ({ value: ide.tag, label: ide.name }))}
            onValueChange={(tag) => onChange({ ...value, jetbrainsIde: tag as JetBrainsIde })}
          />
        </div>
      )}
      {value.kind === 'custom' && (
        <div className="flex w-full flex-col gap-1.5">
          <label htmlFor="editor-command" className="text-sm font-medium text-foreground">
            Command
          </label>
          <input
            id="editor-command"
            type="text"
            spellCheck={false}
            autoComplete="off"
            maxLength={CUSTOM_COMMAND_LIMIT}
            value={value.command ?? ''}
            placeholder="code --goto {path}:{line}:{column}"
            aria-invalid={touched && !!problem}
            aria-describedby="editor-command-description"
            onChange={(event) => onChange({ ...value, command: event.target.value }, false)}
            onBlur={() => {
              setTouched(true);
              onChange(value);
            }}
            className="bg-transparent border-0 border-b border-border px-0 py-1 font-mono text-sm text-foreground placeholder:text-muted-foreground transition-colors"
          />
          <p
            id="editor-command-description"
            className="slide-meta"
            role={touched && problem ? 'alert' : undefined}
          >
            {touched && problem ? problem : 'Quote words with spaces. Use the program’s full path if Gnosis cannot find it. On Windows, name the .exe, such as Code.exe: a .cmd file needs a shell to run.'}
          </p>
        </div>
      )}
    </section>
  );
}
