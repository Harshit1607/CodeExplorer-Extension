import { strict as assert } from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { after, before, describe, it } from 'node:test';
import { CallGraphIndex, ImportResolver } from '../../callgraph/callGraphIndex';
import { fileGraphImports } from '../../callgraph/fileGraphImports';
import { classifyPath, languageFamily } from '../../callgraph/languages';

describe('CallGraphIndex', () => {
    let root: string;

    const write = (rel: string, content: string) => {
        const full = path.join(root, ...rel.split('/'));
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
    };

    before(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'cex-callgraph-'));
        write('src/app.py', 'from .util import helper\n\ndef main():\n    helper()\n');
        write('src/util.py', 'def helper():\n    pass\n');
        write('src/web/index.ts', 'export function render() { format(); }\nfunction format() {}\n');
        write('tests/test_app.py', 'def test_main():\n    main()\n');
        write('node_modules/lib/index.js', 'function vendored() {}\n');
        write('build/out.js', 'function built() {}\n');
        write('README.md', '# not code\n');
    });

    after(() => fs.rmSync(root, { recursive: true, force: true }));

    it('parses supported files, skipping ignored directories', async () => {
        const index = new CallGraphIndex();
        const { query, stats } = await index.build({ root });
        assert.deepEqual([...query.graph.keys()].sort(), [
            'src/app.py::main',
            'src/util.py::helper',
            'src/web/index.ts::format',
            'src/web/index.ts::render',
            'tests/test_app.py::test_main',
        ]);
        assert.equal(stats.candidateFiles, 4);
        assert.equal(stats.capped, false);
        assert.deepEqual(query.graph.get('src/app.py::main')!.calls, ['src/util.py::helper']);
    });

    it('reuses cached parses and re-parses only changed files', async () => {
        const index = new CallGraphIndex();
        await index.build({ root });
        const again = await index.build({ root });
        assert.equal(again.stats.reparsedFiles, 0);

        write('src/util.py', 'def helper():\n    pass\n\ndef extra():\n    helper()\n');
        const future = new Date(Date.now() + 5000);
        fs.utimesSync(path.join(root, 'src', 'util.py'), future, future);
        const changed = await index.build({ root });
        assert.equal(changed.stats.reparsedFiles, 1);
        assert.deepEqual(changed.query.graph.get('src/util.py::extra')!.calls, ['src/util.py::helper']);
    });

    it('caps the number of files, taking priority files and product code first', async () => {
        const index = new CallGraphIndex();
        const capped = await index.build({ root, maxFiles: 1, priorityFiles: ['tests/test_app.py'] });
        assert.equal(capped.stats.capped, true);
        assert.equal(capped.stats.parsedFiles, 1);
        assert.deepEqual([...capped.query.graph.keys()], ['tests/test_app.py::test_main']);
        assert.deepEqual([...capped.files], ['tests/test_app.py']);

        const ignored = await index.build({ root, maxFiles: 1, priorityFiles: ['build/out.js'] });
        assert.equal(ignored.files.has('build/out.js'), false);

        const primaryFirst = await index.build({ root, maxFiles: 3 });
        assert.ok([...primaryFirst.query.graph.values()].every(n => n.category === 'primary'));
    });

    it('skips files over the size limit', async () => {
        write('src/big.py', `def big():\n    pass\n${'# padding\n'.repeat(200)}`);
        try {
            const { query, stats } = await new CallGraphIndex().build({ root, maxFileBytes: 1000 });
            assert.equal(stats.skippedLarge, 1);
            assert.equal(query.graph.has('src/big.py::big'), false);
        } finally {
            fs.rmSync(path.join(root, 'src', 'big.py'));
        }
    });

    /** Resolves `from .name import ...` to a sibling `name.py`, counting the work it does. */
    function countingResolver() {
        const counts = { extract: 0, against: 0, resolve: 0 };
        let configs: readonly string[] = [];
        const resolver: ImportResolver<string[]> = {
            isConfigFile: name => name === 'pyproject.toml',
            extract(_rel, content) {
                counts.extract++;
                return [...content.matchAll(/^from \.(\w+) import/gm)].map(m => m[1]);
            },
            against(_root, files, configFiles) {
                counts.against++;
                configs = configFiles;
                return rel => {
                    counts.resolve++;
                    const dir = path.posix.dirname(rel);
                    return (files.get(rel) ?? []).map(s => path.posix.join(dir, `${s}.py`)).filter(f => files.has(f));
                };
            },
        };
        return { counts, resolver, configs: () => configs };
    }

    it('uses the import resolver to prefer imported functions', async () => {
        write('src/other.py', 'def helper():\n    pass\n');
        try {
            const { resolver } = countingResolver();
            const { query } = await new CallGraphIndex(undefined, resolver).build({ root });
            assert.deepEqual(query.graph.get('src/app.py::main')!.calls, ['src/util.py::helper']);
        } finally {
            fs.rmSync(path.join(root, 'src', 'other.py'));
        }
    });

    it('re-resolves only a changed file when its imports are unchanged, and every file otherwise', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cex-imports-'));
        const put = (name: string, content: string, mtime = Date.now()) => {
            fs.writeFileSync(path.join(dir, name), content);
            const when = new Date(mtime);
            fs.utimesSync(path.join(dir, name), when, when);
        };
        try {
            put('a.py', 'from .b import f\n\ndef main():\n    f()\n');
            put('b.py', 'def f():\n    pass\n');
            put('c.py', 'def f():\n    pass\n');
            const { counts, resolver, configs } = countingResolver();
            const index = new CallGraphIndex(undefined, resolver);
            const first = await index.build({ root: dir });
            assert.deepEqual(first.query.graph.get('a.py::main')!.calls, ['b.py::f']);
            assert.deepEqual(counts, { extract: 3, against: 1, resolve: 3 });

            await index.build({ root: dir });
            assert.deepEqual(counts, { extract: 3, against: 1, resolve: 3 });

            // A body edit keeps the resolver and re-resolves only the edited file.
            put('b.py', 'def f():\n    return 1\n', Date.now() + 5000);
            await index.build({ root: dir });
            assert.deepEqual(counts, { extract: 4, against: 1, resolve: 4 });

            // Changed imports make a new resolver, since one file's facts can affect another's.
            put('a.py', 'from .c import f\n\ndef main():\n    f()\n', Date.now() + 10000);
            const changed = await index.build({ root: dir });
            assert.deepEqual(changed.query.graph.get('a.py::main')!.calls, ['c.py::f']);
            assert.deepEqual(counts, { extract: 5, against: 2, resolve: 7 });

            put('d.py', 'def g():\n    pass\n');
            await index.build({ root: dir });
            assert.deepEqual(counts, { extract: 6, against: 3, resolve: 11 });

            put('pyproject.toml', '[project]\nname = "x"\n');
            await index.build({ root: dir });
            assert.deepEqual(counts, { extract: 6, against: 4, resolve: 15 });
            assert.deepEqual(configs(), ['pyproject.toml']);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('resolves imports with the file graph\'s resolver, including same-package Java classes', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cex-filegraph-imports-'));
        const put = (rel: string, content: string) => {
            fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
            fs.writeFileSync(path.join(dir, rel), content);
        };
        try {
            // Two Helper.format methods: the call resolves to the one in Main's own package,
            // which needs no import and is only found through the other file's declared package.
            put('src/com/app/Main.java', 'package com.app;\nclass Main {\n  void run() { Helper.format(); }\n}\n');
            put('src/com/app/Helper.java', 'package com.app;\nclass Helper {\n  static void format() {}\n}\n');
            put('src/com/other/Helper.java', 'package com.other;\nclass Helper {\n  static void format() {}\n}\n');
            put('web/app.ts', "import { helper } from '@/util';\nexport function main() { helper(); }\n");
            put('web/src/util.ts', 'export function helper() {}\n');
            put('web/lib/util.ts', 'export function helper() {}\n');
            put('web/tsconfig.json', '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }\n');
            const { query } = await new CallGraphIndex(undefined, fileGraphImports).build({ root: dir });
            assert.deepEqual(query.graph.get('src/com/app/Main.java::Main.run')!.calls,
                ['src/com/app/Helper.java::Helper.format']);
            assert.deepEqual(query.graph.get('web/app.ts::main')!.calls, ['web/src/util.ts::helper']);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('languages', () => {
    it('classifies paths', () => {
        assert.equal(classifyPath('src/app.py'), 'primary');
        assert.equal(classifyPath('tests/unit/a.py'), 'test');
        assert.equal(classifyPath('src/app.test.ts'), 'test');
        assert.equal(classifyPath('src/FooTest.java'), 'test');
        assert.equal(classifyPath('examples/demo/main.rs'), 'example');
        assert.equal(classifyPath('docs/conf.py'), 'docs');
        assert.equal(classifyPath('src/api.generated.ts'), 'generated');
    });

    it('groups extensions into language families', () => {
        assert.equal(languageFamily('a.tsx'), languageFamily('b.js'));
        assert.notEqual(languageFamily('a.py'), languageFamily('b.js'));
        assert.equal(languageFamily('a.h'), 'cpp');
        assert.equal(languageFamily('C:\\work\\a.java'), 'jvm');
    });
});
