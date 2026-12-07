import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import {
  fileName,
  operationsLine,
  type MigrationReport,
  type SchemaColumnRow,
  type SchemaContextTable,
  type SchemaEdge,
  type SchemaEnumChange,
  type SchemaObjectRow,
  type SchemaTableCard,
} from '../lib/schema-diff';

/**
 * A migration's schema diff (lib/schema-diff.ts): risk notes, the change summary, a card per touched table with its
 * prior state and this migration's changes marked, greyed tables for foreign key context with their edges, enum
 * changes, and what else the file runs. One component for Changes and the Explanation, so both read the same.
 * Everything shown comes from code; what code could not know is said on the card.
 */

export type SchemaJumpSide = 'before' | 'after';

export interface SchemaDiffCardsProps {
  report: MigrationReport;
  /** Opens the statement at a line of the migration: its new version, or the old one for removed rows. */
  onJump?: (line: number, side: SchemaJumpSide) => void;
  /** Hides the file name heading, when the surface already shows it (Changes' file header). */
  hideTitle?: boolean;
  /** A non-Postgres migration waiting for the reader's go-ahead (`needsModel`): reads it with the model. */
  onReadWithModel?: () => void;
  /** A pause or failed read (`retryable`): reads it again. */
  onRetry?: () => void;
}

/** `text` with backticked names as code. */
function Inline({ text }: { text: string }) {
  const parts = text.split('`');
  return <>{parts.map((part, i) => (i % 2 ? <code key={i}>{part}</code> : <Fragment key={i}>{part}</Fragment>))}</>;
}

const CHANGE_LABEL: Record<string, string> = {
  added: 'new',
  removed: 'dropped',
  renamed: 'renamed',
  changed: 'changed',
};

/** Opens a statement line; the side is the report's (`SchemaDiffCards`). */
type Jump = ((line: number) => void) | undefined;

/** Table keys are schema-qualified; `public` reads as the bare name. */
export const shownKey = (key: string) => (key.startsWith('public.') ? key.slice('public.'.length) : key);

/** A row: a button when it has a statement line, so a click or Enter opens it. */
function Row({
  line,
  onJump,
  className,
  change,
  children,
  label,
  attributes,
}: {
  line?: number;
  onJump: Jump;
  className: string;
  change: string;
  children: ReactNode;
  label: string;
  attributes?: Record<string, string | undefined>;
}) {
  if (line && onJump)
    return (
      <li className={className} data-change={change} {...attributes}>
        <button
          type="button"
          className="schema-row-button"
          onClick={() => onJump(line)}
          title={`Open line ${line}`}
          aria-label={`${label}, line ${line}`}
        >
          {children}
        </button>
      </li>
    );
  return (
    <li className={className} data-change={change} {...attributes}>
      <div className="schema-row-button">{children}</div>
    </li>
  );
}

const MARK: Record<string, string> = { added: '+', removed: '−', changed: '~', renamed: '~', same: '' };

function columnLabel(column: SchemaColumnRow) {
  return `${CHANGE_LABEL[column.change] ?? ''} column ${column.previousName ? `${column.previousName} to ` : ''}${column.name}`.trim();
}

