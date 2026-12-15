import { FileDown, FileText, GitPullRequest, Layers, Link2, ShieldCheck } from 'lucide-react';
import { ENCRYPTED_EXPORT_FILE_NAME, exportFileName, type ExplanationSnapshot, type SnapshotCode } from '../lib/explanation-snapshot';
import { DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';

export interface DeliveryOptions {
  /** Both destinations share a session. Switching keeps drafts, closing clears them. */
  sessionOpen?: boolean;
  initialCode?: SnapshotCode;
  onSwitch?: (code: SnapshotCode) => void;
}

type Destination = 'link' | 'file';

export function DeliveryHeader({ mode, disabled, switchTo, snapshot }: {
  mode: Destination;
  disabled: boolean;
  switchTo?: () => void;
  snapshot?: ExplanationSnapshot;
}) {
  const meta = snapshot?.meta;
  const link = mode === 'link';
  return (
    <DialogHeader className="delivery-header">
      <DialogTitle>Share explanation</DialogTitle>
      <DialogDescription className="delivery-scope">
        {meta ? <>
          {meta.scope === 'stack' ? <Layers size={15} /> : <GitPullRequest size={15} />}
          <span title={meta.title}>{meta.repo}</span>
          {meta.scope === 'stack' ? `${meta.prs.length} PRs` : meta.prs[0] && `#${meta.prs[0].number}`}
          {meta.headSha && <code title={meta.headSha}>{meta.headSha.slice(0, 7)}</code>}
        </> : link ? 'Create an encrypted link on gnosis.to.' : 'Save an HTML file that opens offline.'}
      </DialogDescription>
      {switchTo && <div className="delivery-modes" role="group" aria-label="Share as">
        <button type="button" aria-pressed={link} disabled={disabled} onClick={link ? undefined : switchTo}>
          <Link2 size={15} /> Share link
        </button>
        <button type="button" aria-pressed={!link} disabled={disabled} onClick={link ? switchTo : undefined}>
          <FileDown size={15} /> Export HTML
        </button>
      </div>}
    </DialogHeader>
  );
}

type Preview = { mode: 'link'; title?: string; summary?: string; expiry: string; post?: boolean } | { mode: 'file'; encrypted: boolean };

export function DeliveryPreview({ snapshot, code, preview }: {
  snapshot?: ExplanationSnapshot;
  code: SnapshotCode;
  preview: Preview;
}) {
  const files = snapshot && new Set(snapshot.sections.flatMap(section => section.files.map(file => file.path))).size;
  const link = preview.mode === 'link';
  const title = link ? preview.title === undefined ? 'Gnosis explanation · private' : preview.title || 'Enter a title'
    : preview.encrypted ? ENCRYPTED_EXPORT_FILE_NAME : snapshot ? exportFileName(snapshot.meta) : 'Preparing file…';
  return (
    <aside className="delivery-preview" aria-label={link ? 'Link preview' : 'Exported file'}>
      <h3>{link ? 'Link preview' : 'Exported file'}</h3>
      <div className="delivery-sample">
        <div>{link ? <><Link2 size={14} /> gnosis.to</> : <><FileText size={14} /> HTML · offline</>}</div>
        <strong title={title}>{title}</strong>
        {link && preview.summary && <p title={preview.summary}>{preview.summary}</p>}
      </div>
      <h3>{link || preview.encrypted ? <><ShieldCheck size={15} /> Encrypted on this device</> : 'Opens offline'}</h3>
      <p>{link ? 'Anyone with the link can read this explanation. The key stays in the link. You can delete the link in Settings → Shared links.'
        : preview.encrypted ? 'The file opens in a browser with the passphrase. No Gnosis account is needed.'
          : 'Anyone with the file can read it in a browser without Gnosis or an internet connection.'}</p>
      <dl>
        <dt>Topics</dt><dd>{snapshot?.sections.length ?? '…'}</dd>
        <dt>Code</dt><dd>{code === 'none' ? 'Omitted' : files === undefined ? '…' : `${files} ${files === 1 ? 'file' : 'files'}`}</dd>
        {link ? <>
          <dt>Expires</dt><dd>{preview.expiry}</dd>
          {preview.post !== undefined && <><dt>PR comment</dt><dd>{preview.post ? 'Yes' : 'No'}</dd></>}
        </> : <><dt>Passphrase</dt><dd>{preview.encrypted ? 'Required' : 'Off'}</dd></>}
      </dl>
    </aside>
  );
}
