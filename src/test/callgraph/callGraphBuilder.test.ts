import { strict as assert } from 'assert';
import { after, describe, it } from 'node:test';
import { buildCallGraph, CallGraph } from '../../callgraph/callGraphBuilder';
import { ParsedSource } from '../../callgraph/extractors';
import { SourceParser } from '../../callgraph/sourceParser';

const parser = new SourceParser();
after(() => parser.dispose());

/** Parse `{path: source}` fixtures and build their call graph. */
async function graphOf(
    sources: Record<string, string>,
    imports: Record<string, string[]> = {},
): Promise<CallGraph> {
    const files = new Map<string, ParsedSource>();
    for (const [file, source] of Object.entries(sources)) {
        const parsed = await parser.parse(file, source);
        assert.ok(parsed, `${file} should parse`);
        files.set(file, parsed);
    }
    return buildCallGraph(files, new Map(Object.entries(imports)));
}

function callsOf(graph: CallGraph, id: string): string[] {
    const node = graph.get(id);
    assert.ok(node, `${id} not in graph: ${[...graph.keys()].join(', ')}`);
    return [...node.calls].sort();
}

describe('buildCallGraph', () => {
    it('keeps same-named methods of different classes apart and resolves self calls to the own class', async () => {
        const graph = await graphOf({
            'app/models.py': [
                'class User:',
                '    def save(self):',
                '        self.validate()',
                '    def validate(self):',
                '        pass',
                'class Order:',
                '    def save(self):',
                '        self.validate()',
                '    def validate(self):',
                '        pass',
            ].join('\n'),
        });
        assert.ok(graph.has('app/models.py::User.save'));
        assert.ok(graph.has('app/models.py::Order.save'));
        assert.deepEqual(callsOf(graph, 'app/models.py::User.save'), ['app/models.py::User.validate']);
        assert.deepEqual(callsOf(graph, 'app/models.py::Order.save'), ['app/models.py::Order.validate']);
        assert.deepEqual(graph.get('app/models.py::User.validate')!.calledBy, ['app/models.py::User.save']);
    });

    it('keeps nested functions of same-named methods in different classes apart', async () => {
        const graph = await graphOf({
            'app/models.py': [
                'class User:',
                '    def save(self):',
                '        def _do():',
                '            audit()',
                '        _do()',
                'class Order:',
                '    def save(self):',
                '        def _do():',
                '            notify()',
                '        _do()',
                'def audit():',
                '    pass',
                'def notify():',
                '    pass',
            ].join('\n'),
        });
        assert.deepEqual(callsOf(graph, 'app/models.py::User.save._do'), ['app/models.py::audit']);
        assert.deepEqual(callsOf(graph, 'app/models.py::User.save'), ['app/models.py::User.save._do']);
        assert.deepEqual(callsOf(graph, 'app/models.py::Order.save'), ['app/models.py::Order.save._do']);
        assert.deepEqual(callsOf(graph, 'app/models.py::Order.save._do'), ['app/models.py::notify']);
    });

    it('resolves self / this calls in closures inside methods to the enclosing class', async () => {
        const graph = await graphOf({
            'src/models.ts': [
                'class User {',
                '    save() { const done = () => this.validate(); done(); }',
                '    validate() {}',
                '}',
                'class Order {',
                '    validate() {}',
                '}',
            ].join('\n'),
            'app/models.py': [
                'class User:',
                '    def save(self):',
                '        def _do():',
                '            self.validate()',
                '        _do()',
                '    def validate(self):',
                '        pass',
                'class Order:',
                '    def validate(self):',
                '        pass',
            ].join('\n'),
        });
        assert.deepEqual(callsOf(graph, 'src/models.ts::User.save.done'), ['src/models.ts::User.validate']);
        assert.deepEqual(callsOf(graph, 'app/models.py::User.save._do'), ['app/models.py::User.validate']);
    });

    it('never resolves a call across language families', async () => {
        const graph = await graphOf({
            'server/api.py': 'def handler():\n    return format_name()\n',
            'client/format.ts': 'export function format_name() { return ""; }\nexport function render() { format_name(); }\n',
        });
        assert.deepEqual(callsOf(graph, 'server/api.py::handler'), []);
        assert.deepEqual(callsOf(graph, 'client/format.ts::render'), ['client/format.ts::format_name']);
        assert.equal(graph.get('client/format.ts::format_name')!.language, 'TypeScript');
    });

    it('prefers a same-file function, then functions in imported files', async () => {
        const sources = {
            'src/a.js': 'function run() { util(); }\n',
            'src/b.js': 'function util() {}\n',
            'src/c.js': 'function util() {}\n',
            'src/d.js': 'function util() {}\nfunction go() { util(); }\n',
        };
        const graph = await graphOf(sources, { 'src/a.js': ['src/c.js'] });
        assert.deepEqual(callsOf(graph, 'src/a.js::run'), ['src/c.js::util']);
        assert.deepEqual(callsOf(graph, 'src/d.js::go'), ['src/d.js::util']);
    });

    it('follows imports through barrel files', async () => {
        const graph = await graphOf({
            'pkg/app.py': 'def main():\n    helper()\n',
            'pkg/lib/__init__.py': '',
            'pkg/lib/tools.py': 'def helper():\n    pass\n',
            'pkg/other.py': 'def helper():\n    pass\n',
        }, {
            'pkg/app.py': ['pkg/lib/__init__.py'],
            'pkg/lib/__init__.py': ['pkg/lib/tools.py'],
        });
        assert.deepEqual(callsOf(graph, 'pkg/app.py::main'), ['pkg/lib/tools.py::helper']);
    });

    it('links an unimported name only when it is unambiguous', async () => {
        const graph = await graphOf({
            'a.py': 'def main():\n    obj.save()\n    unique()\n',
            'b.py': 'class B:\n    def save(self): pass\n',
            'c.py': 'class C:\n    def save(self): pass\n',
            'd.py': 'def unique():\n    pass\n',
        });
        // `obj.save()` could be B.save or C.save: no edge rather than a guess.
        assert.deepEqual(callsOf(graph, 'a.py::main'), ['d.py::unique']);
    });

    it('does not link built-in container methods on unknown receivers to a same-named workspace method', async () => {
        const graph = await graphOf({
            'a.py': 'def main(meta, repo):\n    meta.get("k")\n    repo.find_user(1)\n',
            'store.py': 'class Store:\n    def get(self, key): pass\n    def find_user(self, uid): pass\n',
        });
        assert.deepEqual(callsOf(graph, 'a.py::main'), ['store.py::Store.find_user']);
        // ... but an imported file's method still resolves.
        const imported = await graphOf({
            'a.py': 'def main(store):\n    store.get("k")\n',
            'store.py': 'class Store:\n    def get(self, key): pass\n',
        }, { 'a.py': ['store.py'] });
        assert.deepEqual(callsOf(imported, 'a.py::main'), ['store.py::Store.get']);
    });

    it('does not resolve a bare call to a method in Python, JavaScript or Rust', async () => {
        const graph = await graphOf({
            'a.py': 'def main():\n    open_session()\n',
            'b.py': 'class Store:\n    def open_session(self): pass\n',
        });
        assert.deepEqual(callsOf(graph, 'a.py::main'), []);
    });

    it('resolves Type::method and Type.method qualifiers to that type', async () => {
        const graph = await graphOf({
            'src/main.rs': 'fn main() { Config::load(); }\n',
            'src/config.rs': 'struct Config;\nimpl Config { fn load() {} }\nstruct Other;\nimpl Other { fn load() {} }\n',
            'src/Main.java': 'class Main { void run() { Util.helper(); } }\n',
            'src/Util.java': 'class Util { static void helper() {} }\n',
            'src/Other.java': 'class Other { static void helper() {} }\n',
        });
        assert.deepEqual(callsOf(graph, 'src/main.rs::main'), ['src/config.rs::Config.load']);
        assert.deepEqual(callsOf(graph, 'src/Main.java::Main.run'), ['src/Util.java::Util.helper']);
    });

    it('resolves an unqualified Java / C++ call inside a class to that class first', async () => {
        const graph = await graphOf({
            'src/Service.java': [
                'class Service {',
                '  void run() { load(); }',
                '  void load() {}',
                '}',
                'class Other {',
                '  void load() {}',
                '}',
            ].join('\n'),
            'src/engine.cpp': [
                'class Engine { void start(); void tick(); };',
                'void Engine::start() { tick(); }',
                'void Engine::tick() {}',
                'void tick() {}',
            ].join('\n'),
        });
        assert.deepEqual(callsOf(graph, 'src/Service.java::Service.run'), ['src/Service.java::Service.load']);
        assert.deepEqual(callsOf(graph, 'src/engine.cpp::Engine.start'), ['src/engine.cpp::Engine.tick']);
    });

    it('records categories and skips self-recursion edges', async () => {
        const graph = await graphOf({
            'src/math.py': 'def fact(n):\n    return n * fact(n - 1)\n',
            'tests/test_math.py': 'def test_fact():\n    fact(3)\n',
        });
        assert.deepEqual(callsOf(graph, 'src/math.py::fact'), []);
        assert.deepEqual(callsOf(graph, 'tests/test_math.py::test_fact'), ['src/math.py::fact']);
        assert.equal(graph.get('tests/test_math.py::test_fact')!.category, 'test');
        assert.equal(graph.get('src/math.py::fact')!.category, 'primary');
    });
});
