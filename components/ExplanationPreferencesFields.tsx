import { Fragment, useEffect, useId, useState, type ReactNode } from 'react';
import {
  EXPLANATION_STYLES,
  NOISE_LEVELS,
  explanationModel,
  modelChoice,
  normalizeExplanationPreferences,
  type ExplanationPreferences,
  type ReviewModel,
} from '../lib/explanation-options';
import { modelLabel as labelForModel, PROVIDERS } from '../lib/models';
import { effortLabels } from '../lib/effort';
import { ModelEffortSelect } from './ModelEffortSelect';
import { SearchableSelect } from './SearchableSelect';
import { SHAPE_CHOICES, type ShapeChoice } from '../lib/explanation-shape';
import { DIAGRAM_MODES, type DiagramsMode } from '../lib/explanation-diagrams';

export function ExplanationPreferencesFields({
  value,
  onChange,
  split = false,
  extensions = false,
  focusedSections = false,
  reviewModel,
  modelDefault = false,
  shape,
}: {
  /**
   * The Shape choice (lib/explanation-shape.ts), for one explanation: Detect (undefined), General or a shape. Only
   * Generate explanation shows it; repository settings never remember it.
   */
  shape?: { value?: ShapeChoice; onChange: (value: ShapeChoice | undefined) => void; id?: string; note?: ReactNode };
  value: ExplanationPreferences;
  onChange: (value: ExplanationPreferences) => void;
  split?: boolean;
  extensions?: boolean;
  /** Show the Focused sections choice (#562): in Settings it is the repository's default, in Generate explanation this explanation's. */
  focusedSections?: boolean;
  /**
   * Show the model and reasoning effort (#573), from every provider's models; unset hides them. The review model in
   * Settings is the default.
   */
  reviewModel?: ReviewModel;
  /** Offer "Use default", which clears the provider, model and effort (the repository settings). */
  modelDefault?: boolean;
}) {
  const id = useId();
  const activeOptions = [value.crossCheck, value.focusedSections].filter(Boolean).length;
  const Advanced = split ? 'details' : Fragment;
  const extensionsLabel = value.hiddenExtensions.map((extension) => extension || '[none]').join(', ');
  const [extensionText, setExtensionText] = useState(extensionsLabel);
  useEffect(() => setExtensionText(extensionsLabel), [extensionsLabel]);
  const chosen = reviewModel && explanationModel(value, reviewModel);
  const fallback = reviewModel && explanationModel({}, reviewModel);
  const modelLabel = (provider: keyof typeof PROVIDERS, model: string) =>
    `${PROVIDERS[provider].label} · ${labelForModel(provider, model)}`;
  return (
    <div className="explanation-preferences-fields">
      <fieldset className="explanation-style-options">
        <legend>Explanation style</legend>
        {EXPLANATION_STYLES.map((style) => (
          <label key={style.value}>
            <input
              type="radio"
              name={`${id}-style`}
              value={style.value}
              checked={value.style === style.value}
              onChange={() => onChange({ ...value, style: style.value })}
            />
            <span>
              <strong>{style.label}</strong>
              {!split && <small>{style.description}</small>}
            </span>
          </label>
        ))}
        {split && <small>{EXPLANATION_STYLES.find((style) => style.value === value.style)?.description}</small>}
      </fieldset>
      {value.style === 'custom' && (
        <label className="explanation-custom-label" htmlFor={`${id}-instructions`}>
          Custom instructions
          <textarea
            id={`${id}-instructions`}
            rows={4}
            maxLength={20000}
            value={value.customInstructions}
            placeholder="For example: focus on concurrency and explain the invariants each change preserves."
            onChange={(event) => onChange({ ...value, customInstructions: event.target.value })}
          />
          <small>Your global review instructions also apply.</small>
        </label>
      )}
      {reviewModel && chosen && fallback && (
        <div className="explanation-model-setting">
          <span id={`${id}-model`} className="explanation-model-label">
            Model and reasoning effort
          </span>
          {modelDefault && (
            <label className="repository-inherit">
              <input
                type="checkbox"
                checked={!modelChoice(value).model}
                onChange={(event) =>
                  onChange({
                    ...value,
                    ...(event.target.checked ? { provider: undefined, model: undefined, effort: undefined } : chosen),
                  })
                }
              />
              Use default ({modelLabel(fallback.provider, fallback.model)} · {effortLabels[fallback.effort]})
            </label>
          )}
          {(!modelDefault || !!modelChoice(value).model) && (
            <ModelEffortSelect
              label="Explanation model"
              describedBy={`${id}-model`}
              provider={chosen.provider}
              model={chosen.model}
              effort={chosen.effort}
              onChange={(selection) => onChange({ ...value, ...selection })}
            />
          )}
        </div>
      )}
      {shape && (
        <div className="explanation-shape-setting">
          <span id={`${id}-shape`} className="explanation-shape-label">
            Shape
          </span>
          <SearchableSelect
            id={shape.id}
            label="Explanation shape"
            describedBy={`${id}-shape-description`}
            className="explanation-shape-select"
            value={shape.value ?? 'detect'}
            options={SHAPE_CHOICES.map((choice) => ({ value: choice.value, label: choice.label }))}
            onValueChange={(next) => shape.onChange(next === 'detect' ? undefined : (next as ShapeChoice))}
          />
          <small id={`${id}-shape-description`} className="explanation-shape-description">
            {SHAPE_CHOICES.find((choice) => choice.value === (shape.value ?? 'detect'))?.description} For this
            explanation only.
          </small>
          {shape.note}
        </div>
      )}
      {!split && <ExplanationFileRules value={value} onChange={onChange} />}
      <div className="explanation-noise-setting">
        <span id={`${id}-noise`} className="explanation-noise-label">
          Reduce noise
        </span>
        <div className="explanation-noise-switch" role="radiogroup" aria-labelledby={`${id}-noise`}>
          {NOISE_LEVELS.map((level) => (
            <button
              type="button"
              role="radio"
              key={level.value}
              aria-checked={value.reduceNoise === level.value}
              tabIndex={value.reduceNoise === level.value ? 0 : -1}
              data-level={level.value}
              onClick={() => onChange({ ...value, reduceNoise: level.value })}
              onKeyDown={(event) => {
                const step =
                  event.key === 'ArrowRight' || event.key === 'ArrowDown'
                    ? 1
                    : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                      ? -1
                      : 0;
                if (!step) return;
                event.preventDefault();
                const index = NOISE_LEVELS.findIndex((l) => l.value === value.reduceNoise);
                const next = NOISE_LEVELS[(index + step + NOISE_LEVELS.length) % NOISE_LEVELS.length];
                onChange({ ...value, reduceNoise: next.value });
                const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role=radio]');
                buttons?.[NOISE_LEVELS.indexOf(next)]?.focus();
              }}
            >
              {level.label}
            </button>
          ))}
        </div>
        <small className="explanation-noise-description">
          {NOISE_LEVELS.find((level) => level.value === value.reduceNoise)?.description} Left-out changes stay in
          Changes.
        </small>
      </div>
      <div className="explanation-diagrams-setting">
        <span id={`${id}-diagrams`} className="explanation-diagrams-label">
          Diagrams
        </span>
        <div className="explanation-diagrams-switch" role="radiogroup" aria-labelledby={`${id}-diagrams`}>
          {DIAGRAM_MODES.map((mode) => {
            const current = value.diagrams ?? 'automatic';
            const choose = (next: DiagramsMode) =>
              onChange({ ...value, diagrams: next === 'automatic' ? undefined : next });
            return (
              <button
                type="button"
                role="radio"
                key={mode.value}
                aria-checked={current === mode.value}
                tabIndex={current === mode.value ? 0 : -1}
                data-level={mode.value}
                onClick={() => choose(mode.value)}
                onKeyDown={(event) => {
                  const step =
                    event.key === 'ArrowRight' || event.key === 'ArrowDown'
                      ? 1
                      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                        ? -1
                        : 0;
                  if (!step) return;
                  event.preventDefault();
                  const index = DIAGRAM_MODES.findIndex((m) => m.value === current);
                  const next = DIAGRAM_MODES[(index + step + DIAGRAM_MODES.length) % DIAGRAM_MODES.length];
                  choose(next.value);
                  event.currentTarget.parentElement
                    ?.querySelectorAll<HTMLButtonElement>('[role=radio]')
                    [DIAGRAM_MODES.indexOf(next)]?.focus();
                }}
              >
                {mode.label}
              </button>
            );
          })}
        </div>
        <small className="explanation-diagrams-description">
          {DIAGRAM_MODES.find((mode) => mode.value === (value.diagrams ?? 'automatic'))?.description}
          {value.diagrams !== 'off' && ' Each diagram uses a few model calls, within your usage limits.'}
        </small>
      </div>
      <Advanced>
        {split && <summary>Advanced options{activeOptions > 0 && <span> · {activeOptions} on</span>}</summary>}
        {focusedSections && (
          <label className="explanation-focused-setting">
            <input
              type="checkbox"
              checked={value.focusedSections}
              onChange={(event) => onChange({ ...value, focusedSections: event.target.checked })}
            />
            <span>
              <strong>Split large changes by section</strong>
              <small>
                Each section shows only the part of a large change it explains, and code no section needs is listed on
                its own. Changes still shows every line. Works when Write sections in parallel is on in Settings.
              </small>
            </span>
          </label>
        )}
        <label className="explanation-cross-check-setting">
          <input
            type="checkbox"
            checked={!!value.crossCheck}
            onChange={(event) => onChange({ ...value, crossCheck: event.target.checked || undefined })}
          />
          <span>
            <strong>Cross-check text against the code</strong>
            <small>
              After the explanation opens, check each section's text against its code and correct clear errors. Uses one
              extra model call per section, within your usage limits.
            </small>
          </span>
        </label>
      </Advanced>
      {extensions && (
        <label className="explanation-custom-label" htmlFor={`${id}-extensions`}>
          Hidden extensions
          <input
            id={`${id}-extensions`}
            value={extensionText}
            placeholder=".snap, .lock"
            onChange={(event) => setExtensionText(event.target.value)}
            onBlur={() =>
              onChange(
                normalizeExplanationPreferences({
                  ...value,
                  hiddenExtensions: extensionText
                    .split(/[\s,]+/)
                    .filter(Boolean)
                    .map((extension) => (extension === '[none]' ? '' : extension)),
                })
              )
            }
          />
          <small>Separate extensions with commas. Use [none] for files without an extension.</small>
        </label>
      )}
    </div>
  );
}

export function ExplanationFileRules({
  value,
  onChange,
  disabled,
  compact,
}: {
  value: ExplanationPreferences;
  onChange: (value: ExplanationPreferences) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="explanation-file-rules">
      <legend>{compact ? 'Exclude' : 'Exclude from the explanation'}</legend>
      <label>
        <input
          type="checkbox"
          checked={value.excludeGenerated}
          onChange={(event) => onChange({ ...value, excludeGenerated: event.target.checked })}
        />
        Generated files
      </label>
      <label>
        <input
          type="checkbox"
          checked={value.excludeTests}
          onChange={(event) => onChange({ ...value, excludeTests: event.target.checked })}
        />
        Test files
      </label>
    </fieldset>
  );
}
