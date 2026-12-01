# README screenshots

The README's other screenshots come from `site/public/docs/screenshots`, which the Docs screenshots workflow regenerates. These two pairs are captured by hand, so recapture them when the screen changes:

- `explanation-{light,dark}.webp`: the workbench fixture at `tests/fixtures/workbench.html?pr-summary` (add `&theme=dark` for dark), Saved reviews › "Keep command processing responsive under load" › Explanation, window 1600×960 at 2x.
- `guided-session-{light,dark}.webp`: the fixture at `?overview&session`, open **Triage** in the sidebar, same window. The current pair still shows the guided session before it became Triage: recapture it.

Serve the fixture with `npx vite --config vite.renderer.config.ts`, and save WebP at quality 86.
