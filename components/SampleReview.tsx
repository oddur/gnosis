import { lazy, Suspense, useRef, useState } from 'react';
import { exampleReviews, practiceReview, type Example } from '../lib/example-reviews';
import type { GuideStage, GuideStep } from '../lib/sample-guide';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { LoadingIndicator } from './LoadingState';

// The diff renderer stays out of the startup bundle, including when Help is opened.
const ExampleReview = lazy(() => import('./ExampleReview'));

const StackSampleReview = lazy(() => import('./StackSampleReview'));

export function SampleReview({ sample, onNext, onDone, guideStart, onProgress, onSetup }: {
  sample: Example;
  guideStart?: GuideStep;
  onProgress?: (stage: GuideStage) => void;
  onSetup?: () => void;
  onNext: (next: Example) => void;
  onDone: () => void;
}) {
  const advance = () => onNext(exampleReviews[(exampleReviews.indexOf(sample) + 1) % exampleReviews.length]);
  return (
    <Suspense fallback={<LoadingIndicator className="sample-loading">Loading sample review…</LoadingIndicator>}>
      {'files' in sample
        ? <ExampleReview key={sample.number} sample={sample} onNext={advance} onDone={onDone} />
        : <StackSampleReview onNext={advance} onDone={onDone} guideStart={guideStart} onProgress={onProgress} onSetup={onSetup} />}
    </Suspense>
  );
}

/** Replay from an occupied workspace without replacing its selection, filters or open review. */
export function SampleReviewDialog({ onClose, returnFocus, onSetup }: { onClose: () => void; onSetup?: () => void; returnFocus?: () => void }) {
  const title = useRef<HTMLHeadingElement>(null);
  const [sample, setSample] = useState<Example>(practiceReview);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        className="sample-replay"
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          title.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (!returnFocus) return;
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogTitle ref={title} tabIndex={-1}>Sample review · Read-only</DialogTitle>
        <div className="sample-replay-body" key={sample.number}>
          <SampleReview sample={sample} onSetup={onSetup && (() => { onClose(); onSetup(); })} onNext={(next) => {
            title.current?.focus();
            setSample(next);
          }} onDone={onClose} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
