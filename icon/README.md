# Gnosis · Brackets

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="logos/dark/gnosis-horizontal-dark.svg">
  <img src="logos/light/gnosis-horizontal-light.svg" alt="Gnosis" width="290">
</picture>

The eye is a pair of opposing brackets around a circular pupil. The lettering is outlined, so the artwork needs no fonts. The mark uses Ink's neutral foregrounds from [src/tokens.css](../src/tokens.css). Blue remains available for interactive controls.

## Pick an asset

| Use                      | Files                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Website or documentation | [Horizontal logo](logos/light/gnosis-horizontal-light.svg), [dark background](logos/dark/gnosis-horizontal-dark.svg), [standalone mark](brand/mark.svg)       |
| Design, slides and print | [Logos](logos/) in four arrangements and four colors, each as SVG, transparent PNG, PDF and EPS                                                               |
| Social                   | [Avatars and link preview](social/)                                                                                                                           |
| macOS                    | [Icon Composer artwork](macos/Gnosis.icon/), [ICNS](macos/AppIcon.icns), [iconset](macos/Gnosis.iconset/), [menu bar templates with and without a dot](tray/) |
| Windows                  | [Multi-size ICO](windows/Gnosis.ico) for the application and installer, [MSIX tiles](windows/MSIX/) for a graphite background                                 |
| Linux                    | [Launcher](linux/gnosis.png) and [hicolor sizes](linux/hicolor/)                                                                                              |
| iOS and iPadOS           | [AppIcon.appiconset](ios/AppIcon.appiconset/) for an Xcode asset catalog                                                                                      |
| Android                  | [Adaptive, monochrome and legacy launcher resources](android/res/) and [store art](android/play_store_512.png)                                                |
| Browser                  | [Favicon, Apple touch and maskable icons](web/) with [head tags](web/README.txt), [extension icons](extensions/)                                              |

Use **light** on pale backgrounds and **dark** on dark surfaces. The mark and lettering are ink (`#131316`) in light mode and chalk (`#F6F6F7`) in dark mode. Launcher icons use a white eye on graphite (`#222225`). The dark macOS appearance uses chalk on ink. Use white or black for one-color applications. Keep the mark's proportions and leave at least one pupil radius of clear space around it in compositions. For small icons, use the platform artwork with its own inset.

## Motion

[Watch the reel](motion/preview.mp4) · [GIF preview](motion/preview.gif) · [Transparent ProRes 4444 files](motion/prores/)

| SVG                                   | Timing            | Use                                                          |
| ------------------------------------- | ----------------- | ------------------------------------------------------------ |
| [Intro](motion/intro-light.svg)       | 2.4 s, plays once | Brackets open and move left as the wordmark appears          |
| [Focus](motion/focus-dark.svg)        | 3.2 s, loops      | The pupil looks across the frame and blinks                  |
| [Assemble](motion/assemble-white.svg) | 1.6 s, plays once | The mark settles into place for a corner graphic or end card |

Each clip has light, dark and white variants. Use an SVG as an image for a transparent background and a static fallback when the viewer prefers reduced motion. Import the matching MOV in an editor that supports straight alpha. The clips are 30 fps. Intro is 2304 × 720, and the mark clips are 1080 × 1080. The product uses the static artwork.

Git LFS stores the nine MOVs and the two native Mac preview PNGs. If you have pointer files, run `git lfs pull --include="icon/**"` from the repository root.

## Regenerate

Edit the [mark](brand/mark.svg) and [outlined lettering](brand/wordmark.svg). The motion script uses the circle as the pupil and one path per letter. The palette lives in [art.mjs](scripts/art.mjs). Keep the SVG masters, [Icon Composer appearances](macos/Gnosis.icon/icon.json) and [reel backgrounds](scripts/preview.sh) in sync with it.

Run these commands from the repository root. Generation uses Node and librsvg's `rsvg-convert`. The checked-in files work without regenerating them.

```sh
node icon/scripts/icons.mjs --mac
node icon/scripts/export.mjs
node icon/scripts/motion.mjs --video
sh icon/scripts/preview.sh
```

- Omit `--mac` outside macOS. With Xcode 26, this option exports both appearances and builds all ten ICNS representations. Set `ICON_COMPOSER_TOOL` if Xcode lives elsewhere.
- The icon script also updates the web and extension copies. To refresh the social card, follow [the template instructions](../site/scripts/og-card.html) before running the export script.
- Omit `--video` for SVG only. Video and preview rendering use FFmpeg. The final command creates the MP4 and GIF from the MOVs.
