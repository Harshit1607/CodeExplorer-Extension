# Codebase Explorer 🚀

[![Icon](https://raw.githubusercontent.com/Harshit1607/CodeExplorer-Extension/main/media/icon.png)](https://marketplace.visualstudio.com/items?itemName=HarshitBareja.code-explorer)

Visualize your project's architecture with a stunning, interactive dependency graph directly inside VS Code. Stop guessing how your files are connected and start seeing the big picture.

### 📊 Complex Relationship Mapping
![Complex File Graph](https://raw.githubusercontent.com/Harshit1607/CodeExplorer-Extension/main/media/demograph_1.png)

### 🎯 Path Highlighting
![Dependency Path Highlighting](https://raw.githubusercontent.com/Harshit1607/CodeExplorer-Extension/main/media/demograph_2.png)

## ✨ Core Features

- **📊 Live Dependency Graph**: An interactive D3.js force-directed graph that lives in your Explorer sidebar.
- **⚡ Real-time Updates**: The graph automatically shifts focus as you open and edit different files.
- **🔍 Bi-directional Visualization**: See everything your current file imports, and every file that imports it.
- **🖱️ Rich Interactions**:
  - **Single Click**: Highlight the local dependency network.
  - **Double Click**: Jump directly into the file in your editor.
  - **Drag & Zoom**: Total control over your layout—zoom out for the macro view or in for the details.
- **🚀 Full Screen Mode**: Open the graph in a full editor tab for an immersive exploration of complex structures.

## 🌈 Visual Guide

| Color | Meaning |
|-------|---------|
| 🔵 **Blue** | Currently active file |
| 🟢 **Green** | Direct dependencies (imported by active file) |
| 🟠 **Orange** | Dependents (files that import the active file) |
| ⚫ **Gray** | Indirect dependencies (2nd level) |

## 🛠 Usage

1. Open the **File Graph** panel in the Explorer sidebar.
2. Select any source file—the graph will instantly map its connections.
3. Click nodes to see their immediate family of dependencies.
4. Double-click to navigate your codebase visually.
5. Use the **refresh** icon in the title bar to rescan your workspace.

## 🌎 Supported Languages

Out of the box support for:
- TypeScript (`.ts`, `.tsx`)
- JavaScript (`.js`, `.jsx`)
- Python
- Go
- Java
- Rust
- Vue & Svelte


## 📜 License

MIT © [Harshit Bareja](https://harshitbareja.onrender.com/)
