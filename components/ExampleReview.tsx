import { useState } from 'react';
import { ArrowRight, FileCode2, GitPullRequest } from 'lucide-react';
import { DEFAULT_DIFF_APPEARANCE } from '../lib/review-diff';
import { examplePatch, type Example } from '../lib/example-reviews';
import { ReviewDiff } from './ReviewDiff';
import { Button } from './ui/button';

const views = ['Overview', 'Explanation', 'Changes'] as const;

export default function ExampleReview({ sample, onNext }: { sample: Example; onNext: () => void }) {
  const [view, setView] = useState<(typeof views)[number]>('Explanation');
  const [index, setIndex] = useState(0);
  const [viewed, setViewed] = useState<string[]>([]);
  const file = sample.files[index];
  const { hunkHeader, code } = examplePatch(file);
  const diff = (
    <div className="example-patch">
      <div className="example-file-bar">
        <span className="example-file"><FileCode2 size={15} />{file.path}</span>
        <label>
          <input type="checkbox" checked={viewed.includes(file.path)}
            onChange={event => setViewed(event.target.checked ? [...viewed, file.path] : viewed.filter(path => path !== file.path))} />
          Viewed
        </label>
      </div>
      <ReviewDiff
        key={file.path}
        keyScope={`onboarding-example-${sample.number}`}
        filePath={file.path}
        hunks={[{ filePath: file.path, hunkHeader, content: file.content, language: 'typescript', renderedHtml: '' }]}
        diffLayout="unified"
        appearance={{ ...DEFAULT_DIFF_APPEARANCE, wrap: true }}
        slideIndex={index}
        expandable={false}
        inlineExplanations={view === 'Explanation' ? [{ filePath: file.path, line: file.line, side: 'RIGHT', code, text: file.text }] : []}
      />
    </div>
  );
  return (
    <section className="example-review" aria-label="Example review">
      <div className="example-views" role="group" aria-label="Sample view">
        {views.map(name => <button key={name} aria-pressed={view === name} onClick={() => setView(name)}>{name}</button>)}
        <Button size="sm" variant="ghost" onClick={onNext}>Next sample <ArrowRight size={14} /></Button>
      </div>
      <div className="example-content">
        <h2>{sample.title}</h2>
        <div className="example-meta"><GitPullRequest size={15} /> {sample.repo} #{sample.number} · @{sample.author} <code>main ← {sample.branch}</code></div>
        {view !== 'Changes' && <p>{sample.summary}</p>}
        {view === 'Overview' ? (
          <>
            <h3>What to check</h3>
            <p>{sample.check}</p>
            <Button size="sm" variant="outline" onClick={() => setView('Explanation')}>Read explanation</Button>
          </>
        ) : (
          <>
            {sample.files.length > 1 && (
              <div className="example-files" role="group" aria-label="Example change">
                {sample.files.map(({ label }, i) => <button key={label} aria-pressed={i === index} onClick={() => setIndex(i)}>{label}</button>)}
              </div>
            )}
            {view === 'Changes' ? diff : (
              <div className="example-topic">
                <div>
                  <h3>{sample.topic}</h3>
                  <p>{sample.explanation}</p>
                  <details><summary>What to check</summary><p>{sample.check}</p></details>
                </div>
                {diff}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
