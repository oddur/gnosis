import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codePalette, codePaletteCSS, TEXT_CONTRAST } from '../lib/code-palette';
import { contrastRatio, diffSurfaces } from '../lib/code-contrast';

void test('The code palette takes the keyword colour from a Zed theme and from TextMate rules', () => {
  const zed = codePalette({ bg: '#0d1117', fg: '#e6edf3', zed: { style: { syntax: { keyword: { color: '#ff7b72' }, string: '#a5d6ff' } } } });
  assert.deepEqual([zed.background, zed.foreground], ['#0d1117', '#e6edf3']);
  assert.match(zed.keyword ?? '', /^#/);
  const keyword = (settings: { scope: string | string[]; settings: { foreground: string } }[]) =>
    codePalette({ bg: '#000000', fg: '#ffffff', textmate: { settings } }).keyword;
  // A rule for `keyword` itself, not one for a narrower scope listed first. Colours that read already stay as they are.
  assert.equal(
    keyword([
      { scope: ['keyword.operator'], settings: { foreground: '#ff0000' } },
      { scope: 'storage, keyword', settings: { foreground: '#ffd700' } },
    ]),
    '#ffd700'
  );
  // TextMate grammars call `function` and `class` storage types when no keyword rule exists.
  assert.equal(keyword([{ scope: 'storage.type', settings: { foreground: '#7fffd4' } }]), '#7fffd4');
  assert.equal(codePalette({ bg: '#000000', fg: '#ffffff' }).keyword, undefined);
});

// GitHub Dark, GitHub Dimmed, One Dark Pro, Vitesse Dark, Poimandres, with their keyword colours.
const THEMES = [
  ['#24292e', '#e1e4e8', '#fb9da7'],
  ['#22272e', '#adbac7', '#f79c96'],
  ['#282c34', '#abb2bf', '#c678dd'],
  ['#121212', '#dbd7ca', '#4d9375'],
  ['#1b1e28', '#a6accd', '#91b4d5'],
];

void test('The header stands apart from the code and from its added and deleted lines', () => {
  for (const [bg, fg] of THEMES) {
    const { header, line } = codePalette({ bg, fg });
    assert.ok(contrastRatio(header, bg) >= 1.35, `${header} on ${bg}: ${contrastRatio(header, bg)}`);
    const { addition, deletion } = diffSurfaces(bg);
    for (const surface of [addition, deletion]) assert.ok(contrastRatio(header, surface) >= 1.12, `${header} on ${surface}`);
    assert.ok(contrastRatio(line, bg) > 1 && contrastRatio(line, header) > contrastRatio(bg, header), `${line} is darker than the code`);
  }
});

void test('Text on the header reads: names, muted text and kind words', () => {
  for (const [bg, fg, keyword] of THEMES) {
    const palette = codePalette({ bg, fg, textmate: { settings: [{ scope: 'keyword', settings: { foreground: keyword } }] } });
    for (const color of [palette.muted, palette.keyword ?? '', palette.headerAdded, palette.headerDeleted]) {
      const ratio = contrastRatio(color, palette.header);
      assert.ok(ratio >= TEXT_CONTRAST, `${color} on ${palette.header}: ${ratio}`);
    }
    assert.ok(contrastRatio(fg, palette.header) >= 4.5, `${fg} on ${palette.header}`);
    assert.ok(contrastRatio(palette.muted, palette.header) <= contrastRatio(fg, palette.header), 'muted is not louder than names');
  }
});

void test('The file header is a step above the hunk header, and its text reads', () => {
  for (const [bg, fg] of THEMES) {
    const palette = codePalette({ bg, fg });
    const step = contrastRatio(palette.file, palette.header);
    assert.ok(step >= 1.25, `${palette.file} over ${palette.header}: ${step}`);
    // The status word (.changes-file-status) reads in each status colour as well as the counts do.
    for (const color of [palette.fileText, palette.fileMuted, palette.fileAdded, palette.fileDeleted, palette.fileModified, palette.fileRenamed]) {
      const ratio = contrastRatio(color, palette.file);
      assert.ok(ratio >= TEXT_CONTRAST, `${color} on ${palette.file}: ${ratio}`);
    }
    assert.ok(contrastRatio(palette.fileControl, palette.file) >= 3, `${palette.fileControl} outlines on ${palette.file}`);
    // The status rules (tokens.css --code-added, --code-deleted, --code-modified, --code-renamed).
    for (const rule of ['#85cf99', '#ff9ba5', '#e9c46a', '#8fc4ff'])
      assert.ok(contrastRatio(rule, palette.file) >= 3, `${rule} on ${palette.file}`);
  }
});

void test('The palette applies to the bars and file headers of diffs in that theme alone', () => {
  const palette = {
    background: '#0d1117',
    foreground: '#e6edf3',
    header: '#272a35',
    line: '#010103',
    muted: '#a2a7ad',
    keyword: '#ff7b72',
    headerAdded: '#85cf99',
    headerDeleted: '#ff9ba5',
    file: '#393f4c',
    fileText: '#ffffff',
    fileMuted: '#b0b2b7',
    fileControl: '#8a8f99',
    fileAdded: '#9ad8ab',
    fileDeleted: '#ffb0b8',
    fileModified: '#f0d48a',
    fileRenamed: '#a9d1ff',
  };
  assert.equal(
    codePaletteCSS('gnosis-aurora-x', palette),
    '[data-code-theme="gnosis-aurora-x"] :is(.diff-gap,.diff-move-lead,.changes-file-header,.diff-outline,[data-markdown=code-block]){--diff-code-bg:#0d1117;--diff-code-fg:#e6edf3;--diff-code-header:#272a35;--diff-code-line:#010103;--diff-code-muted:#a2a7ad;--diff-keyword:#ff7b72;--diff-code-added:#85cf99;--diff-code-deleted:#ff9ba5;--diff-file-bg:#393f4c;--diff-file-fg:#ffffff;--diff-file-muted:#b0b2b7;--diff-file-control:#8a8f99;--diff-file-added:#9ad8ab;--diff-file-deleted:#ffb0b8;--diff-file-modified:#f0d48a;--diff-file-renamed:#a9d1ff}'
  );
});

void test('"You are here" shows on every theme and surface, and the line under it stays readable', async () => {
  const { HERE_BAND, HERE_SETTLED, HERE_PEAK, HERE_BAR, HERE_INK, HERE_SECTION_SETTLED, HERE_SECTION_PEAK, SCOPE_TINT, toOklab } = await import('../lib/code-palette');
  const { HERE_CSS } = await import('../lib/diff-here');
  const { mixColor } = await import('../lib/code-contrast');
  const distance = (a: string, b: string) => {
    const x = toOklab(a),
      y = toOklab(b);
    return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
  };
  // All ten code themes: background and default text.
  const themes = [
    ...THEMES.map(([bg, fg]) => [bg, fg]),
    ['#282a36', '#f8f8f2'],
    ['#2e3440', '#d8dee9'],
    ['#1a1b26', '#a9b1d6'],
    ['#1e1e2e', '#cdd6f4'],
    ['#07090f', '#bbc3cf'],
  ];
  for (const [bg, fg] of themes) {
    const surfaces = diffSurfaces(bg);
    for (const [name, surface] of Object.entries(surfaces)) {
      const settled = mixColor(surface, HERE_BAND, HERE_SETTLED);
      const peak = mixColor(surface, HERE_BAND, HERE_PEAK);
      // Visible: well past a just-noticeable difference (about 0.02 in OKLab), on green and red lines too.
      assert.ok(distance(settled, surface) >= 0.045, `${bg} ${name}: the settled band shows (${distance(settled, surface)})`);
      assert.ok(distance(peak, surface) > distance(settled, surface), `${bg} ${name}: the bloom is stronger than the band`);
      // Readable: the settled band keeps at least 80% of the text's contrast.
      const kept = contrastRatio(fg, settled) / contrastRatio(fg, surface);
      assert.ok(kept >= 0.8, `${bg} ${name}: text keeps ${kept.toFixed(2)} of its contrast`);
      // The marked line number is text: HERE_INK keeps text contrast on the band, at its bloom as well as settled.
      for (const band of [settled, peak])
        assert.ok(contrastRatio(HERE_INK, band) >= TEXT_CONTRAST, `${bg} ${name}: the marked number reads on the band (${contrastRatio(HERE_INK, band)})`);
      // The rest of a marked section: softer than the signature, still visible, and its text keeps more of its contrast,
      // at the section's bloom as well as settled.
      const body = mixColor(surface, HERE_BAND, HERE_SECTION_SETTLED);
      const bodyPeak = mixColor(surface, HERE_BAND, HERE_SECTION_PEAK);
      assert.ok(distance(body, surface) >= 0.025 && distance(body, surface) < distance(settled, surface), `${bg} ${name}: the section's band shows, softer (${distance(body, surface)})`);
      for (const band of [body, bodyPeak]) {
        const keptBody = contrastRatio(fg, band) / contrastRatio(fg, surface);
        assert.ok(keptBody >= 0.85, `${bg} ${name}: the section's text keeps ${keptBody.toFixed(2)} of its contrast`);
      }
      for (const band of [body, bodyPeak])
        assert.ok(contrastRatio(HERE_INK, band) >= TEXT_CONTRAST, `${bg} ${name}: the marked numbers read down the section (${contrastRatio(HERE_INK, band)})`);
      // A line a resolver wrote keeps the section's settled band, and its number HERE_INK, under a show-scope block too.
      const written = mixColor(mixColor(surface, HERE_BAND, HERE_SECTION_SETTLED), HERE_BAR, SCOPE_TINT);
      assert.ok(contrastRatio(HERE_INK, written) >= TEXT_CONTRAST, `${bg} ${name}: a written line's number reads in a scope block (${contrastRatio(HERE_INK, written)})`);
    }
  }
  // The CSS draws the same colours.
  const rgb = [1, 3, 5].map((i) => parseInt(HERE_BAND.slice(i, i + 2), 16)).join(' ');
  assert.ok(HERE_CSS.includes(`rgb(${rgb} / ${Math.round(HERE_SETTLED * 100)}%)`), 'the settled band in HERE_CSS');
  assert.ok(HERE_CSS.includes(`rgb(${rgb} / ${Math.round(HERE_PEAK * 100)}%)`), 'the bloom in HERE_CSS');
  assert.ok(HERE_CSS.includes(`rgb(${rgb} / ${Math.round(HERE_SECTION_SETTLED * 100)}%)`), 'the section band in HERE_CSS');
  assert.ok(HERE_CSS.includes(`rgb(${rgb} / ${Math.round(HERE_SECTION_PEAK * 100)}%)`), 'the section bloom in HERE_CSS');
  // The steady mark on lines a resolver wrote (#445 item 10) is the section's settled band, held still: its contrast is
  // checked above. It never animates.
  const { WRITTEN_CSS } = await import('../lib/diff-here');
  assert.ok(WRITTEN_CSS.includes(`rgb(${rgb} / ${Math.round(HERE_SECTION_SETTLED * 100)}%)`), 'the steady band in WRITTEN_CSS');
  assert.ok(HERE_CSS.includes(`var(--code-ring-strong, ${HERE_INK})`) && WRITTEN_CSS.includes(`var(--code-ring-strong, ${HERE_INK})`), 'the numbers take HERE_INK');
  const hereTokens = (await import('node:fs')).readFileSync(new URL('../src/tokens.css', import.meta.url), 'utf8');
  assert.ok(hereTokens.includes(`--code-ring-strong: ${HERE_INK};`), '--code-ring-strong in tokens.css is the same ink');
  assert.ok(!/animation|@keyframes|transition/.test(WRITTEN_CSS), 'the steady band never moves');
  // The card's swatch is drawn from the same colours, never a copy of them (#493 review).
  const { WRITTEN_SWATCH } = await import('../lib/diff-here');
  assert.ok(WRITTEN_SWATCH.includes(`rgb(${rgb} / ${Math.round(HERE_SECTION_SETTLED * 100)}%)`), 'the swatch uses the band');
  const css = (await import('node:fs')).readFileSync(new URL('../src/globals.css', import.meta.url), 'utf8');
  const swatch = css.match(/\.conflict-written-swatch \{[^}]*\}/)?.[0] ?? '';
  assert.ok(swatch && !/rgb|#[0-9a-f]{3}/i.test(swatch), `the swatch CSS has no colour of its own: ${swatch}`);
});

void test('An open conflict’s sides wear neutral tints, the same in the code and in the card’s legend (#445 distill)', async () => {
  const { SIDE_COLORS, SIDES_CSS, conflictSideRows } = await import('../lib/conflict-sides');
  // Neither tint is the review diff's red or green: each is closer to grey than any saturated hue.
  for (const color of Object.values(SIDE_COLORS)) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
    assert.ok(Math.max(r, g, b) - Math.min(r, g, b) < 80, `${color} is a neutral tint`);
  }
  assert.ok(SIDES_CSS.includes(SIDE_COLORS.pr) && SIDES_CSS.includes(SIDE_COLORS.base));
  // The PR's line (old 2) and main's (new 2) of an open conflict; the context around them stays plain.
  const rows = conflictSideRows(
    [
      {
        oldStart: 1,
        newStart: 1,
        noEofOld: false,
        noEofNew: false,
        rows: [
          { type: ' ', text: 'a' },
          { type: '-', text: 'pr' },
          { type: '+', text: 'main' },
          { type: ' ', text: 'b' },
          { type: '-', text: 'elsewhere' },
        ],
      },
    ],
    [{ start: 2, end: 2, added: 'base', removed: 'pr' }]
  );
  assert.deepEqual([...rows.added], [[2, 'base']]);
  assert.deepEqual([...rows.removed], [[2, 'pr']]);
  // A removed line beside the conflict, in a run that also adds a line outside it, is not the conflict's.
  const beside = conflictSideRows(
    [{ oldStart: 1, newStart: 1, noEofOld: false, noEofNew: false, rows: [{ type: '-', text: 'x' }, { type: '+', text: 'y' }, { type: '+', text: 'main' }] }],
    [{ start: 2, end: 2, added: 'base', removed: 'pr' }]
  );
  assert.deepEqual([...beside.added], [[2, 'base']]);
  assert.deepEqual([...beside.removed], []);
});

