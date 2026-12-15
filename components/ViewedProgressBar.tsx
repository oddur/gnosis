/** Supplemental to the adjacent text count, which stays visible when space is tight. */
export function ViewedProgressBar({ viewed, total }: { viewed: number; total: number }) {
  if (!total) return null;
  return (
    <span className="viewed-progress-bar" aria-hidden="true">
      <span style={{ width: `${Math.min(100, (viewed / total) * 100)}%` }} />
    </span>
  );
}
