import { strict as assert } from 'assert';
import { describe, it } from 'node:test';
import { CallGraph, CallGraphNode } from '../../callgraph/callGraphBuilder';
import { CallGraphQuery } from '../../callgraph/callGraphQuery';
import { classifyPath } from '../../callgraph/languages';

/** A graph from `caller -> [callees]` edges over `file::name` ids. */
function graphOf(edges: Record<string, string[]>, ranges: Record<string, [number, number]> = {}): CallGraph {
    const graph: CallGraph = new Map();
    const ids = new Set([...Object.keys(edges), ...Object.values(edges).flat()]);
    for (const id of ids) {
        const [file, name] = id.split('::');
        const [startLine, endLine] = ranges[id] ?? [1, 1];
        const node: CallGraphNode = {
            id, name, file, line: startLine, startLine, endLine, kind: 'function', language: 'Python',
            category: classifyPath(file), calls: [], calledBy: [],
        };
        graph.set(id, node);
    }
    for (const [caller, callees] of Object.entries(edges)) {
        for (const callee of callees) {
            graph.get(caller)!.calls.push(callee);
            graph.get(callee)!.calledBy.push(caller);
        }
    }
    return graph;
}

describe('CallGraphQuery.neighbourhood', () => {
    // a -> b -> c -> d, and x -> a, y -> x
    const query = new CallGraphQuery(graphOf({
        'm.py::a': ['m.py::b'],
        'm.py::b': ['m.py::c'],
        'm.py::c': ['m.py::d'],
        'm.py::x': ['m.py::a'],
        'm.py::y': ['m.py::x'],
    }));

    it('walks callees and callers up to the depth and records the signed hop level', () => {
        const n = query.neighbourhood(['m.py::a'], 2);
        const levels = Object.fromEntries(n.nodes.map(node => [node.name, node.level]));
        assert.deepEqual(levels, { a: 0, b: 1, c: 2, x: -1, y: -2 });
        assert.equal(n.truncated, false);
        const a = n.nodes.find(node => node.name === 'a')!;
        assert.deepEqual(a.calls, ['m.py::b']);
        assert.deepEqual(a.calledBy, ['m.py::x']);
    });

    it('limits edges to returned nodes but keeps the real totals', () => {
        const n = query.neighbourhood(['m.py::a'], 1);
        const b = n.nodes.find(node => node.name === 'b')!;
        assert.deepEqual(b.calls, []);
        assert.equal(b.callsCount, 1);
    });

    it('stops at maxNodes and reports truncation', () => {
        const n = query.neighbourhood(['m.py::a'], 5, false, 3);
        assert.equal(n.nodes.length, 3);
        assert.equal(n.truncated, true);
    });

    it('ignores unknown seeds', () => {
        assert.deepEqual(query.neighbourhood(['nope'], 2).nodes, []);
    });
});

describe('CallGraphQuery secondary code', () => {
    const query = new CallGraphQuery(graphOf({
        'src/app.py::main': ['src/app.py::work'],
        'tests/test_app.py::test_work': ['src/app.py::work'],
    }));

    it('hides tests from neighbourhoods and search unless asked', () => {
        assert.equal(query.hidesSecondary, true);
        const hidden = query.neighbourhood(['src/app.py::work'], 1);
        assert.deepEqual(hidden.nodes.map(n => n.name).sort(), ['main', 'work']);
        const shown = query.neighbourhood(['src/app.py::work'], 1, true);
        assert.deepEqual(shown.nodes.map(n => n.name).sort(), ['main', 'test_work', 'work']);
        assert.equal(query.functions('test').total, 0);
        assert.equal(query.functions('test', true).total, 1);
    });

    it('summarises the graph with the most-called product function', () => {
        const summary = query.summary();
        assert.equal(summary.totalFunctions, 3);
        assert.equal(summary.totalCalls, 2);
        assert.equal(summary.mostCalled?.id, 'src/app.py::work');
    });

    it('does not hide anything when everything is secondary', () => {
        const onlyTests = new CallGraphQuery(graphOf({ 'tests/t.py::a': ['tests/t.py::b'] }));
        assert.equal(onlyTests.hidesSecondary, false);
        assert.equal(onlyTests.neighbourhood(['tests/t.py::a'], 1).nodes.length, 2);
    });
});

describe('CallGraphQuery.functions', () => {
    it('ranks exact and prefix name matches first', () => {
        const query = new CallGraphQuery(graphOf({
            'a.py::autosave': [],
            'b.py::Store.save': [],
            'c.py::saveAll': [],
        }));
        const names = query.functions('save').items.map(i => i.name);
        assert.deepEqual(names, ['Store.save', 'saveAll', 'autosave']);
    });
});

describe('CallGraphQuery.functionAt', () => {
    it('returns the innermost function containing the line', () => {
        const query = new CallGraphQuery(graphOf(
            { 'm.py::outer': [], 'm.py::outer.inner': [], 'other.py::f': [] },
            { 'm.py::outer': [1, 10], 'm.py::outer.inner': [3, 5], 'other.py::f': [1, 10] },
        ));
        assert.equal(query.functionAt('m.py', 4)?.id, 'm.py::outer.inner');
        assert.equal(query.functionAt('m.py', 8)?.id, 'm.py::outer');
        assert.equal(query.functionAt('m.py', 11), null);
        assert.equal(query.functionAt('missing.py', 1), null);
    });
});