void test('"Since you viewed" lines show on every theme and surface, and their text stays readable', async () => {
  const { HERE_BAR, SCOPE_TINT, SINCE_BAR, SINCE_GUTTER_TINT, SINCE_INK, SINCE_NUMBER_INK, SINCE_TINT, toOklab } = await import('../lib/code-palette');
  const { SINCE_CSS } = await import('../lib/since-viewed-marks');
  const { mixColor } = await import('../lib/code-contrast');
  const distance = (a: string, b: string) => {
    const x = toOklab(a),
      y = toOklab(b);
    return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
  };
  const themes = [
    ...THEMES.map(([bg, fg]) => [bg, fg]),
    ['#282a36', '#f8f8f2'],
    ['#2e3440', '#d8dee9'],
    ['#1a1b26', '#a9b1d6'],
    ['#1e1e2e', '#cdd6f4'],
    ['#07090f', '#bbc3cf'],
  ];
  for (const [bg, fg] of themes)
    for (const [name, surface] of Object.entries(diffSurfaces(bg))) {
      const tinted = mixColor(surface, SINCE_BAR, SINCE_TINT);
      // Visible, on green and red lines too, and quieter than the "here" band.
      assert.ok(distance(tinted, surface) >= 0.025, `${bg} ${name}: the tint shows (${distance(tinted, surface)})`);
      const kept = contrastRatio(fg, tinted) / contrastRatio(fg, surface);
      assert.ok(kept >= 0.8, `${bg} ${name}: text keeps ${kept.toFixed(2)} of its contrast`);
      // The line-number cell is the mark the reader looks for: clearly tinted, on green and red lines too (well past
      // the row's tint, and 0.1 in OKLab, several times a just-noticeable difference), with its number and dot in
      // its dot in SINCE_INK at 3:1 (a graphic) and its number in SINCE_NUMBER_INK at text contrast, under a show-scope
      // block too.
      const gutter = mixColor(surface, SINCE_BAR, SINCE_GUTTER_TINT);
      const scoped = mixColor(gutter, HERE_BAR, SCOPE_TINT);
      assert.ok(distance(gutter, surface) >= 0.1, `${bg} ${name}: the gutter's tint shows clearly (${distance(gutter, surface)})`);
      assert.ok(distance(gutter, surface) >= 2 * distance(tinted, surface), `${bg} ${name}: the gutter's tint is well past the line's`);
      for (const cell of [gutter, scoped]) {
        assert.ok(contrastRatio(SINCE_INK, cell) >= 3, `${bg} ${name}: the dot shows on its cell (${contrastRatio(SINCE_INK, cell)})`);
        assert.ok(contrastRatio(SINCE_NUMBER_INK, cell) >= TEXT_CONTRAST, `${bg} ${name}: the number reads on its cell (${contrastRatio(SINCE_NUMBER_INK, cell)})`);
      }
    }
  // The CSS draws the same ink, from the code tier's token, and never moves.
  assert.ok(SINCE_CSS.includes(`var(--code-info, ${SINCE_BAR}) ${Math.round(SINCE_TINT * 100)}%`), 'the tint in SINCE_CSS');
  assert.ok(SINCE_CSS.includes(`var(--code-info, ${SINCE_BAR}) ${Math.round(SINCE_GUTTER_TINT * 100)}%`), 'the gutter tint in SINCE_CSS');
  assert.ok(SINCE_CSS.includes(`var(--code-info-strong, ${SINCE_INK})`), 'the dot ink in SINCE_CSS');
  assert.ok(SINCE_CSS.includes(`var(--code-info-number, ${SINCE_NUMBER_INK})`), 'the number ink in SINCE_CSS');
  assert.ok(!/animation|@keyframes|transition/.test(SINCE_CSS));
  const tokens = (await import('node:fs')).readFileSync(new URL('../src/tokens.css', import.meta.url), 'utf8');
  assert.ok(tokens.includes(`--code-info: ${SINCE_BAR};`), '--code-info in tokens.css is the same ink');
  assert.ok(tokens.includes(`--code-info-strong: ${SINCE_INK};`), '--code-info-strong in tokens.css is the same ink');
  assert.ok(tokens.includes(`--code-info-number: ${SINCE_NUMBER_INK};`), '--code-info-number in tokens.css is the same ink');
  assert.ok(tokens.includes(`--color-info: ${SINCE_BAR};`), 'the ink is the dark theme’s --color-info');
});