function ColumnRow({ column, onJump, inNewTable }: { column: SchemaColumnRow; onJump: Jump; inNewTable?: boolean }) {
  const fields = new Map((column.fields ?? []).map((field) => [field.field, field]));
  const typeChange = fields.get('type');
  const nullChange = fields.get('nullability');
  const defaultChange = fields.get('default');
  const extra = (column.fields ?? []).filter((field) => field.field === 'generated' || field.field === 'identity');
  return (
    <Row
      line={column.line}
      onJump={onJump}
      className="schema-row schema-column"
      change={column.change}
      label={columnLabel(column)}
      attributes={{ 'data-col': column.name }}
    >
      <span className="schema-mark" aria-hidden="true">
        {MARK[column.change]}
      </span>
      <span className="schema-col-name">
        {column.previousName && (
          <>
            <span className="schema-old">{column.previousName}</span>
            <span className="schema-arrow" aria-label="renamed to">
              {' → '}
            </span>
          </>
        )}
        <span className="schema-name">{column.name}</span>
        {column.primaryKey && <span className="schema-tag schema-tag-key">PK</span>}
      </span>
      <span className="schema-col-details">
        <span className="schema-col-type">
          {typeChange ? (
            <>
              <span className="schema-old">{typeChange.before ?? '?'}</span>
              <span className="schema-arrow">{' → '}</span>
              <span className="schema-new">{typeChange.after ?? '?'}</span>
            </>
          ) : (
            column.type
          )}
        </span>
        <span className="schema-col-null">
          {nullChange ? (
            <>
              <span className="schema-old">{nullChange.before ?? 'null'}</span>
              <span className="schema-arrow">{' → '}</span>
              <span className="schema-new">{nullChange.after ?? 'null'}</span>
            </>
          ) : column.notNull ? (
            'not null'
          ) : (
            <span className="schema-dim">null</span>
          )}
        </span>
        <span className="schema-col-default">
          {defaultChange ? (
            <>
              {'default '}
              <span className="schema-old">{defaultChange.before ?? 'none'}</span>
              <span className="schema-arrow">{' → '}</span>
              <span className="schema-new">{defaultChange.after ?? 'none'}</span>
            </>
          ) : column.default ? (
            `default ${column.default}`
          ) : null}
          {column.generated && !fields.has('generated') && ` generated ${column.generated}`}
          {column.identity && !fields.has('identity') && ` identity ${column.identity}`}
          {extra.map((field) => (
            <span key={field.field}>
              {` ${field.field} `}
              <span className="schema-old">{field.before ?? 'none'}</span>
              <span className="schema-arrow">{' → '}</span>
              <span className="schema-new">{field.after ?? 'none'}</span>
            </span>
          ))}
          {column.references && (
            <span className="schema-ref">
              {` → ${shownKey(column.references.table)} (${column.references.columns.join(', ')})`}
            </span>
          )}
        </span>
      </span>
      {column.change === 'added' && !inNewTable && <span className="schema-tag schema-tag-new">new</span>}
    </Row>
  );
}

const OBJECT_KIND: Record<SchemaObjectRow['kind'], string> = {
  primary: 'PK',
  unique: 'unique',
  check: 'check',
  foreign: 'FK',
  exclude: 'exclude',
  index: 'index',
};

function ObjectRow({ object, onJump, inNewTable }: { object: SchemaObjectRow; onJump: Jump; inNewTable?: boolean }) {
  return (
    <Row
      line={object.line}
      onJump={onJump}
      className="schema-row schema-object"
      change={object.change}
      label={`${CHANGE_LABEL[object.change] ?? ''} ${OBJECT_KIND[object.kind]} ${object.name}`.trim()}
      attributes={{ 'data-object-kind': object.kind, 'data-references': object.references }}
    >
      <span className="schema-mark" aria-hidden="true">
        {MARK[object.change]}
      </span>
      <span className="schema-object-kind">{OBJECT_KIND[object.kind]}</span>
      <span className="schema-object-text">
        {object.previousName && object.previousName !== object.name && (
          <>
            <span className="schema-old">{object.previousName}</span>
            <span className="schema-arrow">{' → '}</span>
          </>
        )}
        <span className="schema-name">{object.name}</span>{' '}
        {object.previousLabel ? (
          <>
            <span className="schema-old">{object.previousLabel}</span>
            <span className="schema-arrow">{' → '}</span>
            <span className="schema-new">{object.label}</span>
          </>
        ) : (
          <span className="schema-object-label">{object.label}</span>
        )}
        {object.flags?.map((flag) => (
          <span key={flag} className="schema-tag">
            {flag}
          </span>
        ))}
      </span>
      {object.change === 'added' && !inNewTable && <span className="schema-tag schema-tag-new">new</span>}
    </Row>
  );
}

