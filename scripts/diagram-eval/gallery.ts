import fs from 'node:fs/promises';
import path from 'node:path';
import type { EvalReport } from './run';
import type { PlaceLabel } from './scenarios';
import {
  CLARITY_FLOOR,
  DONE_RUNS,
  type DiagramRecord,
  type Metric,
  type RunSummary,
  type ScenarioRecord,
} from './scoring';

/**
 * The diagram eval's gallery: `index.html` beside summary.json and the PNGs. One page, no scripts: a sticky scenario
 * list on the left, the bar and the numbers at the top, then every scenario with its labels, its plan and its diagrams
 * in light and dark side by side, with the checks, the judge's scores and notes, and the repair and drop history.
 */

const escape = (value: string | number | undefined) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const fixed = (value: number | null, digits = 2) => (value === null ? 'n/a' : value.toFixed(digits));
const percent = (value: Metric) => (value.rate === null ? 'n/a' : `${Math.round(value.rate * 100)}%`);
const chip = (text: string, tone: 'pass' | 'fail' | 'warn' | 'quiet' | 'info') =>
  `<span class="chip ${tone}">${escape(text)}</span>`;
const verdict = (pass: boolean | null) =>
  pass === null ? chip('pending', 'quiet') : pass ? chip('pass', 'pass') : chip('fail', 'fail');

const SCOPE_NOTE = { pooled: 'pooled over every run', 'every-run': 'must pass in every run' } as const;

/**
 * The bar: the verdict column reads the pooled bar (kind scores, judge means and the clarity median over every run;
 * the hard rules in every run). With several runs, each run's own value and verdict follow, as information.
 */
function barTable(report: EvalReport): string {
  const { runs, pooled } = report;
  const several = runs.length > 1;
  const head = several
    ? runs.map((run) => `<th>Run ${run.summary.run} <span class="muted">(info)</span></th>`).join('')
    : '';
  const rows = pooled.bar
    .map((criterion) => {
      const scope = criterion.scope && several ? `<div class="small muted">${SCOPE_NOTE[criterion.scope]}</div>` : '';
      const perRun = several
        ? runs
            .map((run) => {
              const value = run.bar.find((item) => item.id === criterion.id);
              return `<td class="muted"><span class="value">${escape(value?.value ?? 'n/a')}</span> ${value ? verdict(value.pass) : ''}</td>`;
            })
            .join('')
        : '';
      return `<tr><th scope="row">${escape(criterion.label)}${scope}</th><td class="muted">${escape(criterion.target)}</td><td><span class="value">${escape(criterion.value)}</span> ${verdict(criterion.pass)}</td>${perRun}</tr>`;
    })
    .join('');
  const overall = several
    ? runs.map((run) => `<td>${run.passed ? chip('passes', 'pass') : chip('fails', 'fail')}</td>`).join('')
    : '';
  return `<table class="bar"><thead><tr><th>Criterion (design §8.7, recalibrated)</th><th>Target</th><th>${several ? `All ${runs.length} runs` : 'Verdict'}</th>${head}</tr></thead><tbody>${rows}<tr class="total"><th scope="row">Automatic criteria</th><td></td><td>${pooled.passed ? chip('passes', 'pass') : chip('fails', 'fail')}</td>${overall}</tr></tbody></table>`;
}

