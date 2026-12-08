import { strict as assert } from 'assert';
import { after, describe, it } from 'node:test';
import { CallSite, ParsedSource, qualname } from '../../callgraph/extractors';
import { SourceParser } from '../../callgraph/sourceParser';

const parser = new SourceParser();
after(() => parser.dispose());

async function parse(file: string, source: string): Promise<ParsedSource> {
    const parsed = await parser.parse(file, source);
    assert.ok(parsed, `${file} should parse`);
    return parsed;
}

/** qualname -> kind */
function kinds(parsed: ParsedSource): Record<string, string> {
    return Object.fromEntries(parsed.symbols.map(s => [qualname(s), s.kind]));
}

function callsOf(parsed: ParsedSource, qual: string): Array<[string, string | null, boolean]> {
    const sym = parsed.symbols.find(s => qualname(s) === qual);
    assert.ok(sym, `symbol ${qual} not found in ${JSON.stringify(Object.keys(kinds(parsed)))}`);
    return sym.calls.map((c: CallSite) => [c.name, c.qualifier, c.isMember]);
}

describe('Python extraction', () => {
    const source = [
        'import os',
        'from .db import connect',
        '',
        'class Repo:',
        '    # Saves the repo',
        '    @staticmethod',
        '    def save(self, item):',
        '        self.validate(item)',
        '        connect()',
        '        os.path.join("a", "b")',
        '',
        '    def validate(self, item):',
        '        def check(x):',
        '            return helper(x)',
        '        return check(item)',
        '',
        'def helper(value):',
        '    return Repo().save(value)',
    ].join('\n');

    it('qualifies methods by class and nested functions by their enclosing function', async () => {
        const parsed = await parse('app/repo.py', source);
        assert.deepEqual(kinds(parsed), {
            'Repo': 'class',
            'Repo.save': 'method',
            'Repo.validate': 'method',
            'Repo.validate.check': 'function',
            'helper': 'function',
        });
    });

    it('records calls with their qualifier and member flag', async () => {
        const parsed = await parse('app/repo.py', source);
        assert.deepEqual(callsOf(parsed, 'Repo.save'), [
            ['validate', 'self', true],
            ['connect', null, false],
            ['join', null, true],
        ]);
        assert.deepEqual(callsOf(parsed, 'Repo.validate.check'), [['helper', null, false]]);
        assert.deepEqual(callsOf(parsed, 'helper'), [['save', null, true], ['Repo', null, false]]);
    });

    it('extends a symbol range over decorators and leading comments', async () => {
        const parsed = await parse('app/repo.py', source);
        const save = parsed.symbols.find(s => qualname(s) === 'Repo.save')!;
        assert.equal(save.startLine, 5);
        assert.equal(save.line, 7);
        assert.equal(save.endLine, 10);
    });
});

describe('JavaScript / TypeScript extraction', () => {
    it('finds declarations, class members, arrow functions, CommonJS and prototype assignments', async () => {
        const parsed = await parse('src/a.js', [
            'function top() { return helper(); }',
            'const arrow = () => top();',
            'class Store {',
            '  save() { this.#flush(); Store.create(); }',
            '  #flush() {}',
            '  static create() { return new Store(); }',
            '}',
            'exports.handler = function () { arrow(); };',
            'Store.prototype.load = function () { util.read(); };',
            'module.exports = function createApp() { other.thing(); };',
        ].join('\n'));
        assert.deepEqual(kinds(parsed), {
            'top': 'function',
            'arrow': 'function',
            'Store': 'class',
            'Store.save': 'method',
            'Store.flush': 'method',
            'Store.create': 'method',
            'handler': 'function',
            'Store.load': 'method',
            'createApp': 'function',
        });
        assert.deepEqual(callsOf(parsed, 'Store.save'), [['flush', 'this', true], ['create', 'Store', true]]);
        assert.deepEqual(callsOf(parsed, 'Store.create'), [['Store', null, false]]);
        assert.deepEqual(callsOf(parsed, 'Store.load'), [['read', 'util', true]]);
    });

    it('parses TypeScript with types, field arrow functions and interfaces', async () => {
        const parsed = await parse('src/svc.ts', [
            'interface Repo { get(id: string): Item; }',
            'export class Service {',
            '  private handle = (id: string): void => { this.repo.get(id); };',
            '  run<T>(x: T): T { return format(x); }',
            '}',
            'export function format<T>(x: T): T { return x; }',
        ].join('\n'));
        assert.deepEqual(kinds(parsed), {
            'Repo': 'interface',
            'Service': 'class',
            'Service.handle': 'method',
            'Service.run': 'method',
            'format': 'function',
        });
        assert.deepEqual(callsOf(parsed, 'Service.handle'), [['get', null, true]]);
        assert.deepEqual(callsOf(parsed, 'Service.run'), [['format', null, false]]);
    });

    it('treats rendering a capitalised JSX element as a call (TSX)', async () => {
        const parsed = await parse('src/App.tsx', [
            'export function App() {',
            '  return <Layout><Header title="x" /><div /><ui.Button /></Layout>;',
            '}',
            'const Header = ({ title }: { title: string }) => <h1>{title}</h1>;',
        ].join('\n'));
        assert.deepEqual(callsOf(parsed, 'App'), [
            ['Layout', null, false],
            ['Header', null, false],
            ['Button', null, true],
        ]);
        assert.equal(kinds(parsed)['Header'], 'function');
    });
});

