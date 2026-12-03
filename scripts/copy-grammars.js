// Copies the tree-sitter grammar WASM files used by the call graph from their npm packages
// into out/grammars, which is shipped with the extension (node_modules is not).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dest = path.join(root, 'out', 'grammars');

const GRAMMARS = [
    ['tree-sitter-python', 'tree-sitter-python.wasm'],
    ['tree-sitter-javascript', 'tree-sitter-javascript.wasm'],
    ['tree-sitter-typescript', 'tree-sitter-typescript.wasm'],
    ['tree-sitter-typescript', 'tree-sitter-tsx.wasm'],
    ['tree-sitter-java', 'tree-sitter-java.wasm'],
    ['tree-sitter-rust', 'tree-sitter-rust.wasm'],
    ['tree-sitter-cpp', 'tree-sitter-cpp.wasm'],
];

fs.mkdirSync(dest, { recursive: true });
for (const [pkg, file] of GRAMMARS) {
    const pkgDir = path.dirname(require.resolve(`${pkg}/package.json`, { paths: [root] }));
    const src = path.join(pkgDir, file);
    if (!fs.existsSync(src)) {
        console.error(`copy-grammars: ${src} not found (is ${pkg} installed?)`);
        process.exit(1);
    }
    fs.copyFileSync(src, path.join(dest, file));
}
console.log(`copy-grammars: ${GRAMMARS.length} grammars -> ${path.relative(root, dest)}`);
