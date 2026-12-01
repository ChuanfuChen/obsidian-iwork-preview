# Changelog

All notable changes to this plugin are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/), and the project adheres to [Semantic Versioning](https://semver.org/).

## [1.3.2] - 2026-12-01

### Fixed
- Removed the settings-tab heading that repeated the plugin name (community rule: the plugin name must not appear in settings headings).

## [1.3.1] - 2026-12-01

### Fixed
- Manifest description no longer contains the word "Obsidian" (community directory requirement).
- Removed `detachLeavesOfType` from `onunload`; detaching leaves there resets tabs the user has moved.
- Settings heading now uses `Setting().setHeading()` instead of a raw `<h2>`.

### Changed
- Dropped the noisy load-time console log; diagnostic command output is kept.
- Canvas creation now uses Obsidian's `createEl` helper instead of `document.createElement`.
- Removed the deprecated `setDynamicTooltip()` from sliders.

## [1.3.0] - 2026-12-01

### Added
- Up to 3× high-quality canvas resampling (long edge ≤ 3000 px) instead of direct CSS stretching.
- Luminance unsharp-mask sharpening with selectable strength (off / light / standard / strong).
- Auto-prefer a sidecar PDF next to the iWork file (`report.pages` ↔ `report.pdf`) for vector rendering.
- Diagnostic report lists every cover candidate with its pixel dimensions, chosen cover, vector PDF availability and media count.
- Status bar shows the real cover resolution and a notice when the source image is small.

### Changed
- Cover selection now picks the largest candidate by pixel area, instead of trusting `preview.jpg` first.
- Fit-to-window zoom is capped at 2× to avoid upscaling a small source into blur.

## [1.2.0] - 2026-11-15

### Added
- Canvas 2× resampling with mild contrast lift.
- Real cover resolution displayed in the status bar.

### Changed
- Cover candidates are measured and the largest one wins.

## [1.1.1] - 2026-11-15

### Fixed
- Per-extension registration so a conflict with another plugin no longer aborts enabling the whole plugin.
- Built-in diagnostics command prints plugin directory, core files and extension ownership.

### Added
- "Open iWork file…" command that opens files even when the extension mapping is occupied.

## [1.1.0] - 2026-11-15

### Added
- First release: cover preview, embedded-media panel and one-click export for `.pages`, `.numbers`, `.key`, `.keynote`.