function metricsTable(report: EvalReport): string {
  const columns: Array<{ label: string; summary: RunSummary }> = [
    ...(report.runs.length > 1 ? [{ label: 'All runs', summary: report.pooled.summary }] : []),
    ...report.runs.map((run) => ({ label: `Run ${run.summary.run}`, summary: run.summary })),
  ];
  const rows: Array<[string, (summary: RunSummary) => string]> = [
    ['Kind precision / recall', (s) => `${fixed(s.kind.precision)} / ${fixed(s.kind.recall)}`],
    ['TP / FP / FN / neutral', (s) => `${s.kind.tp} / ${s.kind.fp} / ${s.kind.fn} / ${s.kind.neutral}`],
    ['"None" places respected', (s) => `${percent(s.nonePlaces)} (${s.nonePlaces.passed}/${s.nonePlaces.total})`],
    ['Planned / shown', (s) => `${s.planned} / ${s.shown}`],
    ['Drop rate', (s) => percent(s.dropRate)],
    ['Repair rate', (s) => percent(s.repairRate)],
    ['Mermaid parse rate', (s) => percent(s.mermaidParse)],
    ['SVG lint pass rate', (s) => percent(s.svgLint)],
    ['Limits respected', (s) => percent(s.limits)],
    ['Caps respected (scenarios)', (s) => percent(s.caps)],
    ['Evidence in scope', (s) => `${percent(s.evidence)} of what was kept; drops unknown`],
    ['Must-include coverage', (s) => percent(s.coverage)],
    [
      'Decisions: kind chosen / check order / outcomes',
      (s) => `${percent(s.decision.kindChosen)} / ${percent(s.decision.order)} / ${percent(s.decision.outcomes)}`,
    ],
    [
      'States: kind chosen / states / transitions',
      (s) => `${percent(s.state.kindChosen)} / ${percent(s.state.states)} / ${percent(s.state.transitions)}`,
    ],
    [
      'Types: kind chosen / types / relations',
      (s) => `${percent(s.types.kindChosen)} / ${percent(s.types.types)} / ${percent(s.types.relations)}`,
    ],
    [
      'Judge accuracy / clarity / model / kind (means)',
      (s) =>
        `${fixed(s.judge.accuracy)} / ${fixed(s.judge.clarity)} / ${fixed(s.judge.mentalModel)} / ${fixed(s.judge.kindFit)}`,
    ],
    ['Judge clarity median / lowest', (s) => `${fixed(s.judge.clarityMedian, 1)} / ${s.judge.clarityMin ?? 'n/a'}`],
    [
      'Calls (pipeline + judge)',
      (s) =>
        `${s.calls.total} (${s.calls.pipeline} + ${s.calls.judge}), ~${Math.round(s.calls.approxTokens / 1000)}k tokens${s.calls.pipelineReported === null ? '' : `; pipeline reports ${s.calls.pipelineReported}`}`,
    ],
  ];
  return `<table class="metrics"><thead><tr><th>Measure</th>${columns.map((column) => `<th>${escape(column.label)}</th>`).join('')}</tr></thead><tbody>${rows
    .map(
      ([label, read]) =>
        `<tr><th scope="row">${escape(label)}</th>${columns.map((column) => `<td>${escape(read(column.summary))}</td>`).join('')}</tr>`
    )
    .join('')}</tbody></table>`;
}

function labelList(places: readonly PlaceLabel[]): string {
  return `<ul class="labels">${places
    .map((place) => {
      const where = place.place === 'overview' ? 'Overview' : `Topic: ${place.hint}`;
      const files = place.files?.length
        ? `<div class="files">${place.files.map((file) => `<code>${escape(file)}</code>`).join(' ')}</div>`
        : '';
      const also = place.alsoAcceptable?.length
        ? ` <span class="muted">also fine: ${escape(place.alsoAcceptable.join(', '))}</span>`
        : '';
      const diagrams =
        place.diagrams === 'none'
          ? `<p>${chip('none', 'quiet')}${also}</p>`
          : place.diagrams
              .map(
                (diagram) =>
                  `<p>${chip(diagram.kind, 'info')}${diagram.acceptableKinds?.length ? ` <span class="muted">or ${escape(diagram.acceptableKinds.join(', '))}</span>` : ''}${also}</p>
                  <p class="small"><span class="muted">Names:</span> ${diagram.mustInclude.map((name) => `<code>${escape(name)}</code>`).join(' ')}</p>
                  <ul class="small">${diagram.mustShow.map((item) => `<li>${escape(item)}</li>`).join('')}</ul>
                  <p class="small muted">${escape(diagram.why)}</p>`
              )
              .join('');
      return `<li><div class="place-name">${escape(where)}</div>${files}${diagrams}<p class="small muted">${escape(place.why)}</p></li>`;
    })
    .join('')}</ul>`;
}

function plannedList(record: ScenarioRecord): string {
  if (!record.planned.length) return '<p class="muted">Nothing planned.</p>';
  return `<ul class="planned">${record.planned
    .map(
      (place) =>
        `<li><span class="place-name">${escape(place.key === 'overview' ? 'Overview' : place.title || place.key)}</span> <span class="muted small">→ ${escape(place.group)}</span>${
          place.intents.length
            ? place.intents
                .map(
                  (intent) =>
                    ` ${chip(intent.kind, 'info')} ${intent.title ? `<strong class="small">${escape(intent.title)}</strong> ` : ''}<span class="small">${escape(intent.question)}</span>`
                )
                .join('')
            : ` ${chip('no diagram', 'quiet')}`
        }</li>`
    )
    .join('')}</ul>`;
}

