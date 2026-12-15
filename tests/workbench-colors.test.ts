import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { contrastRatio } from '../lib/code-contrast';

const css = readFileSync(new URL('../src/tokens.css', import.meta.url), 'utf8');

for (const selector of [':root', '.dark']) {
  void test(`${selector} workbench text and focus remain legible on layered surfaces`, () => {
    const start = css.lastIndexOf(`${selector} {`);
    const theme = css.slice(start, css.indexOf('}', start));
    const color = (name: string) => {
      const value = new RegExp(`--${name}:\\s*#([a-f0-9]{3,6});`, 'i').exec(theme)?.[1];
      assert.ok(value, `missing ${name}`);
      return '#' + (value.length === 3 ? value.replace(/./g, (c) => c + c) : value);
    };
    const check = (ink: string, surface: string, minimum = 4.5) => {
      const contrast = contrastRatio(color(ink), color(surface));
      assert.ok(contrast >= minimum, `${ink} on ${surface}: ${contrast}`);
    };
    for (const surface of ['background', 'sidebar', 'card', 'secondary', 'popover', 'hover', 'accent']) {
      check('foreground', surface);
      check('muted-foreground', surface);
      check('ring', surface, 3);
    }
    check('primary-foreground', 'primary');
    check('accent-foreground', 'accent');
    for (const status of ['success', 'danger', 'warning', 'info']) {
      check('color-' + status, 'status-' + status + '-bg');
      check('color-' + status, 'background');
    }
  });
}
