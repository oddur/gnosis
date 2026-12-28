import { useId, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import {
  NOISE_LEVELS,
  levelInfo,
  levelOf,
  levelPosition,
  levelSwitches,
  steppedLevel,
  type NoiseLevel,
} from '../lib/noise-levels';
import type { NoiseSwitches } from '../lib/noise-switches';

const LAST = NOISE_LEVELS.length - 1;
const lines = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'line' : 'lines'}`;

/**
 * The noise level slider (lib/noise-levels.ts): five stops, None to Max, that set the noise switches in one move. A set
 * of switches that equals no level is Custom: the thumb sits between stops and says so, and the next move replaces it
 * with a level. Arrow keys, Home and End move it; the stops' labels can be clicked.
 */
export function NoiseLevelSlider({
  filter,
  onChange,
  hidden,
  scope = 'PR',
  disabled,
  note,
  compact,
  label = 'Hide noise',
}: {
  filter: NoiseSwitches;
  onChange: (next: NoiseSwitches) => void;
  /** Changed lines the current switches hide here, where a PR is open. */
  hidden?: number;
  scope?: 'PR' | 'file';
  /** Every switch is set for the repository: the slider shows the level and cannot move. */
  disabled?: boolean;
  /** A line under the description, such as what the repository sets. */
  note?: string;
  compact?: boolean;
  label?: string;
}) {
  const level = levelOf(filter);
  const position = levelPosition(filter);
  const info = levelInfo(level);
  const labelId = useId();
  const descriptionId = useId();
  const track = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const choose = (next: NoiseLevel) => {
    if (disabled || next === level) return;
    onChange(levelSwitches(next));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowUp: 1, PageUp: 1, ArrowLeft: -1, ArrowDown: -1, PageDown: -1 }[event.key] as
      | 1
      | -1
      | undefined;
    let next: NoiseLevel | undefined;
    if (step) next = steppedLevel(position, step);
    else if (event.key === 'Home') next = NOISE_LEVELS[0].id;
    else if (event.key === 'End') next = NOISE_LEVELS[LAST].id;
    if (!next) return;
    event.preventDefault();
    choose(next);
  };
  const levelAt = (clientX: number): NoiseLevel => {
    const box = track.current?.getBoundingClientRect();
    if (!box?.width) return NOISE_LEVELS[Math.round(position)].id;
    const fraction = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    return NOISE_LEVELS[Math.round(fraction * LAST)].id;
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) return;
    dragging.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.focus();
    choose(levelAt(event.clientX));
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (dragging.current) choose(levelAt(event.clientX));
  };
  const stopDragging = () => {
    dragging.current = false;
  };
  const percent = (index: number) => `${(index / LAST) * 100}%`;

  return (
    <div
      className="noise-level"
      data-noise-level={level}
      data-compact={compact || undefined}
      data-disabled={disabled || undefined}
    >
      <div className="noise-level-heading">
        <span id={labelId} className="noise-level-title">
          {label}
        </span>
        <span className="noise-level-current" data-noise-level-current={level}>
          {info.label}
        </span>
      </div>
      <div
        className="noise-level-slider"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-labelledby={labelId}
        aria-describedby={descriptionId}
        aria-valuemin={0}
        aria-valuemax={LAST}
        aria-valuenow={position}
        aria-valuetext={info.label}
        aria-disabled={disabled || undefined}
        data-noise-level-slider=""
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={stopDragging}
        onPointerCancel={stopDragging}
      >
        <div className="noise-level-track" ref={track}>
          <div className="noise-level-fill" style={{ width: percent(position) }} />
          {NOISE_LEVELS.map((stop, i) => (
            <span
              key={stop.id}
              className="noise-level-tick"
              data-reached={i <= position || undefined}
              style={{ left: percent(i) }}
            />
          ))}
          <span
            className="noise-level-thumb"
            data-custom={level === 'custom' || undefined}
            style={{ left: percent(position) }}
          />
        </div>
      </div>
      <div className="noise-level-stops" aria-hidden="true">
        {NOISE_LEVELS.map((stop, i) => (
          <button
            key={stop.id}
            type="button"
            tabIndex={-1}
            className="noise-level-stop"
            data-noise-level-stop={stop.id}
            data-current={stop.id === level || undefined}
            disabled={disabled}
            style={{ left: percent(i) }}
            onClick={() => choose(stop.id)}
          >
            {stop.label}
          </button>
        ))}
      </div>
      <p id={descriptionId} className="noise-level-description">
        <span data-noise-level-description="">{info.description}</span>
        {hidden !== undefined && (
          <>
            {' '}
            <span className="noise-level-count" data-noise-level-hidden={hidden}>
              {hidden ? `${lines(hidden)} hidden in this ${scope}.` : `Nothing hidden in this ${scope}.`}
            </span>
          </>
        )}
        {note && (
          <>
            {' '}
            <span data-noise-level-note="">{note}</span>
          </>
        )}
      </p>
    </div>
  );
}
