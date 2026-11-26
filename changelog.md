# Change Log

All notable changes to the "xs-vscode" extension will be documented in this file.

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