const KIND_TONE = { hit: 'pass', acceptable: 'pass', neutral: 'quiet', unexpected: 'fail' } as const;

function scores(record: DiagramRecord): string {
  const judge = record.judge;
  if (!judge)
    return record.judgeError ? `<p class="small">${chip('judge failed', 'warn')} ${escape(record.judgeError)}</p>` : '';
  // Below `floor` is red; between the floor and the target is amber; at or above the target is green.
  const cell = (label: string, value: number, bar: number, floor = bar) =>
    `<div class="score ${value >= bar ? 'ok' : value >= floor ? 'mid' : 'low'}"><span>${value}</span>${escape(label)}</div>`;
  return `<div class="scores">${cell('accuracy', judge.accuracy, 4.5)}${cell('clarity', judge.clarity, 4, CLARITY_FLOOR)}${cell('mental model', judge.mentalModel, 4)}${cell('kind fit', judge.kindFit, 4)}</div>
  ${judge.wrong ? `<p class="wrong">${chip('wrong', 'fail')} ${escape(judge.wrongReason)}</p>` : ''}
  ${judge.mustShowMissing.length ? `<p class="small"><span class="muted">Not shown:</span> ${judge.mustShowMissing.map(escape).join('; ')}</p>` : ''}
  ${judge.notes.length ? `<ul class="notes">${judge.notes.map((note) => `<li>${escape(note)}</li>`).join('')}</ul>` : ''}`;
}

function history(record: DiagramRecord): string {
  const attempts = record.diagram.attempts;
  if (!attempts.length && record.diagram.status === 'shown') return '';
  const items = attempts.map((attempt) => {
    const checks = [
      attempt.mermaidParsed !== undefined ? (attempt.mermaidParsed ? 'parsed' : 'parse failed') : '',
      attempt.svgLintPassed !== undefined ? (attempt.svgLintPassed ? 'lint passed' : 'lint failed') : '',
      attempt.withinLimits !== undefined ? (attempt.withinLimits ? 'within limits' : 'over limits') : '',
    ].filter(Boolean);
    const review = attempt.review
      ? ` · review: <strong>${escape(attempt.review.verdict)}</strong>${attempt.review.findings.length ? `<ul>${attempt.review.findings.map((finding) => `<li>${escape(finding)}</li>`).join('')}</ul>` : ''}`
      : '';
    return `<li><strong>${escape(attempt.stage)}</strong>${attempt.shown ? ` ${chip('shown', 'pass')}` : ''}${checks.length ? ` · ${escape(checks.join(', '))}` : ''}${attempt.issues.length ? ` · ${escape(attempt.issues.join('; '))}` : ''}${review}</li>`;
  });
  const drop =
    record.diagram.status === 'dropped'
      ? `<li>${chip('dropped', 'warn')} ${escape(record.diagram.dropReason ?? '')}</li>`
      : '';
  return `<details class="history"${record.diagram.status === 'dropped' ? ' open' : ''}><summary>History (${attempts.length} ${attempts.length === 1 ? 'attempt' : 'attempts'})</summary><ol>${items.join('')}${drop}</ol></details>`;
}

