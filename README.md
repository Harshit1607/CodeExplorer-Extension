# Codebase Explorer 

Visualize your project's architecture with a stunning, interactive dependency graph directly inside VS Code. Stop guessing how your files are connected and start seeing the big picture.

### Complex Relationship Mapping
![Complex File Graph](https://raw.githubusercontent.com/Harshit1607/Media/main/codebaseExplorer/demograph_1.png)

### Path Highlighting
![Dependency Path Highlighting](https://raw.githubusercontent.com/Harshit1607/Media/main/codebaseExplorer/demograph_2.png)

## Core Features

### Live Dependency Graph
An interactive D3.js force-directed graph integrated into the Explorer sidebar, giving you a clear visual map of your codebase.

### Real-time Updates
The graph updates automatically as you open or edit files, keeping everything in sync with your current context.

### Bi-directional Visualization
Understand both sides of your code relationships:
- What the current file imports
- What files depend on it

### Interactive Controls
- **Single click**: Highlight related dependencies
- **Double click**: Open the file instantly
- **Drag & zoom**: Navigate complex graphs with precision

### Full Screen Mode
Expand the graph into a dedicated editor tab for exploring large and complex projects.

### Call Graph
See which functions call which. The call graph parses your code locally with tree-sitter (no network, no server) and shows a bounded neighbourhood around one function: its callers to the left, its callees to the right, up to the depth you pick.

- **Function-level edges** from real call sites, not text matches
- **Class-qualified functions** (`file::Class.method`), so `User.save` and `Order.save` stay separate
- **Language-aware**: a Python call never resolves to a JavaScript function with the same name
- **Search** any function by name and re-centre the graph on it
- **Single click** a function to open its source, **double click** to centre the graph on it
- Tests, examples and docs are hidden by default (toggle **Tests & examples** to show them)

Open it with **Codebase Explorer: Show Call Graph** from the Command Palette or the File Graph title bar, or right-click inside a function and choose **Show Call Graph for Function at Cursor**.

Calls are resolved without type information: a call is linked to a same-file function first, then to functions in files the caller imports, and otherwise only when the name is unambiguous. Calls through variables of unknown type (`obj.save()`) can therefore be missed or, when only one function has that name, linked to it; common built-in method names (`get`, `push`, `append`, ...) on unknown receivers are not linked that way, so `dict.get(...)` does not become a call to your `Store.get`.

---

## Visual Guide

| Color | Meaning |
|-------|---------|
| 🔵 **Blue** | Currently active file |
| 🟢 **Green** | Direct dependencies (imported by active file) |
| 🟠 **Orange** | Dependents (files that import the active file) |
| ⚫ **Gray** | Indirect dependencies (2nd level) |

---

## Usage

1. Open the **File Graph** panel from the Explorer sidebar  
2. Select a source file to generate its dependency graph  
3. Click nodes to explore relationships  
4. Double-click nodes to navigate to files  
5. Use the refresh option to rescan your workspace  

### Call Graph

1. Place the cursor inside a function and run **Codebase Explorer: Show Call Graph for Function at Cursor** (or **Show Call Graph** to start from the most-called function)
2. Change **Depth** to see callers' callers and callees' callees, and **Max** to draw more or fewer functions
3. Click a function to open it, double click to centre on it, or search for another one
4. Run **Codebase Explorer: Refresh Call Graph** (or the panel's **Refresh** button) to rescan; saved changes are picked up automatically

The first build parses the workspace with progress shown (and can be cancelled); later builds re-parse only files that changed. Large workspaces stay responsive: the folders the File Graph skips (`node_modules`, `.git`, `dist`, `build`, `out`, `venv`, `target`, ...) are skipped, and two settings bound the work:

| Setting | Default | Meaning |
|---------|---------|---------|
| `codeExplorer.callGraph.maxFiles` | `5000` | Most files parsed. The file you open the graph from comes first, then product code before tests, examples and docs. |
| `codeExplorer.callGraph.maxFileSizeKB` | `1024` | Larger files are skipped. |

---

## Open in CodeExplorer

Run **CodeExplorer: Open in CodeExplorer** from the Command Palette, or click the external-link button in the **File Graph** view title bar, to analyze the current workspace's GitHub repository in the [CodeExplorer web app](https://code-explorer-rouge.vercel.app).

- The extension finds the repository's GitHub remote (`origin` first, then any other GitHub remote) using the built-in Git extension, falling back to the `git` CLI.
- SSH and HTTPS remotes (`git@github.com:owner/repo.git`, `ssh://…`, `https://github.com/owner/repo.git`) are normalized to `https://github.com/owner/repo`.
- The web app opens in your browser and the repository URL is copied to your clipboard; paste it into the repository field to start the analysis.
- In a multi-root workspace you are asked which folder to open.
- CodeExplorer analyzes public github.com repositories only; workspaces without a GitHub remote show an explanatory message.

### Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `codeExplorer.webAppUrl` | `https://code-explorer-rouge.vercel.app` | Base URL of the CodeExplorer web app (for example a self-hosted or local instance). |

---

## Supported Languages

| Language | Files | Dependencies detected |
|----------|-------|-----------------------|
| TypeScript / JavaScript | `.ts` `.tsx` `.mts` `.cts` `.js` `.jsx` `.mjs` `.cjs` | `import`, `export … from`, `import()`, `require()` |
| Vue / Svelte | `.vue` `.svelte` | script imports and `<script src>` |
| Python | `.py` `.pyi` | `import`, `from … import` (including relative imports) |
| Java | `.java` | `import`, `import static`, wildcard imports, same-package classes |
| Kotlin | `.kt` `.kts` | `import`, wildcard imports, same-package declarations |
| Go | `.go` | `import` of packages in your module, same-package declarations |
| Rust | `.rs` | `mod`, `use`, `extern crate` |
| C / C++ | `.c` `.h` `.cc` `.cpp` `.cxx` `.hpp` `.hh` `.hxx` `.ipp` `.inl` | `#include "…"`, and `#include <…>` when it names a project header |
| C# | `.cs` | `using`, `using static`, `using` aliases, `global using`, same-namespace types |
| PHP | `.php` | `use` (including group and function imports), `require` / `include` |
| Ruby | `.rb` | `require_relative`, `require`, `load`, `autoload` |

Each node has an outer ring in its language's colour and a short language badge. When the graph contains more than one language, the legend shows which colour belongs to which language.

The call graph supports Python, JavaScript (`.js`, `.jsx`, `.mjs`, `.cjs`), TypeScript (`.ts`, `.tsx`, `.mts`, `.cts`), Java, Rust and C/C++.

## How Imports Are Resolved

The extension scans the workspace and links each import to a file in the workspace. Anything it cannot place in the workspace, such as npm packages, the standard library or system headers, is treated as external and not drawn.

- **TypeScript / JavaScript**: relative paths with extension and `index` probing, including TypeScript ESM imports written as `./x.js` that point at `x.ts`. Also uses `baseUrl` and `paths` from `tsconfig.json` and `jsconfig.json`, following `extends` chains; the nearest config to each file wins. Workspace packages are linked by name, using `exports`, `source`, `main` or `module` with a fallback to `src/`; workspaces are read from `package.json`, `pnpm-workspace.yaml` or `lerna.json`. The `@/` and `~/` aliases map to `src/`.
- **Python**: absolute imports resolve like `sys.path`: first against the importing script's directory (the folder above its outermost package), then from the workspace root, any `src/` folder and any folder with a `pyproject.toml`, `setup.py` or `setup.cfg`. A nested file that merely shares a standard-library name, such as `utils/json.py`, does not capture `import json`. Relative imports (`from ..core import x`) honour their dot level, and `from pkg import module` links to the submodule.
- **Java / Kotlin**: classes are found by their declared `package`, not by folder. Static and wildcard imports resolve to the files that declare what is used, and references to classes in the same package need no import. Java and Kotlin can import each other, including Kotlin top-level functions.
- **Go**: imports under a `go.mod` module path resolve to the package directory, narrowed to the files that declare the symbols you use (`store.Open`). Files in the same package are linked through the declarations they share.
- **Rust**: `mod foo;` resolves to `foo.rs` or `foo/mod.rs`. `use crate::`, `self::` and `super::` paths are followed, and so are other crates in a Cargo workspace, matched by package or `[lib]` name. Custom `[[bin]]` and `[lib]` paths are respected.
- **C / C++**: quoted includes are looked up next to the including file first, then by path suffix anywhere in the project. Angle-bracket includes only link when they clearly name a project header, such as `<fmt/core.h>`.
- **C#**: `using` namespaces link only to the files that declare the types you reference. `using static`, aliases and project-wide `global using` are included, as are types from the file's own and enclosing namespaces.
- **PHP**: `use` statements resolve through declared namespaces, `composer.json` PSR-4 autoload mappings, or a case-insensitive path match (so `App\Models\User` finds `app/Models/User.php`). `require` and `include` resolve against the file's directory, including `__DIR__ . '/x.php'`.
- **Ruby**: `require_relative` resolves against the file's directory. `require` resolves project files from the workspace root or a gem-style `lib/` directory.

Folders such as `node_modules`, `vendor`, `dist`, `build`, `out`, `target`, `obj` and virtual environments are skipped.

---

## Development

```bash
npm install
npm run compile   # TypeScript + copies the tree-sitter grammars into out/grammars
npm test          # compile, then run the unit tests with Node's built-in test runner
```

The tests in `src/test/` write small fixture workspaces to a temporary directory and check import extraction and resolution for every language; the tests in `src/test/callgraph/` check call extraction, class qualification and neighbourhood queries for every call-graph language.

---

## Why This Extension?

Most dependency tools show static graphs or require manual interaction. This extension stays aligned with your workflow by updating in real time and keeping navigation tightly integrated with your editor.

## License

MIT © [Harshit Bareja](https://harshitbareja.onrender.com/)
