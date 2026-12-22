import { Check, ClipboardX, Copy } from 'lucide-react';
import { useCopyToClipboard } from '../lib/use-copy';
import { Button } from './ui/button';

/** Preserve the compact toolbar layout on failure and leave the same button focused for retry. */
export function CopyIconButton({ text, subject, title, variant }: {
  text: string;
  subject: string;
  title?: string;
  variant: 'outline' | 'ghost';
}) {
  const { state, copy } = useCopyToClipboard(2000);
  const label = state === 'failed' ? `Couldn’t copy ${subject}. Try again.`
    : state === 'copied' ? `Copied ${subject}` : `Copy ${subject}`;
  const Icon = state === 'failed' ? ClipboardX : state === 'copied' ? Check : Copy;
  return (
    <Button
      type="button"
      variant={variant}
      size="icon-sm"
      title={state === 'idle' ? title ?? label : label}
      aria-label={label}
      onClick={() => copy(text)}
    >
      <Icon aria-hidden="true" size={variant === 'ghost' ? 13 : 16} className={state === 'failed' ? 'text-destructive' : undefined} />
      <span className="sr-only" role="status">{state === 'idle' ? '' : label}</span>
    </Button>
  );
}
