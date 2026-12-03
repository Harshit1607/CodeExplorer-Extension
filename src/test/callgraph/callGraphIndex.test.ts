import { strict as assert } from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { after, before, describe, it } from 'node:test';
import { CallGraphIndex } from '../../callgraph/callGraphIndex';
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

    it('uses the import resolver to prefer imported functions', async () => {
        write('src/other.py', 'def helper():\n    pass\n');
        try {
            const resolver = async () => new Map([['src/app.py', ['src/other.py']]]);
            const { query } = await new CallGraphIndex(undefined, resolver).build({ root });
            assert.deepEqual(query.graph.get('src/app.py::main')!.calls, ['src/other.py::helper']);
        } finally {
            fs.rmSync(path.join(root, 'src', 'other.py'));
        }
    });

    it('resolves imports again only when the parsed files changed', async () => {
        let calls = 0;
        const resolver = async () => {
            calls++;
            return new Map<string, string[]>();
        };
        const index = new CallGraphIndex(undefined, resolver);
        await index.build({ root });
        await index.build({ root });
        assert.equal(calls, 1);

        await index.build({ root, maxFiles: 1 });
        assert.equal(calls, 2);

        await index.build({ root });
        assert.equal(calls, 3);
        await index.build({ root });
        assert.equal(calls, 3);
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
