import { memo, useState } from 'react';
import { FileCode2 } from 'lucide-react';
import { DEFAULT_DIFF_APPEARANCE } from '../lib/review-diff';
import { ReviewDiff } from './ReviewDiff';

const examples = [
  {
    label: 'Fix',
    filePath: 'retries.ts',
    hunkHeader: '@@ -1,3 +1,3 @@',
    content: ' function retries(limit?: number) {\n-  return limit || 3;\n+  return limit ?? 3;\n }',
    code: '  return limit ?? 3;',
    text: 'The old `||` treated `0` as missing. With `??`, zero disables retries and an omitted limit still defaults to three.',
  },
  {
    label: 'Test',
    filePath: 'retries.test.ts',
    hunkHeader: '@@ -1,3 +1,4 @@',
    content: " test('retry limits', () => {\n+  expect(retries(0)).toBe(0);\n   expect(retries()).toBe(3);\n });",
    code: '  expect(retries(0)).toBe(0);',
    text: 'This assertion fails with the old fallback. The next one checks that callers who omit the limit still get three retries.',
  },
];

export default memo(function ExampleReview() {
  const [index, setIndex] = useState(0);
  const { filePath, hunkHeader, content, code, text } = examples[index];
  return (
    <section className="example-review" aria-label="Example review">
      <div className="getting-started-heading">
        <h3>Example review</h3>
        <div role="group" aria-label="Example change">
          {examples.map(({ label }, i) => (
            <button key={label} aria-pressed={i === index} onClick={() => setIndex(i)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <p>A caller sets the retry limit to zero. Why does the client still send three more requests?</p>
      <div aria-live="polite">
        <div className="example-file">
          <FileCode2 size={15} aria-hidden="true" />
          {filePath}
        </div>
        <ReviewDiff
          keyScope="onboarding-example"
          filePath={filePath}
          hunks={[{ filePath, hunkHeader, content, language: 'typescript', renderedHtml: '' }]}
          diffLayout="unified"
          appearance={{ ...DEFAULT_DIFF_APPEARANCE, wrap: true }}
          slideIndex={index}
          inlineExplanations={[{ filePath, line: 2, side: 'RIGHT', code, text }]}
        />
      </div>
    </section>
  );
});
