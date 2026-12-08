/**
 * Query access to a finished call graph, so the webview only ever receives a bounded slice
 * of it. A TypeScript port of the CodeExplorer web app's call_graph_query.py, plus a lookup
 * of the function at a source position.
 *
 * Functions in tests, examples and docs are left out unless `includeSecondary` is set, as long
 * as the workspace has other functions to show.
 */
import { CallGraph, CallGraphNode } from './callGraphBuilder';
import { isSecondaryCategory, PathCategory } from './languages';

export const MAX_PAGE = 500;
export const MAX_NEIGHBOURHOOD = 400;
export const MAX_DEPTH = 5;

/** One function without its edge lists. */
export interface FunctionBrief {
    id: string;
    name: string;
    file: string;
    line: number;
    language: string;
    category: PathCategory;
    secondary: boolean;
    callsCount: number;
    calledByCount: number;
}

/** A function in a neighbourhood: edges limited to the other returned functions. */
export interface NeighbourhoodNode extends FunctionBrief {
    calls: string[];
    calledBy: string[];
    /** 0 for a seed, +n for a callee n hops away, -n for a caller n hops away. */
    level: number;
}

export interface Neighbourhood {
    seeds: string[];
    depth: number;
    nodes: NeighbourhoodNode[];
    /** True when `maxNodes` cut the neighbourhood short. */
    truncated: boolean;
}

export interface CallGraphSummary {
    totalFunctions: number;
    connectedFunctions: number;
    totalCalls: number;
    secondaryFunctions: number;
    hidesSecondary: boolean;
    mostCalled: FunctionBrief | null;
}

export class CallGraphQuery {
    /** Only hide tests/examples/docs when there is other code left to show. */
    readonly hidesSecondary: boolean;
    readonly secondaryFunctions: number;
    private readonly byFile = new Map<string, CallGraphNode[]>();
    private order?: string[];

    constructor(readonly graph: CallGraph) {
        let secondary = 0;
        for (const node of graph.values()) {
            if (isSecondaryCategory(node.category)) {
                secondary++;
            }
            const list = this.byFile.get(node.file);
            if (list) {
                list.push(node);
            } else {
                this.byFile.set(node.file, [node]);
            }
        }
        this.secondaryFunctions = secondary;
        this.hidesSecondary = secondary > 0 && secondary < graph.size;
    }

    isSecondary(id: string): boolean {
        const node = this.graph.get(id);
        return !!node && isSecondaryCategory(node.category);
    }

    private hidden(id: string, includeSecondary: boolean): boolean {
        return !includeSecondary && this.hidesSecondary && this.isSecondary(id);
    }

    brief(id: string): FunctionBrief | null {
        const node = this.graph.get(id);
        if (!node) {
            return null;
        }
        return {
            id,
            name: node.name,
            file: node.file,
            line: node.line,
            language: node.language,
            category: node.category,
            secondary: isSecondaryCategory(node.category),
            callsCount: node.calls.length,
            calledByCount: node.calledBy.length,
        };
    }

    summary(): CallGraphSummary {
        let connected = 0;
        let totalCalls = 0;
        let most: CallGraphNode | null = null;
        for (const node of this.graph.values()) {
            totalCalls += node.calls.length;
            if (node.calls.length || node.calledBy.length) {
                connected++;
            }
            if (this.hidden(node.id, false)) {
                continue;
            }
            if (node.calledBy.length && (!most || node.calledBy.length > most.calledBy.length)) {
                most = node;
            }
        }
        return {
            totalFunctions: this.graph.size,
            connectedFunctions: connected,
            totalCalls,
            secondaryFunctions: this.secondaryFunctions,
            hidesSecondary: this.hidesSecondary,
            mostCalled: most ? this.brief(most.id) : null,
        };
    }

    /** One page of the function list (sorted by file, then id), filtered by a substring. */
    functions(query = '', includeSecondary = false, offset = 0, limit = 50): { total: number; items: FunctionBrief[] } {
        if (!this.order) {
            this.order = [...this.graph.values()]
                .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line))
                .map(n => n.id);
        }
        const q = query.trim().toLowerCase();
        const lim = Math.max(1, Math.min(limit, MAX_PAGE));
        const off = Math.max(0, offset);
        const matched = this.order.filter(id => {
            if (this.hidden(id, includeSecondary)) {
                return false;
            }
            return !q || id.toLowerCase().includes(q);
        });
        // Exact / prefix name matches first: typing `save` should list `save` before `autosave`.
        if (q) {
            const rank = (id: string) => {
                const name = (this.graph.get(id)?.name ?? '').toLowerCase();
                const bare = name.slice(name.lastIndexOf('.') + 1);
                if (bare === q || name === q) {
                    return 0;
                }
                if (bare.startsWith(q) || name.startsWith(q)) {
                    return 1;
                }
                return name.includes(q) ? 2 : 3;
            };
            const ranks = new Map(matched.map(id => [id, rank(id)]));
            matched.sort((a, b) => ranks.get(a)! - ranks.get(b)!);
        }
        return {
            total: matched.length,
            items: matched.slice(off, off + lim).map(id => this.brief(id)!),
        };
    }

    /** The innermost function whose range contains the 1-based `line` of `file`. */
    functionAt(file: string, line: number): FunctionBrief | null {
        let best: CallGraphNode | null = null;
        for (const node of this.byFile.get(file) ?? []) {
            if (node.startLine <= line && line <= node.endLine) {
                if (!best || node.endLine - node.startLine < best.endLine - best.startLine) {
                    best = node;
                }
            }
        }
        return best ? this.brief(best.id) : null;
    }

    /**
     * The seeds, their callees' callees and callers' callers up to `depth` hops, breadth first,
     * at most `maxNodes` nodes. Edge lists are limited to the returned nodes; `callsCount` /
     * `calledByCount` keep the real totals.
     */
    neighbourhood(ids: readonly string[], depth = 2, includeSecondary = false, maxNodes = 150): Neighbourhood {
        const g = this.graph;
        const d = Math.max(0, Math.min(Math.floor(depth), MAX_DEPTH));
        const cap = Math.max(1, Math.min(Math.floor(maxNodes), MAX_NEIGHBOURHOOD));
        const seeds = [...new Set(ids)].filter(id => g.has(id)).slice(0, cap);
        const keep = new Map<string, number>(seeds.map(id => [id, 0]));
        let truncated = false;

        const allowed = (id: string) => g.has(id) && !this.hidden(id, includeSecondary);

        // Level by level, alternating callees and callers, so neither side starves the other.
        const frontiers: Record<'calls' | 'calledBy', string[]> = { calls: [...seeds], calledBy: [...seeds] };
        for (let hop = 1; hop <= d; hop++) {
            for (const direction of ['calls', 'calledBy'] as const) {
                const next: string[] = [];
                outer:
                for (const id of frontiers[direction]) {
                    for (const other of g.get(id)![direction]) {
                        if (keep.has(other) || !allowed(other)) {
                            continue;
                        }
                        if (keep.size >= cap) {
                            truncated = true;
                            break outer;
                        }
                        keep.set(other, direction === 'calls' ? hop : -hop);
                        next.push(other);
                    }
                }
                frontiers[direction] = next;
            }
        }

        const nodes: NeighbourhoodNode[] = [];
        for (const [id, level] of keep) {
            const node = g.get(id)!;
            nodes.push({
                ...this.brief(id)!,
                calls: node.calls.filter(c => keep.has(c)),
                calledBy: node.calledBy.filter(c => keep.has(c)),
                level,
            });
        }
        return { seeds, depth: d, nodes, truncated };
    }
}