describe('Java extraction', () => {
    it('qualifies methods and constructors by class and classifies call receivers', async () => {
        const parsed = await parse('src/main/java/a/Service.java', [
            'package a;',
            'import java.util.List;',
            'public class Service {',
            '  public Service() { init(); }',
            '  void init() { this.load(); Util.helper(); repo.find(); new Repo<String>(); }',
            '  void load() {}',
            '}',
        ].join('\n'));
        assert.deepEqual(kinds(parsed), {
            'Service': 'class',
            'Service.Service': 'method',
            'Service.init': 'method',
            'Service.load': 'method',
        });
        assert.deepEqual(callsOf(parsed, 'Service.init'), [
            ['load', 'this', true],
            ['helper', 'Util', false],
            ['find', null, true],
            ['Repo', null, false],
        ]);
    });
});

describe('Rust extraction', () => {
    it('qualifies impl and trait methods and reads path, self and macro calls', async () => {
        const parsed = await parse('src/lib.rs', [
            'use crate::config::Config;',
            'pub struct Server { port: u16 }',
            'pub trait Handler { fn handle(&self); }',
            'impl Server {',
            '    pub fn new() -> Self { Server { port: 0 } }',
            '    fn start(&self) { self.bind(); Config::load(); helper(); println!("hi"); Vec::<u8>::new(); }',
            '    fn bind(&self) {}',
            '}',
            'fn helper() {}',
        ].join('\n'));
        assert.deepEqual(kinds(parsed), {
            'Server': 'struct',
            'Handler': 'trait',
            'Handler.handle': 'method',
            'Server.new': 'method',
            'Server.start': 'method',
            'Server.bind': 'method',
            'helper': 'function',
        });
        assert.deepEqual(callsOf(parsed, 'Server.start'), [
            ['bind', 'self', true],
            ['load', 'Config', false],
            ['helper', null, false],
            ['println', null, false],
            ['new', 'Vec', false],
        ]);
    });
});

describe('C / C++ extraction', () => {
    it('qualifies out-of-class definitions, in-class methods and namespaced calls', async () => {
        const parsed = await parse('src/engine.cpp', [
            '#include "engine.h"',
            'class Engine {',
            ' public:',
            '  void start() { this->tick(); }',
            '  void tick();',
            '};',
            'void Engine::tick() { util::log(); std::sort(a, b); helper(); obj.run(); new Engine(); }',
            'static int helper() { return 0; }',
        ].join('\n'));
        assert.deepEqual(kinds(parsed), {
            'Engine': 'class',
            'Engine.start': 'method',
            'Engine.tick': 'method',
            'helper': 'function',
        });
        assert.deepEqual(callsOf(parsed, 'Engine.start'), [['tick', 'this', true]]);
        assert.deepEqual(callsOf(parsed, 'Engine.tick'), [
            ['log', 'util', false],
            ['sort', null, false],
            ['helper', null, false],
            ['run', null, true],
            ['Engine', null, false],
        ]);
    });

    it('parses C headers with the C/C++ grammar', async () => {
        const parsed = await parse('include/math.h', 'int add(int a, int b) { return sum(a, b); }');
        assert.deepEqual(callsOf(parsed, 'add'), [['sum', null, false]]);
    });
});

describe('SourceParser', () => {
    it('returns null for unsupported files', async () => {
        assert.equal(await parser.parse('README.md', '# hi'), null);
        assert.equal(await parser.parse('main.go', 'package main'), null);
    });
});