function diagramCard(record: DiagramRecord): string {
  const { diagram } = record;
  const image = (file: string | undefined, theme: 'light' | 'dark') =>
    file
      ? `<figure class="${theme}"><img src="${escape(file)}" alt="${escape(`${diagram.title || diagram.kind}, ${theme} theme`)}" loading="lazy"><figcaption>${theme}</figcaption></figure>`
      : `<figure class="${theme} empty"><p>${escape(record.render.error ?? 'not rendered')}</p><figcaption>${theme}</figcaption></figure>`;
  const checks = [
    record.valid ? chip('valid', 'pass') : diagram.status === 'shown' ? chip('invalid', 'fail') : '',
    record.repaired ? chip('repaired', 'warn') : '',
    record.limits.ok ? '' : chip('over limits', 'fail'),
  ].join(' ');
  const problems = [
    ...record.limits.problems,
    ...(record.render.lintIssues ?? []).map((issue) => `lint: ${issue}`),
    ...(record.coverage?.missing.length ? [`missing names: ${record.coverage.missing.join(', ')}`] : []),
    ...(record.decision?.problems ?? []).map((problem) => `decision: ${problem}`),
    ...(record.state?.problems ?? []).map((problem) => `state: ${problem}`),
    ...(record.types?.problems ?? []).map((problem) => `types: ${problem}`),
    ...(record.evidence.total > record.evidence.inScope
      ? [`${record.evidence.total - record.evidence.inScope} of ${record.evidence.total} evidence lines out of scope`]
      : []),
  ];
  const source = diagram.mermaid ?? (diagram.svgIllustration ? JSON.stringify(diagram.svgIllustration, null, 2) : '');
  return `<article class="diagram ${diagram.status}">
  <header>
    <div>${chip(diagram.kind, 'info')} ${chip(record.kindResult, KIND_TONE[record.kindResult])} ${diagram.status === 'dropped' ? chip('dropped', 'warn') : ''} ${checks}</div>
    <h4>${escape(diagram.title || '(untitled)')}</h4>
    <p class="small muted">${escape(record.placeKey === 'overview' ? 'Overview' : record.placeTitle)} · ${escape(record.group)}</p>
  </header>
  <dl class="intent"><dt>Question</dt><dd>${escape(diagram.question)}</dd><dt>Takeaway</dt><dd>${escape(diagram.takeaway)}</dd>${
    record.intent?.focus.length
      ? `<dt>Focus</dt><dd>${record.intent.focus.map((name) => `<code>${escape(name)}</code>`).join(' ')}</dd>`
      : ''
  }${record.intent?.needs?.length ? `<dt>Needs</dt><dd>${escape(record.intent.needs.join(', '))}</dd>` : ''}</dl>
  ${
    record.render.frames?.length
      ? `<div class="frames"><p class="small muted">${record.render.frames.length} frames, each in light and dark</p>${record.render.frames
          .map(
            (frame) =>
              `<div class="frame"><p class="frame-label small">${escape(frame.label)}</p><div class="renders">${image(frame.light, 'light')}${image(frame.dark, 'dark')}</div></div>`
          )
          .join('')}</div>`
      : `<div class="renders">${image(record.render.light, 'light')}${image(record.render.dark, 'dark')}</div>`
  }
  ${scores(record)}
  ${problems.length ? `<ul class="problems small">${problems.map((problem) => `<li>${escape(problem)}</li>`).join('')}</ul>` : ''}
  ${history(record)}
  ${source ? `<details class="source"><summary>Source</summary><pre>${escape(source)}</pre></details>` : ''}
</article>`;
}

function scenarioFlags(records: readonly ScenarioRecord[]): string {
  const diagrams = records.flatMap((record) => record.diagrams);
  const flags = [
    records.some((record) => record.error) ? chip('failed', 'fail') : '',
    diagrams.some((record) => record.judge?.wrong) ? chip('wrong', 'fail') : '',
    records.some((record) => record.kinds.fp || record.kinds.fn) ? chip('kinds', 'warn') : '',
  ].filter(Boolean);
  const shown = diagrams.filter((record) => record.diagram.status === 'shown').length;
  return `${flags.join(' ')} <span class="muted small">${shown} shown</span>`;
}

function scenarioSection(id: string, records: readonly ScenarioRecord[], multipleRuns: boolean): string {
  const first = records[0];
  const runs = records
    .map((record) => {
      const kinds = `TP ${record.kinds.tp} · FP ${record.kinds.fp} · FN ${record.kinds.fn}${record.kinds.neutral ? ` · neutral ${record.kinds.neutral}` : ''}`;
      const missed = record.kinds.missed.length
        ? `<p class="small">${chip('missed', 'warn')} ${escape(record.kinds.missed.map((item) => `${item.kind} in ${item.group}`).join('; '))}</p>`
        : '';
      const caps = record.caps.ok
        ? ''
        : `<p class="small">${chip('caps', 'fail')} ${escape(record.caps.problems.join('; '))}</p>`;
      const body = record.error
        ? `<p class="wrong">${chip('pipeline failed', 'fail')} ${escape(record.error)}</p>`
        : `<h3 class="sub">Plan</h3>${plannedList(record)}${missed}${caps}
           <h3 class="sub">Diagrams</h3>${record.diagrams.length ? `<div class="cards">${record.diagrams.map(diagramCard).join('')}</div>` : '<p class="muted">No diagrams.</p>'}`;
      return `<section class="run">${multipleRuns ? `<h3>Run ${record.run}</h3>` : ''}<p class="small muted">${escape(kinds)} · ${record.calls.pipeline + record.calls.judge} calls</p>${body}</section>`;
    })
    .join('');
  return `<section class="scenario" id="s-${escape(id)}">
  <header class="scenario-head"><p class="eyebrow">${escape(first.change)}</p><h2>${escape(first.title)}</h2><p class="small muted"><code>${escape(id)}</code>${first.none ? ` · ${chip('expects none', 'quiet')}` : ''}</p><p>${escape(first.description)}</p></header>
  <details class="expected"><summary>Expected diagrams</summary>${labelList(first.places)}</details>
  ${runs}
</section>`;
}