function TableCard({ table, onJump }: { table: SchemaTableCard; onJump: Jump }) {
  const title = (
    <>
      {table.previousKey && (
        <>
          <span className="schema-old">{shownKey(table.previousKey)}</span>
          <span className="schema-arrow">{' → '}</span>
        </>
      )}
      <span className="schema-table-name">{shownKey(table.key)}</span>
    </>
  );
  return (
    <section
      className="schema-table"
      data-change={table.change}
      data-table-key={table.key}
      aria-label={`Table ${shownKey(table.key)}`}
    >
      <header className="schema-table-head">
        {table.line && onJump ? (
          <button
            type="button"
            className="schema-table-title"
            onClick={() => onJump(table.line as number)}
            title={`Open line ${table.line}`}
          >
            {title}
          </button>
        ) : (
          <span className="schema-table-title">{title}</span>
        )}
        {table.change !== 'same' && table.change !== 'changed' && (
          <span className="schema-tag" data-tone={table.change}>
            {CHANGE_LABEL[table.change]}
          </span>
        )}
        {table.partitionBy && <span className="schema-table-meta">partitioned by {table.partitionBy}</span>}
        {table.partitionOf && (
          <span className="schema-table-meta">
            partition of {shownKey(table.partitionOf.parent)} {table.partitionOf.bound}
          </span>
        )}
      </header>
      {(table.known === 'partial' || table.partitionChange || table.uncertain?.length) && (
        <div className="schema-table-notes">
          {table.partitionChange && <p>{table.partitionChange}</p>}
          {table.known === 'partial' && <p className="schema-unknown">Columns before this PR unknown</p>}
          {table.uncertain?.map((note) => (
            <p key={note} className="schema-uncertain">
              <Info size={12} aria-hidden="true" /> Uncertain: {note}
            </p>
          ))}
        </div>
      )}
      {(table.columns.length > 0 || table.objects.length > 0) && (
        <ul className="schema-rows">
          {table.columns.map((column) => (
            <ColumnRow
              key={`c:${column.name}:${column.change}`}
              column={column}
              onJump={onJump}
              inNewTable={table.change === 'added'}
            />
          ))}
          {table.objects.map((object) => (
            <ObjectRow
              key={`o:${object.kind}:${object.name}:${object.change}`}
              object={object}
              onJump={onJump}
              inNewTable={table.change === 'added'}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function ContextCard({ table }: { table: SchemaContextTable }) {
  return (
    <section
      className="schema-table schema-context"
      data-table-key={table.key}
      data-role={table.role}
      aria-label={`${table.role === 'referenced' ? 'Referenced' : 'Referencing'} table ${shownKey(table.key)}`}
    >
      <header className="schema-table-head">
        <span className="schema-table-title">
          <span className="schema-table-name">{shownKey(table.key)}</span>
        </span>
        <span className="schema-table-meta">{table.role === 'referenced' ? 'referenced' : 'references this'}</span>
      </header>
      {table.unknown && <p className="schema-table-notes schema-unknown">Not in the replayed migrations</p>}
      {table.columns.length > 0 && (
        <ul className="schema-rows">
          {table.columns.map((column) => (
            <li key={column.name} className="schema-row schema-column" data-change="same" data-col={column.name}>
              <div className="schema-row-button">
                <span className="schema-mark" aria-hidden="true" />
                <span className="schema-col-name">
                  <span className="schema-name">{column.name}</span>
                </span>
                <span className="schema-col-type">{column.type ?? ''}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function EnumCard({ type, onJump }: { type: SchemaEnumChange; onJump: Jump }) {
  return (
    <section className="schema-table schema-enum" data-change={type.change} aria-label={`Enum ${shownKey(type.key)}`}>
      <header className="schema-table-head">
        {type.line && onJump ? (
          <button type="button" className="schema-table-title" onClick={() => onJump(type.line as number)}>
            {type.previousKey && <span className="schema-old">{shownKey(type.previousKey)} → </span>}
            <span className="schema-table-name">{shownKey(type.key)}</span>
          </button>
        ) : (
          <span className="schema-table-title">
            {type.previousKey && <span className="schema-old">{shownKey(type.previousKey)} → </span>}
            <span className="schema-table-name">{shownKey(type.key)}</span>
          </span>
        )}
        <span className="schema-table-meta">enum</span>
        {type.change !== 'same' && type.change !== 'changed' && (
          <span className="schema-tag" data-tone={type.change}>
            {CHANGE_LABEL[type.change]}
          </span>
        )}
      </header>
      <ul className="schema-enum-values">
        {type.values.map((value) => (
          <li key={`${value.value}:${value.change}`} data-change={value.change}>
            {value.previous && <span className="schema-old">{value.previous} → </span>}
            {value.value}
            {value.change === 'added' && <span className="schema-tag schema-tag-new">new</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── Edges ──────────────────────────────────────────────────────────────────────────────────────────────────────────

interface DrawnEdge {
  key: string;
  d: string;
  change: SchemaEdge['change'];
  start: { x: number; y: number };
  end: { x: number; y: number };
}

/** Lane width and the gap between the cards and the first lane, in px. */
const LANE = 7;
const GUTTER_START = 6;

/**
 * Lanes for edges in the right gutter: each edge takes the first lane none of whose edges overlaps its span. Shorter
 * spans go first so they hug the cards; the order is fixed by the data, so the layout is the same each time.
 */
export function assignLanes(spans: readonly { top: number; bottom: number }[]): number[] {
  const order = spans
    .map((span, i) => ({ ...span, i }))
    .sort((a, b) => a.bottom - a.top - (b.bottom - b.top) || a.top - b.top || a.i - b.i);
  const lanes: { top: number; bottom: number }[][] = [];
  const result = new Array<number>(spans.length).fill(0);
  for (const span of order) {
    let lane = lanes.findIndex((taken) =>
      taken.every((other) => span.bottom < other.top - 2 || span.top > other.bottom + 2)
    );
    if (lane < 0) {
      lane = lanes.length;
      lanes.push([]);
    }
    lanes[lane].push(span);
    result[span.i] = lane;
  }
  return result;
}

const escapeKey = (value: string) => value.replace(/["\\]/g, '\\$&');

function useEdges(edges: readonly SchemaEdge[], map: React.RefObject<HTMLDivElement | null>) {
  const [drawn, setDrawn] = useState<{ edges: DrawnEdge[]; width: number; height: number; lanes: number }>({
    edges: [],
    width: 0,
    height: 0,
    lanes: 0,
  });
  useLayoutEffect(() => {
    const host = map.current;
    if (!host || !edges.length) return;
    const measure = () => {
      const box = host.getBoundingClientRect();
      const cardsRight = Math.max(
        0,
        ...[...host.querySelectorAll<HTMLElement>('.schema-table')].map(
          (card) => card.getBoundingClientRect().right - box.left
        )
      );
      const found: { edge: SchemaEdge; y1: number; y2: number }[] = [];
      for (const edge of edges) {
        const from = host.querySelector<HTMLElement>(`.schema-table[data-table-key="${escapeKey(edge.from)}"]`);
        const to = host.querySelector<HTMLElement>(`.schema-table[data-table-key="${escapeKey(edge.to)}"]`);
        if (!from || !to) continue;
        const row =
          from.querySelector<HTMLElement>(`[data-col="${escapeKey(edge.fromColumns[0] ?? '')}"]`) ??
          from.querySelector<HTMLElement>('.schema-table-head');
        const head = to.querySelector<HTMLElement>('.schema-table-head') ?? to;
        if (!row) continue;
        const rowBox = row.getBoundingClientRect();
        const headBox = head.getBoundingClientRect();
        found.push({
          edge,
          y1: rowBox.top + rowBox.height / 2 - box.top,
          y2: headBox.top + headBox.height / 2 - box.top,
        });
      }
      const lanes = assignLanes(found.map(({ y1, y2 }) => ({ top: Math.min(y1, y2), bottom: Math.max(y1, y2) })));
      const x0 = cardsRight;
      setDrawn({
        width: box.width,
        height: box.height,
        lanes: lanes.length ? Math.max(...lanes) + 1 : 0,
        edges: found.map(({ edge, y1, y2 }, i) => {
          const x = x0 + GUTTER_START + lanes[i] * LANE;
          const y1r = Math.round(y1) + 0.5;
          const y2r = Math.round(y2) + 0.5;
          return {
            key: `${edge.from}:${edge.fromColumns.join(',')}:${edge.to}:${edge.change}:${i}`,
            change: edge.change,
            d: `M ${x0} ${y1r} H ${x} V ${y2r} H ${x0 + 4}`,
            start: { x: x0, y: y1r },
            end: { x: x0, y: y2r },
          };
        }),
      });
    };
    measure();
    const observer = new ResizeObserver(() => measure());
    observer.observe(host);
    for (const card of host.querySelectorAll('.schema-table')) observer.observe(card);
    return () => observer.disconnect();
  }, [edges, map]);
  return drawn;
}

// ── The view ──────────────────────────────────────────────────────────────────────────────────────────────────────

export function SchemaDiffCards({ report, onJump, hideTitle, onReadWithModel, onRetry }: SchemaDiffCardsProps) {
  const map = useRef<HTMLDivElement>(null);
  // Every line is the statement's line in the migration's new version; a deleted migration's are in its old one.
  const side: SchemaJumpSide = report.status === 'removed' ? 'before' : 'after';
  const jump: Jump = onJump && ((line: number) => onJump(line, side));
  const shownKeys = useMemo(
    () => new Set([...report.tables.map((t) => t.key), ...report.context.map((t) => t.key)]),
    [report.tables, report.context]
  );
  const edges = useMemo(
    () => report.edges.filter((edge) => shownKeys.has(edge.from) && shownKeys.has(edge.to)),
    [report.edges, shownKeys]
  );
  const drawn = useEdges(edges, map);
  const gutter = edges.length ? GUTTER_START + Math.max(1, drawn.lanes) * LANE + 6 : 0;
  const also = operationsLine(report.operations);
  const warnings = report.risks.filter((risk) => risk.severity === 'warning').length;
  // Another or an unclear dialect: one quiet line, no cards or risk notes (they would be guesses).
  if (report.unsupported)
    return (
      <div className="schema-diff" data-schema-file={report.path} data-unsupported="">
        {!hideTitle && <h4 className="schema-diff-file">{fileName(report.path)}</h4>}
        <p className="schema-unsupported">
          {report.unsupported}
          {report.retryable && onRetry && (
            <>
              {' '}
              <button type="button" className="schema-line-link" onClick={onRetry}>
                Retry
              </button>
            </>
          )}
          {report.needsModel && onReadWithModel && (
            <>
              {' '}
              <button type="button" className="schema-line-link" onClick={onReadWithModel}>
                Read schema changes
              </button>
            </>
          )}
        </p>
      </div>
    );
  return (
    <div className="schema-diff" data-schema-file={report.path}>
      {!hideTitle && <h4 className="schema-diff-file">{fileName(report.path)}</h4>}
      {report.risks.length > 0 && (
        <ul
          className="schema-risks"
          aria-label={`${report.risks.length} risk ${report.risks.length === 1 ? 'note' : 'notes'}`}
          data-warnings={warnings}
        >
          {report.risks.map((risk, i) => (
            <li
              key={`${risk.rule}:${risk.line}:${i}`}
              className="schema-risk"
              data-severity={risk.severity}
              data-rule={risk.rule}
            >
              {risk.severity === 'warning' ? (
                <AlertTriangle size={14} aria-hidden="true" />
              ) : (
                <Info size={14} aria-hidden="true" />
              )}
              <span className="schema-risk-text">
                {/* A model's judgement about the engine, never a rule in code: labelled so. */}
                {risk.source === 'engine' && <span className="schema-risk-source">Engine note</span>}
                <Inline text={risk.message} />
              </span>
              {jump ? (
                <button type="button" className="schema-line-link" onClick={() => jump(risk.line)}>
                  line {risk.line}
                </button>
              ) : (
                <span className="schema-line-link">line {risk.line}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {report.summary.length > 0 && (
        <ul className="schema-summary" aria-label="What this migration changes">
          {report.summary.map((line, i) => (
            <li key={i}>
              <Inline text={line} />
            </li>
          ))}
        </ul>
      )}
      {(report.notes.length > 0 || report.reader === 'model') && (
        <div className="schema-notes">
          {report.reader === 'model' && (
            <p className="schema-model-note">
              <Info size={12} aria-hidden="true" />
              Read by a model. Each change shown was checked against the lines it cites; the rest was dropped.
            </p>
          )}
          {report.notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      )}
      {(report.tables.length > 0 || report.context.length > 0 || report.enums.length > 0) && (
        <div className="schema-map" ref={map} style={{ paddingRight: gutter }} data-edges={edges.length}>
          {report.tables.map((table) => (
            <TableCard key={`${table.key}:${table.change}`} table={table} onJump={jump} />
          ))}
          {report.enums.map((type) => (
            <EnumCard key={`${type.key}:${type.change}`} type={type} onJump={jump} />
          ))}
          {report.context.length > 0 && (
            <div className="schema-context-list" aria-label="Related tables">
              {report.context.map((table) => (
                <ContextCard key={table.key} table={table} />
              ))}
            </div>
          )}
          {edges.length > 0 && drawn.edges.length > 0 && (
            <svg
              className="schema-edges"
              aria-hidden="true"
              width={drawn.width}
              height={drawn.height}
              viewBox={`0 0 ${drawn.width} ${drawn.height}`}
            >
              {drawn.edges.map((edge) => (
                <g key={edge.key} data-change={edge.change}>
                  <circle cx={edge.start.x} cy={edge.start.y} r={2.5} />
                  <path d={edge.d} />
                  <path
                    className="schema-edge-head"
                    d={`M ${edge.end.x + 5} ${edge.end.y - 3} L ${edge.end.x} ${edge.end.y} L ${edge.end.x + 5} ${edge.end.y + 3}`}
                  />
                </g>
              ))}
            </svg>
          )}
        </div>
      )}
      {also && (
        <p className="schema-also">
          <Inline text={also} />
        </p>
      )}
      {report.parseErrors.length > 0 && (
        <ul className="schema-parse-errors" aria-label="Statements not parsed">
          {report.parseErrors.map((error) => (
            <li key={`${error.line}:${error.message}`}>
              {jump ? (
                <button type="button" className="schema-line-link" onClick={() => jump(error.line)}>
                  line {error.line}
                </button>
              ) : (
                <span className="schema-line-link">line {error.line}</span>
              )}{' '}
              not parsed: {error.message}
            </li>
          ))}
        </ul>
      )}
      {!!report.unverified?.length && (
        <details className="schema-unverified">
          <summary>
            {report.unverified.length} {report.unverified.length === 1 ? "statement couldn't" : "statements couldn't"}{' '}
            be verified
          </summary>
          <ul>
            {report.unverified.map((item, i) => (
              <li key={`${item.line}:${i}`}>
                {jump ? (
                  <button type="button" className="schema-line-link" onClick={() => jump(item.line)}>
                    line {item.line}
                    {item.endLine ? `–${item.endLine}` : ''}
                  </button>
                ) : (
                  <span className="schema-line-link">line {item.line}</span>
                )}{' '}
                <span>
                  <Inline text={item.reason} />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
