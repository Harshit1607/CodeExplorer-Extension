# Changelog

## 0.3.0

### Added

- New languages: C# (`using`, namespaces), Kotlin (`import`, `package`), PHP (`use`, `require`/`include`) and Ruby (`require`, `require_relative`). Their files now appear in the graph and connect to each other.
- Full C and C++ support: more header and source extensions, and `#include` resolution relative to the including file, by path suffix, and for project headers included with `<...>`.
- Language styling in the graph: each node has a ring in its language's colour and a short language badge, and the legend lists the languages in the current graph.
- Call graph: a function-to-function graph built from parsed call sites (tree-sitter, bundled as WASM, runs locally) for Python, JavaScript, TypeScript/TSX, Java, Rust and C/C++.
  - Functions are qualified by class (`file::Class.method`) and calls resolve only within the same language family.
  - Shows a bounded neighbourhood of callers and callees with adjustable depth and size, function search, and click-to-open-source.
  - Commands: **Show Call Graph**, **Show Call Graph for Function at Cursor** (also in the editor context menu) and **Refresh Call Graph**.
  - Settings `codeExplorer.callGraph.maxFiles` and `codeExplorer.callGraph.maxFileSizeKB` bound the work on large workspaces; parse results are cached and only changed files are re-parsed.
- A unit test suite (`npm test`) that checks import extraction and resolution for every supported language, and call-graph extraction, qualification and queries, against small fixtures.

### Improved

- Import resolution is ported from the CodeExplorer web app and extended:
  - TypeScript / JavaScript: `tsconfig.json` and `jsconfig.json` `baseUrl` and `paths`, following `extends`; workspace packages from `package.json` workspaces, `pnpm-workspace.yaml` and `lerna.json`; TypeScript ESM `.js` specifiers.
  - Python: relative imports with dot levels, `src/` layouts, and `from pkg import module`.
  - Java: package-based class lookup, static and wildcard imports, and same-package references.
  - Go: module-aware imports from `go.mod`.
  - Rust: `mod` and `use` paths, and Cargo workspaces.
- Comments and string literals are ignored when extracting imports, and a byte-order mark no longer hides a file's first import.
- Python: consecutive `import` lines are no longer swallowed by the first one, so every imported module is detected.
