# Changelog

## Unreleased

### Added
- Call graph: a function-to-function graph built from parsed call sites (tree-sitter, bundled as WASM, runs locally) for Python, JavaScript, TypeScript/TSX, Java, Rust and C/C++.
  - Functions are qualified by class (`file::Class.method`) and calls resolve only within the same language family.
  - Shows a bounded neighbourhood of callers and callees with adjustable depth and size, function search, and click-to-open-source.
  - Commands: **Show Call Graph**, **Show Call Graph for Function at Cursor** (also in the editor context menu) and **Refresh Call Graph**.
  - Settings `codeExplorer.callGraph.maxFiles` and `codeExplorer.callGraph.maxFileSizeKB` bound the work on large workspaces; parse results are cached and only changed files are re-parsed.
