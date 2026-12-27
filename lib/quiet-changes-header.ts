import { ArrowDownUp, ArrowRightLeft, Brush, Import, ListOrdered, Lock, Package, Parentheses, Pilcrow, Quote, Replace, SquareSlash, WrapText, type LucideIcon } from 'lucide-react';
import { noiseLabel, noiseStat, quietKind, runSwitches, type FileNoise } from './semantic-noise';
import { NOISE_SWITCHES, noiseSwitchInfo, type BlockSwitch, type NoiseSwitch } from './noise-switches';

/** Each noise switch's icon, the same in bars, labels, headers, the tree, the switches and the ledger. */
const ICONS: Record<NoiseSwitch, LucideIcon> = {
  whitespace: Pilcrow,
  'line-breaks': WrapText,
  quotes: Quote,
  commas: Brush,
  semicolons: Parentheses,
  comments: SquareSlash,
  imports: Import,
  reorder: ArrowDownUp,
  'import-order': ListOrdered,
  renames: Replace,
  dependencies: Package,
  moves: ArrowRightLeft,
  generated: Lock,
};

/** Each switch with its icon and words (lib/noise-switches.ts). `detail` says why its changes are safe to hide. */
export const QUIET_KINDS = NOISE_SWITCHES.map((info) => ({ ...info, Icon: ICONS[info.id] }));
export const quietKindInfo = (id: NoiseSwitch) => ({ ...noiseSwitchInfo(id), Icon: ICONS[id] });

/** What a file header says about its hidden changes (#396), after its `+N −M`. */
export interface QuietHeader {
  /** "Reformatted", "Line breaks only", or the hidden lines: "90 line breaks · 12 comments". */
  text: string;
  title: string;
  /** The switch that leads, for the icon. */
  kind: BlockSwitch;
  /** When some changes show: the code's own `+N −M`, the file's less the hidden lines. */
  code?: { added: number; deleted: number };
}

/**
 * The file header's words for a file's hidden changes: a whole hidden file names its kind, or "Reformatted" when it
 * reads as a formatter run; a file with code too says how much of each, with the code's own counts first, so the
 * header's `+N −M` is not mistaken for code.
 */
export function quietHeader(noise: FileNoise, additions: number, deletions: number): QuietHeader {
  const label = noiseLabel(noise.kinds);
  const kind = quietKind(noise.kinds);
  if (noise.all)
    return {
      text: noise.reformatted ? 'Reformatted' : label,
      kind,
      title: noise.reformatted
        ? 'Every change keeps the code’s tokens and syntax tree, across the file: it reads as a formatter run.'
        : `Every change in this file is hidden by a noise switch. ${runSwitches(noise.kinds)
            .map((id) => `${noiseSwitchInfo(id).label}: ${noiseSwitchInfo(id).description}`)
            .join(' ')}`,
    };
  const added = Math.max(0, additions - noise.added),
    deleted = Math.max(0, deletions - noise.deleted);
  const words = noiseStat(noise) ?? '';
  return {
    text: words,
    kind,
    code: { added, deleted },
    title: `${(noise.added + noise.deleted).toLocaleString()} changed lines are hidden (${words}); the code changes are +${added} −${deleted}.`,
  };
}
