# Code Explorer

A VS Code extension that visualizes file dependencies and structure as an interactive graph.

## Features

- **File Graph Sidebar**: Interactive D3.js force-directed graph in the Explorer sidebar
- **Auto-updates**: Graph automatically updates when you switch files
- **Dependency visualization**: See what files your current file imports and what imports it
- **Click interactions**:
  - Single click to highlight connections
  - Double click to open file in editor
- **Drag & zoom**: Reposition nodes and zoom in/out

## Installation

1. Clone this repository
2. Run `npm install`
3. Press `F5` to open Extension Development Host

## Usage

1. Open the **File Graph** panel in the Explorer sidebar
2. Open any source file - the graph will show its dependencies
3. **Single click** a node to highlight its connections
4. **Double click** a node to open that file
5. **Drag** nodes to reposition them
6. **Scroll** to zoom in/out
7. Use the **refresh** button to rescan the workspace

## Graph Colors

| Color | Meaning |
|-------|---------|
| 🔵 Blue | Currently active file |
| 🟢 Green | Files imported by active file |
| 🟠 Orange | Files that import the active file |
| ⚫ Gray | Indirect dependencies (2nd level) |

## Supported Languages

TypeScript, JavaScript, Python, Go, Java, Rust, Vue, Svelte

## Development

```bash
# Install dependencies
npm install

# Compile
npm run compile

# Watch for changes
npm run watch
```

## License

MIT