const STYLE = `
:root{--bg:#f6f6f4;--panel:#fff;--ink:#1f2328;--muted:#656d76;--line:#e1e4e8;--accent:#3557b7;--pass:#1f6f43;--pass-bg:#e3f2e8;--fail:#a1262c;--fail-bg:#fbe5e6;--warn:#8a5a00;--warn-bg:#fbefd5;--info-bg:#e8edfa;--quiet-bg:#eef0f2;--dark-paper:#171a20}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
code,pre{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:12px}
.layout{display:grid;grid-template-columns:260px minmax(0,1fr);min-height:100vh}
nav{position:sticky;top:0;align-self:start;height:100vh;overflow:auto;padding:24px 16px;background:var(--panel);border-right:1px solid var(--line)}
nav h1{font-size:15px;margin:0 0 4px}
nav p{margin:0 0 16px}
nav ol{list-style:none;margin:0;padding:0}
nav li a{display:block;padding:8px 10px;border-radius:8px;color:inherit;text-decoration:none}
nav li a:hover,nav li a:focus-visible{background:var(--quiet-bg);outline:none}
nav li a .title{display:block;font-weight:600;font-size:13px}
main{padding:32px 40px 80px;max-width:1480px}
h2{font-size:22px;margin:0 0 6px;letter-spacing:-.01em}
h3{font-size:15px;margin:20px 0 8px}
h3.sub{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
h4{font-size:15px;margin:6px 0 2px}
.small{font-size:12.5px}
.muted{color:var(--muted)}
.eyebrow{margin:0 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--accent);font-weight:600}
.panel,.scenario{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:24px 28px;margin-bottom:28px}
.scenario{scroll-margin-top:16px}
table{border-collapse:collapse;width:100%;margin:8px 0 4px}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:middle}
thead th{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);font-weight:600}
tbody th{font-weight:500}
tr.total th,tr.total td{border-bottom:0;font-weight:600}
.value{font-variant-numeric:tabular-nums;margin-right:6px}
.chip{display:inline-block;padding:1px 8px;border-radius:999px;font-size:11.5px;font-weight:600;line-height:18px;white-space:nowrap}
.chip.pass{background:var(--pass-bg);color:var(--pass)}
.chip.fail{background:var(--fail-bg);color:var(--fail)}
.chip.warn{background:var(--warn-bg);color:var(--warn)}
.chip.info{background:var(--info-bg);color:var(--accent)}
.chip.quiet{background:var(--quiet-bg);color:var(--muted)}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:24px}
details>summary{cursor:pointer;color:var(--muted);font-size:13px;font-weight:600;padding:4px 0}
ul.labels{list-style:none;padding:0;margin:8px 0;display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px}
ul.labels>li{border:1px solid var(--line);border-radius:10px;padding:12px 14px}
ul.labels p{margin:4px 0}
.place-name{font-weight:600}
.files{margin:4px 0}
ul.planned{padding-left:18px;margin:4px 0}
ul.planned li{margin:4px 0}
.cards{display:grid;gap:20px}
article.diagram{border:1px solid var(--line);border-radius:12px;padding:16px 18px}
article.diagram.dropped{background:#fbfbfa}
article.diagram header p{margin:0}
dl.intent{display:grid;grid-template-columns:90px 1fr;gap:2px 12px;margin:10px 0;font-size:13px}
dl.intent dt{color:var(--muted)}
dl.intent dd{margin:0}
.renders{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:12px 0}
.renders figure{margin:0;border:1px solid var(--line);border-radius:10px;overflow:hidden;display:flex;flex-direction:column}
.renders figure.dark{background:var(--dark-paper);border-color:#2b3038}
.renders img{display:block;width:100%;height:auto}
.renders figcaption{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);padding:4px 10px;border-top:1px solid var(--line);background:var(--panel)}
.renders figure.empty p{padding:24px;margin:0;color:var(--fail);font-size:13px;flex:1}
.frames{margin:12px 0}
.frame{margin:0 0 4px}
.frame-label{margin:8px 0 0;font-weight:600}
.frame .renders{margin:4px 0 8px}
.scores{display:flex;gap:10px;flex-wrap:wrap;margin:8px 0}
.score{min-width:92px;padding:6px 10px;border-radius:10px;background:var(--quiet-bg);font-size:11.5px;color:var(--muted)}
.score span{display:block;font-size:20px;font-weight:700;color:var(--ink);font-variant-numeric:tabular-nums}
.score.ok span{color:var(--pass)}
.score.mid span{color:var(--warn)}
.score.low span{color:var(--fail)}
.wrong{margin:8px 0}
ul.notes,ul.problems{margin:6px 0;padding-left:18px}
ul.problems{color:var(--warn)}
.history ol{margin:4px 0;padding-left:20px;font-size:12.5px}
pre{background:var(--quiet-bg);padding:12px;border-radius:8px;overflow:auto;max-height:420px}
@media (max-width:1000px){.layout{grid-template-columns:1fr}nav{position:static;height:auto}.renders{grid-template-columns:1fr}main{padding:20px}}
`;

