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

## Supported Languages

- TypeScript (`.ts`, `.tsx`)
- JavaScript (`.js`, `.jsx`)
- Python  
- Go  
- Java  
- Rust  
- Vue  
- Svelte  

The call graph supports Python, JavaScript (`.js`, `.jsx`, `.mjs`, `.cjs`), TypeScript (`.ts`, `.tsx`, `.mts`, `.cts`), Java, Rust and C/C++.

---

## Development

```bash
npm install
npm run compile   # TypeScript + copies the tree-sitter grammars into out/grammars
npm test          # unit tests (Node's built-in test runner)
```

---

## Why This Extension?

Most dependency tools show static graphs or require manual interaction. This extension stays aligned with your workflow by updating in real time and keeping navigation tightly integrated with your editor.

## License

MIT © [Harshit Bareja](https://harshitbareja.onrender.com/)
