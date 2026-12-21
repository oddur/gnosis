import { resolveD2Icons } from './d2-icons';

/** Shared by the browser renderer and compiler-backed prompt checks. */
export function prepareD2Source(source: string, dark: boolean): string {
  if (source.length > 40000) throw new Error('This diagram is too large. Split it into smaller concepts.');
  if (
    /(?:https?:\/\/|file:\/\/|data:(?:image|text|application)\/|javascript:|@import|(?:^|[\s.=:])@[^\s])/im.test(source)
  ) {
    throw new Error('Use self-contained D2 and bundled gnosis: icons; external resources are disabled.');
  }
  // D2's category fills (AA, AB) stay clear of the change hues (DESIGN.md "Change emphasis"): AB is cyan, not the
  // diff's added green.
  const palette = dark
    ? {
        N1: '#e2e2e5',
        N2: '#ababb1',
        N3: '#77849a',
        N4: '#47474c',
        N5: '#363638',
        N6: '#222225',
        N7: '#222225',
        B1: '#99bcff',
        B2: '#87afff',
        B3: '#7396d9',
        B4: '#424f6a',
        B5: '#24314b',
        B6: '#242f43',
        AA2: '#e0bfff',
        AA4: '#66517b',
        AA5: '#3e304b',
        AB4: '#4c6e7a',
        AB5: '#233a42',
      }
    : {
        N1: '#28282b',
        N2: '#54545c',
        N3: '#7b8698',
        N4: '#b8c2d2',
        N5: '#cacace',
        N6: '#f6f6f7',
        N7: '#ffffff',
        B1: '#214da9',
        B2: '#2755bb',
        B3: '#6c8bce',
        B4: '#87afff',
        B5: '#d8e3fc',
        B6: '#e4edff',
        AA2: '#62448a',
        AA4: '#bda6da',
        AA5: '#ede4f7',
        AB4: '#7fb2c4',
        AB5: '#e0eff5',
      };
  const theme = Object.entries(palette)
    .map(([name, value]) => `${name}: "${value}"`)
    .join('; ');
  return (
    resolveD2Icons(source, dark) +
    // Triple globs cross board boundaries. Double globs leave native steps at
    // D2's smaller default font, changing both text metrics and layout.
    `\n***.style.font-size: 24\n(*** -> ***)[*].style.font-size: 20\nvars: { d2-config: { theme-overrides: { ${theme} }; layout-engine: tala } }\n`
  );
}
