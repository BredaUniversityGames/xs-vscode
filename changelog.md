# Change Log

All notable changes to the "xs-vscode" extension will be documented in this file.

## [0.5.0] - 2026-12-01

### Changed
- Redesigned the animation and sprite editors on a shared, VS Code-native layout: toolbar, resizable side panels, inspector, status bar, and light/dark/high-contrast theming
- Sheet view pans and zooms smoothly (Ctrl/Cmd + wheel or pinch to zoom at the cursor, Space or middle-drag to pan, `0` fit, `1` 100%) with a pixel grid at high zoom and a checkerboard you can switch between theme, dark and light (`B`)
- Naming, renaming and deleting happen inline (F2, double-click, Del) instead of through modal prompts; undo with Ctrl/Cmd+Z
- Images load from `[game]/` paths relative to the folder with `project.json`, plain paths relative to the file, and reload when the image changes on disk
- Icons ship with the extension instead of loading from a CDN; the editors run under a strict Content Security Policy

### Added
- Sprite editor: list with thumbnails and filter, numeric X/Y/W/H fields (drag a label to adjust), snap-to-grid, handles on all edges, arrow-key nudging, duplicate, pixel position and colour readout, **Detect sprites** (one sprite per separate shape) and **Slice into grid**; "Fit to content" now ignores neighbours the rectangle only clips
- Animation editor: click, Ctrl/Cmd+click, Shift+click and drag to select cells; double-click or Enter appends them; drag selected cells straight into the timeline
- Animation editor timeline: drag to reorder, multi-select, Delete, Alt+←/→ to move frames, duplicate and reverse; the playing frame is highlighted on the sheet
- Animation editor preview: scrubber, onion skin, background and scale options; animated thumbnails in the animation list; frame-order badges on the sheet and warnings for frames outside the grid

## [0.4.1] - 2026-11-26

### Changed
- Activity Bar icon is now the xs logo's four half-discs, solid, without the square

## [0.4.0] - 2026-11-20

### Added
- Debug Wren scripts: breakpoints, stepping, call stack and variables. Starting a debug session runs the engine with `--debug-port`. "Run Without Debugging" and "Package & Run" keep running without the debugger.
- xs icon in the Activity Bar for xs projects, with a panel showing the project, its actions (run, debug, package, package & run) and the engine version
- `xs: debug game` command to start debugging without a launch.json

### Fixed
- The packaged extension now includes the webview UI toolkit, so the animation, sprite and tiles editors render their controls when installed from the VSIX

## [0.3.3] - 2026-07-08

### Fixed
- `xs.workingDirectory` is now applied reliably: run/package terminals are recreated when the configured working directory changes, instead of reusing a cached terminal with a stale working directory

### Changed
- Consistent lowercase "xs" naming across the extension (title, editors, terminals, messages)

## [0.3.2] - 2026-06-22

### Changed
- Works with the shipped (installer) xs engine

## [0.1.2] - 2025-12-08

### Added
- Linux support for the xs game engine

## [0.1.1] - 2025-12-03

### Added
- macOS support for the xs game engine

## [0.1.0] - 2025-11-11

### Added
- MIT license file (license.txt)

## [0.0.1] - 2025-11-11

### Added
- Initial release
- xs package viewer for .xs files
- xs animation editor for .xsanim files with timeline and grid view
- Commands: run engine, package game, package and run, show engine info
- Language support for .xs and .xsanim files
- Configuration settings for engine path and working directory
