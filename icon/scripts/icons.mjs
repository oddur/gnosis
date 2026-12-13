// Run from the repository root with Node and librsvg (rsvg-convert). Xcode is only needed for --mac.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { blue, ink, brackets, pupil, lockup, place, render, save, svg, symbol } from './art.mjs';

const rect = (color, radius = 0) => `<rect width="100" height="100" rx="${radius}" fill="${color}"/>`;
const tile = (radius = 0, width = 74) => svg(100, 100, rect(blue, radius) + symbol(50, 50, width, 'white'));
const png = (file, art, size) => save(file, render(art, size));
const app = tile(23);
const full = tile();
const launcher = svg(
  100,
  100,
  `<g transform="translate(5 5) scale(.9)">${rect(blue, 18)}${symbol(50, 50, 74, 'white')}</g>`
);

// ICO directory entries use 0 for 256px. The Windows shell accepts PNG frames with alpha.
function ico(sizes) {
  const directory = Buffer.alloc(6 + sizes.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(sizes.length, 4);
  let offset = directory.length;
  const images = sizes.map((size, index) => {
    const image = render(size < 32 ? tile(22, 81) : app, size);
    const start = 6 + index * 16;
    directory[start] = directory[start + 1] = size % 256;
    directory.writeUInt16LE(1, start + 4);
    directory.writeUInt16LE(32, start + 6);
    directory.writeUInt32LE(image.length, start + 8);
    directory.writeUInt32LE(offset, start + 12);
    offset += image.length;
    return image;
  });
  return Buffer.concat([directory, ...images]);
}
save('icon/windows/Gnosis.ico', ico([16, 20, 24, 32, 40, 48, 64, 96, 128, 256]));
png('icon/linux/gnosis.png', launcher, 512);
save('icon/linux/gnosis.svg', launcher);

const web = new Map([
  ['favicon.ico', ico([16, 32, 48])],
  ['favicon.svg', tile(22, 81)],
  ['apple-touch-icon.png', render(full, 180)],
  ['gnosis.svg', lockup(blue, ink)],
]);
for (const size of [192, 512]) {
  web.set(`icon-${size}.png`, render(app, size));
  web.set(`icon-${size}-maskable.png`, render(tile(0, 68), size));
}
web.set(
  'site.webmanifest',
  JSON.stringify(
    {
      name: 'Gnosis',
      short_name: 'Gnosis',
      display: 'browser',
      icons: [192, 512].flatMap((size) =>
        ['any', 'maskable'].map((purpose) => ({
          src: '/icon-' + size + (purpose === 'maskable' ? '-maskable' : '') + '.png',
          type: 'image/png',
          sizes: size + 'x' + size,
          purpose,
        }))
      ),
    },
    null,
    2
  ) + '\n'
);
for (const [file, data] of web) {
  save('icon/web/' + file, data);
  save('site/public/' + file, data);
}
for (const size of [16, 32, 48, 128]) {
  const icon = render(size === 16 ? tile(22, 81) : app, size);
  save('icon/extensions/icon-' + size + '.png', icon);
  save('extensions/browser/icons/icon-' + size + '.png', icon);
}

// Keep the status dot clear of the upper bracket when macOS tints the whole template.
for (const scale of [1, 2]) {
  const suffix = scale === 2 ? '@2x' : '';
  png(`icon/tray/trayTemplate${suffix}.png`, svg(22, 22, symbol(11, 11, 20, 'black')), 22 * scale);
  png(
    `icon/tray/trayDotTemplate${suffix}.png`,
    svg(22, 22, symbol(10, 12.5, 18, 'black') + '<circle cx="18.5" cy="4" r="2.6"/>'),
    22 * scale
  );
}
png('icon/tray/tray.png', tile(22, 81), 80);

const ios = JSON.parse(readFileSync('icon/ios/AppIcon.appiconset/Contents.json', 'utf8'));
for (const { filename, size, scale } of ios.images)
  png('icon/ios/AppIcon.appiconset/' + filename, full, parseFloat(size) * parseFloat(scale));
png('icon/android/play_store_512.png', full, 512);
// Adaptive layers are 108dp. The 56dp-wide artwork fits in the central 66dp safe circle.
const layers = {
  ic_launcher: [48, app],
  ic_launcher_background: [108, svg(108, 108, '<rect width="108" height="108" fill="' + blue + '"/>')],
  ic_launcher_foreground: [108, svg(108, 108, symbol(54, 54, 56, 'white'))],
  ic_launcher_monochrome: [108, svg(108, 108, symbol(54, 54, 56, 'black'))],
};
for (const [density, factor] of Object.entries({ mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
  for (const [name, [width, art]] of Object.entries(layers))
    png(`icon/android/res/mipmap-${density}/${name}.png`, art, width * factor);
}

const composer = 'icon/macos/Gnosis.icon';
for (const [name, body] of Object.entries({ Brackets: brackets, Pupil: pupil })) {
  save(`${composer}/Assets/${name}.svg`, svg(1024, 1024, place(512, 512, 4.6, '#fff', body)));
}
if (process.argv.includes('--mac')) {
  const temp = mkdtempSync(join(tmpdir(), 'brackets-'));
  const iconset = 'icon/macos/Gnosis.iconset';
  mkdirSync(iconset, { recursive: true });
  const tool =
    process.env.ICON_COMPOSER_TOOL ||
    '/Applications/Xcode.app/Contents/Applications/Icon Composer.app/Contents/Executables/ictool';
  try {
    // Use the Icon Composer executable, which can export PNGs, not the SDK's asset compiler.
    for (const mode of ['Dark', 'Default']) {
      const source = 'icon/macos/' + mode + '.png';
      execFileSync(tool, [
        composer,
        '--export-image',
        '--output-file',
        source,
        '--platform',
        'macOS',
        '--width',
        '1024',
        '--height',
        '1024',
        '--scale',
        '1',
        '--rendition',
        mode,
      ]);
    }
    const data = readFileSync('icon/macos/Default.png').toString('base64');
    // Match the system mask's inset for unmasked legacy ICNS canvases.
    const classic = svg(
      1024,
      1024,
      `<defs><filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="17"/></filter></defs>
      <rect x="106" y="126" width="812" height="812" rx="188" opacity=".23" filter="url(#shadow)"/>
      <image xmlns:xlink="http://www.w3.org/1999/xlink" x="100" y="100" width="824" height="824" xlink:href="data:image/png;base64,${data}"/>`
    );
    const master = join(temp, 'master.png');
    png(master, classic, 1024);
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const name = 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png';
        execFileSync('sips', ['--resampleWidth', String(size * scale), master, '--out', join(iconset, name)]);
      }
    }
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', 'icon/macos/AppIcon.icns']);
  } finally {
    rmSync(temp, { recursive: true });
  }
}
