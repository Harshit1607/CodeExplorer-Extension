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

## Development

```bash
npm install
npm run compile   # build to out/
npm test          # compile and run unit tests with node --test
```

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

---

## Why This Extension?

Most dependency tools show static graphs or require manual interaction. This extension stays aligned with your workflow by updating in real time and keeping navigation tightly integrated with your editor.

## License

MIT © [Harshit Bareja](https://harshitbareja.onrender.com/)
