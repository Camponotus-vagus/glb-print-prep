# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org).

## [Unreleased]

## [1.0.2] - 2026-12-08

### Fixed
- When the engine crashes (for example when it runs out of memory), the file card now shows an error with
  the signal number instead of "Cancelled".
- Stopping a job after its output was already written (during the preview step) no longer leaves that file
  next to the source while the card says "no file written": the file is moved to the Trash and the card
  says so.

## [1.0.1] - 2026-12-08

### Fixed
- Opening the Log no longer jumps at the end of the animation: the file list now narrows smoothly instead
  of sliding off the left edge and being re-laid out on the last frame.
- Repair of rigged (skinned) models: joint indices stay integers, as glTF requires. Before, every skinned
  model failed the Khronos validator with "unexpected error: undefined".
- Optimization of models with RGBA vertex colours, and of vertex colours that simplification pushed
  slightly outside the 0 to 1 range; both failed the Khronos validator.
- With "Move originals to the Trash" off, "Keep only optimized versions" no longer moves an original that
  needed no repair to the Trash.

### Changed
- When the validator rejects an optimized file, the message lists the first errors.

## [1.0.0] - 2026-09-27

First public release.

### Added
- Repair of GLB files compressed with meshopt, mesh quantization or Draco into standard GLB, verified by
  five independent tests before the original is moved to the Trash (always restorable).
- Print optimization: adaptive triangle reduction within a measured tolerance in millimetres
  (symmetric Hausdorff distance), derived from nozzle diameter and layer height, with automatic detection of
  the round base for real-world scale, fin removal and protection against non-manifold pinches.
- Native macOS app (SwiftUI, RealityKit, Liquid Glass): drag & drop of files and folders, parallel batch
  processing on Apple Silicon, live progress with ETA and CPU/RAM heartbeat, 3D thumbnails and viewer,
  "keep only optimized versions" mode, Settings for printer profile and detail level. Node.js is bundled.
- Cross-platform command-line interface (`glb-print-prep`) with `--optimize`, `--detail`, `--nozzle`,
  `--layer`, `--tolerance`, `--base`, `--cap`, `--target`, `--json` and `--preview-dir`.
- Support links for GitHub Sponsors and Ko-fi in the Help menu and Settings.
- Tests (engine: `node:test`; app core: Swift Testing), Biome, SwiftLint, swift-format and CI on
  macOS, Linux and Windows.

[Unreleased]: https://github.com/Camponotus-vagus/glb-print-prep/compare/v1.0.2...HEAD
[1.0.2]: https://github.com/Camponotus-vagus/glb-print-prep/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/Camponotus-vagus/glb-print-prep/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/Camponotus-vagus/glb-print-prep/releases/tag/v1.0.0
