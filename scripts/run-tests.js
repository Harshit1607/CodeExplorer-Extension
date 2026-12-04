// Runs the compiled unit tests (out/test/**/*.test.js) with Node's built-in test runner.
// Lists the files explicitly: `node --test <dir>` and glob arguments differ across Node versions.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const testRoot = path.join(__dirname, '..', 'out', 'test');

function findTests(dir) {
    if (!fs.existsSync(dir)) {
        return [];
    }
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            return findTests(full);
        }
        return entry.name.endsWith('.test.js') ? [full] : [];
    });
}

const files = findTests(testRoot).sort();
if (files.length === 0) {
    console.error(`run-tests: no tests found under ${testRoot} (run npm run compile first)`);
    process.exit(1);
}
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(result.status === null ? 1 : result.status);
