// Assemble the portable artwork and platform files outside the app bundle.
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { graphite, ink, letters, lockup, place, render, save, svg, symbol, themes } from './art.mjs';

const art = 'icon/logos';
const icons = 'icon';
for (const [theme, [accent, fg]] of Object.entries(themes)) {
  const shapes = {
    mark: svg(160, 120, symbol(80, 60, 160, accent)),
    wordmark: svg(425, 145, place(0, 0, 1, fg, letters)),
    horizontal: lockup(accent, fg),
    stacked: svg(449, 460, symbol(224.5, 145, 368, accent) + place(12, 302, 1, fg, letters)),
  };
  for (const [name, source] of Object.entries(shapes)) {
    const stem = join(art, theme, 'gnosis-' + name + '-' + theme);
    save(stem + '.svg', source);
    save(stem + '.png', render(source, name === 'horizontal' ? 3540 : 2048));
    save(stem + '.pdf', render(source, 640, 'pdf'));
    save(stem + '.eps', render(source, 640, 'eps').toString('utf8').replace(/ +$/gm, ''));
  }
}
cpSync('site/public/og-card.png', 'icon/social/og-card.png');
for (const size of [16, 22, 24, 32, 48, 64, 96, 128, 256, 512]) {
  const linuxPath = join(icons, 'linux/hicolor', size + 'x' + size, 'apps/gnosis.png');
  save(linuxPath, render(readFileSync('icon/linux/gnosis.svg'), size));
}
cpSync('icon/linux/gnosis.svg', join(icons, 'linux/hicolor/scalable/apps/gnosis.svg'));
for (const theme of ['light', 'dark']) {
  const backdrop = theme === 'light' ? graphite : ink;
  const face = theme === 'light' ? '#fff' : themes.dark[0];
  const avatar = svg(100, 100, `<rect width="100" height="100" fill="${backdrop}"/>` + symbol(50, 50, 73, face));
  save(join(icons, 'social/avatar-' + theme + '.png'), render(avatar, 1024));
}
for (const scale of [100, 125, 150, 200, 400]) {
  for (const [name, size] of Object.entries({ Square44x44Logo: 44, Square150x150Logo: 150, StoreLogo: 50 })) {
    save(
      join(icons, 'windows/MSIX', name + '.scale-' + scale + '.png'),
      render(svg(100, 100, symbol(50, 50, 76, '#fff')), Math.round((size * scale) / 100))
    );
  }
}
