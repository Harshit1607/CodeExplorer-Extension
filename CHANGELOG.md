# Changelog

## 0.3.0

### Added

- New languages: C# (`using`, namespaces), Kotlin (`import`, `package`), PHP (`use`, `require`/`include`) and Ruby (`require`, `require_relative`). Their files now appear in the graph and connect to each other.
- Full C and C++ support: more header and source extensions, and `#include` resolution relative to the including file, by path suffix, and for project headers included with `<...>`.
- Language styling in the graph: each node has a ring in its language's colour and a short language badge, and the legend lists the languages in the current graph.
- A unit test suite (`npm test`) that checks import extraction and resolution for every supported language against small fixture workspaces.

### Improved

- Import resolution is ported from the CodeExplorer web app and extended:
  - TypeScript / JavaScript: `tsconfig.json` and `jsconfig.json` `baseUrl` and `paths`, following `extends`; workspace packages from `package.json` workspaces, `pnpm-workspace.yaml` and `lerna.json`; TypeScript ESM `.js` specifiers.
  - Python: relative imports with dot levels, `src/` layouts, and `from pkg import module`.
  - Java: package-based class lookup, static and wildcard imports, and same-package references.
  - Go: module-aware imports from `go.mod`.
  - Rust: `mod` and `use` paths, and Cargo workspaces.
- Comments and string literals are ignored when extracting imports, and a byte-order mark no longer hides a file's first import.
- Python: consecutive `import` lines are no longer swallowed by the first one, so every imported module is detected.