/** The gallery's HTML for a report. */
export function galleryHtml(report: EvalReport): string {
  const ids = [...new Set(report.runs.flatMap((run) => run.scenarios.map((scenario) => scenario.id)))];
  const byId = (id: string) => report.runs.flatMap((run) => run.scenarios.filter((scenario) => scenario.id === id));
  const nav = ids
    .map((id) => {
      const records = byId(id);
      return `<li><a href="#s-${escape(id)}"><span class="title">${escape(records[0].title)}</span>${scenarioFlags(records)}</a></li>`;
    })
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Diagram eval · ${escape(report.startedAt)}</title><style>${STYLE}</style></head><body><div class="layout">
<nav aria-label="Scenarios"><h1>Diagram eval</h1><p class="small muted">${escape(report.startedAt)}<br>${escape(report.provider)} · ${escape(report.model)}</p><ol><li><a href="#summary"><span class="title">Summary</span>${
    report.pooled.passed ? chip('passes', 'pass') : chip('fails', 'fail')
  }</a></li>${nav}</ol></nav>
<main>
<section class="panel" id="summary"><p class="eyebrow">Summary</p><h2>${report.runs.length} ${report.runs.length === 1 ? 'run' : 'runs'} of ${ids.length} scenarios</h2>
<p>${report.done ? chip('done', 'pass') : chip('not done', 'quiet')} <span class="small muted">Done means one invocation with <code>--runs ${DONE_RUNS}</code> whose pooled bar passes.</span></p>
${report.stopped ? `<p class="wrong">${chip('stopped early', 'warn')} ${escape(report.stopped)}: scenarios that did not run count as failed.</p>` : ''}
<p class="small muted">Pipeline <code>${escape(report.pipeline)}</code>, ${report.parallel} at a time. Kind precision, recall, "none", the judge's accuracy and mental-model means and the clarity median are pooled over every run; shown diagrams valid, none judged wrong and no clarity below ${CLARITY_FLOOR} must hold in every run. The sign-off is yours: read every scenario in light and dark.</p>
<div class="grid2"><div><h3>The bar</h3>${barTable(report)}</div><div><h3>Measures</h3>${metricsTable(report)}</div></div></section>
${ids.map((id) => scenarioSection(id, byId(id), report.runs.length > 1)).join('\n')}
</main></div></body></html>`;
}

/** Writes index.html into the report's folder and returns its path. */
export async function writeGallery(report: EvalReport, outDir: string): Promise<string> {
  const file = path.join(outDir, 'index.html');
  await fs.writeFile(file, galleryHtml(report));
  return file;
}
