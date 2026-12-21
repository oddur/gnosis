// SVG and video use the same timeline. The resting pose is also the no-animation fallback.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { brackets, group, letters, place, pupil, render, save, svg, themes } from './art.mjs';

const fps = 30;
const clips = {
  intro: { seconds: 2.4, width: 640, height: 200 },
  focus: { seconds: 3.2, width: 200, height: 200, loop: true },
  assemble: { seconds: 1.6, width: 200, height: 200 },
};

// A cubic Bézier with control x-coordinates 1/3 and 2/3 is smoothstep in real time.
function at(track, t) {
  const i = track.findIndex(([time]) => time >= t);
  if (i === -1) return track.at(-1).slice(1);
  if (!i) return track[0].slice(1);
  const a = track[i - 1],
    b = track[i];
  const u = (t - a[0]) / (b[0] - a[0]);
  return a.slice(1).map((v, j) => v + (b[j + 1] - v) * u * u * (3 - 2 * u));
}

function frame(clip, theme, t) {
  const { width, height, seconds, loop } = clips[clip];
  const [color, text] = themes[theme];
  const styles = [];
  // Each key is [seconds, x, y, angle, scaleX, scaleY, opacity].
  function move(name, track, body) {
    const id = 'gnosis-' + clip + '-' + theme + '-' + name;
    if (t !== undefined) {
      const [x, y, a, sx = 1, sy = sx, opacity = 1] = at(track, t);
      return group(`opacity="${opacity}" transform="translate(${x} ${y}) rotate(${a}) scale(${sx} ${sy})"`, body);
    }
    const keys = track
      .map(
        ([time, x, y, a, sx = 1, sy = sx, opacity = 1]) =>
          `${+((100 * time) / seconds).toFixed(4)}%{transform:translate(${x}px,${y}px) rotate(${a}deg) scale(${sx},${sy});opacity:${opacity}}`
      )
      .join('\n');
    styles.push(`@keyframes ${id}{\n${keys}\n}
.${id}{transform-origin:0 0;animation:${id} ${seconds}s cubic-bezier(.333333,0,.666667,1) ${loop ? 'infinite' : '1'} both}`);
    return group(`class="${id}"`, body);
  }
  let body;
  if (clip === 'focus') {
    const gaze = move(
      'gaze',
      [
        [0, 0, 0, 0],
        [0.45, 0, 0, 0],
        [0.7, -6, -2, 0],
        [1.06, -6, -2, 0],
        [1.4, 6, 2, 0],
        [1.88, 6, 2, 0],
        [2.13, 0, 0, 0],
        [seconds, 0, 0, 0],
      ],
      pupil
    );
    const blink = move(
      'blink',
      [
        [0, 0, 0, 0, 1, 1],
        [2.31, 0, 0, 0, 1, 1],
        [2.43, 0, 0, 0, 1.02, 0.08],
        [2.61, 0, 0, 0, 1, 1],
        [seconds, 0, 0, 0, 1, 1],
      ],
      brackets + gaze
    );
    body = place(100, 100, 1, color, blink);
  } else {
    const iris = move(
      'iris',
      [
        [0, 0, 0, 0, 0, 0, 0],
        [0.1, 0, 0, 0, 0.18, 0.18, 1],
        [0.36, 0, 0, 0, 1.1, 1.1, 1],
        [0.51, 0, 0, 0, 1, 1, 1],
        [seconds, 0, 0, 0, 1, 1, 1],
      ],
      pupil
    );
    const sides = move(
      'turn',
      [
        [0, 0, 0, -72, 0.6, 0.6, 0],
        [0.09, 0, 0, -66, 0.75, 0.75, 0.1],
        [0.49, 0, 0, 3, 1.02, 1.02, 1],
        [0.68, 0, 0, 0, 1, 1, 1],
        [seconds, 0, 0, 0, 1, 1, 1],
      ],
      brackets
    );
    body = place(100, 100, 1, color, sides + iris);
    if (clip === 'intro') {
      const slide = move(
        'slide',
        [
          [0, 215, 0, 0],
          [0.68, 215, 0, 0],
          [1.31, 0, 0, 0],
          [seconds, 0, 0, 0],
        ],
        sides + iris
      );
      const glyphs = letters.match(/<path [^>]+\/>/g);
      if (glyphs.length !== 6) throw Error('The intro expects six outlined letters');
      let j = 0;
      const title = letters.replace(/<path [^>]+\/>/g, (glyph) => {
        const i = j++,
          start = 1.24 + i * 0.053;
        return move(
          'letter' + i,
          [
            [0, 0, 10, 0, 1, 1, 0],
            [start, 0, 10, 0, 1, 1, 0],
            [start + 0.28, 0, 0, 0, 1, 1, 1],
            [seconds, 0, 0, 0, 1, 1, 1],
          ],
          glyph
        );
      });
      body = place(105, 96, 1, color, slide) + place(196, 29, 419 / 425, text, title);
    }
  }
  const css = styles.length
    ? `<style>@media (prefers-reduced-motion:no-preference){\n${styles.join('\n')}\n}</style>\n`
    : '';
  return svg(width, height, '<title>Gnosis</title>\n' + css + body);
}

async function video(file, clip, theme) {
  const { seconds } = clips[clip];
  const output = spawn(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'image2pipe',
      '-framerate',
      String(fps),
      '-c:v',
      'png',
      '-i',
      '-',
      '-vf',
      'scale=out_color_matrix=bt709,format=yuva444p10le',
      '-c:v',
      'prores_ks',
      '-profile:v',
      '4',
      '-alpha_bits',
      '16',
      '-colorspace',
      'bt709',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      file,
    ],
    { stdio: ['pipe', 'ignore', 'inherit'] }
  );
  const done = once(output, 'close');
  for (let i = 0; i < Math.round(fps * seconds); i++) {
    const image = render(frame(clip, theme, i / fps), clip === 'intro' ? 2304 : 1080);
    if (!output.stdin.write(image)) await once(output.stdin, 'drain');
  }
  output.stdin.end();
  const [code] = await done;
  if (code !== 0) throw Error(`ffmpeg failed for ${file}`);
}

const videoDir = process.argv.includes('--video') ? 'icon/motion/prores' : undefined;
if (videoDir) mkdirSync(videoDir, { recursive: true });
for (const clip of Object.keys(clips)) {
  for (const theme of ['light', 'dark', 'white']) {
    const name = clip + '-' + theme;
    save('icon/motion/' + name + '.svg', frame(clip, theme));
    if (videoDir) await video(join(videoDir, name + '.mov'), clip, theme);
  }
}
