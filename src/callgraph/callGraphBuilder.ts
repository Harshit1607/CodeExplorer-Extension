/**
 * Builds a function-to-function call graph from parsed call sites. A TypeScript port of the
 * CodeExplorer web app's call graph construction (code_analyzer.py `_build_call_graph`).
 *
 * Node ids are `file::Class.method` (or `file::function`), so methods of different classes
 * that share a name stay apart. Calls only resolve within one language family.
 */
import * as path from 'path';
import { FUNCTION_KINDS, ParsedSource, qualname, SymbolKind } from './extractors';
import { classifyPath, isPrimary, languageFamily, languageName, PathCategory } from './languages';

export interface CallGraphNode {
    /** `file::Class.method` */
    id: string;
    /** `Class.method`, `outer.inner` or the bare function name */
    name: string;
    /** Workspace-relative path with `/` separators */
    file: string;
    /** 1-based line of the definition */
    line: number;
    /** 1-based range including decorators / doc comments, inclusive */
    startLine: number;
    endLine: number;
    kind: SymbolKind;
    language: string;
    category: PathCategory;
    /** Callee ids */
    calls: string[];
    /** Caller ids */
    calledBy: string[];
}

export type CallGraph = Map<string, CallGraphNode>;

/** `obj.save()` with ten classes defining `save` in reach says nothing about which one runs. */
export const MAX_AMBIGUOUS_TARGETS = 3;

const SELF_QUALIFIERS = new Set(['self', 'this', 'Self', 'super', 'cls']);
/** Languages where a bare `name()` can never call a method (only a function or a constructor). */
const BARE_CALLS_SKIP_METHODS = new Set(['python', 'javascript', 'rust']);
/**
 * Methods of built-in containers, strings, promises and streams. A member call with an unknown
 * receiver (`meta.get(...)`, `items.push(...)`) that is neither in the caller's file nor in a
 * file it imports is almost always one of these, not the one workspace method that happens to
 * share the name, so such calls are not linked globally. (The web app links them when the name
 * is unique; in practice that makes `dict.get` callers of every `Store.get`.)
 */
const BUILTIN_MEMBER_NAMES = new Set([
    // shared / Python
    'get', 'set', 'items', 'keys', 'values', 'update', 'pop', 'popitem', 'setdefault', 'copy', 'clear',
    'append', 'extend', 'insert', 'remove', 'index', 'count', 'sort', 'reverse', 'add', 'discard',
    'join', 'split', 'rsplit', 'strip', 'lstrip', 'rstrip', 'replace', 'lower', 'upper', 'startswith',
    'endswith', 'format', 'encode', 'decode', 'find', 'read', 'write', 'readline', 'readlines', 'close',
    'flush', 'seek', 'match', 'search', 'group', 'sub', 'exists',
    // JavaScript / TypeScript
    'push', 'shift', 'unshift', 'map', 'filter', 'reduce', 'forEach', 'findIndex', 'some', 'every',
    'includes', 'indexOf', 'slice', 'splice', 'concat', 'flat', 'flatMap', 'entries', 'has', 'delete',
    'trim', 'toLowerCase', 'toUpperCase', 'startsWith', 'endsWith', 'replaceAll', 'test', 'then', 'catch',
    'finally', 'toString', 'call', 'apply', 'bind', 'emit', 'on', 'once', 'off', 'log', 'error', 'warn',
    'json', 'send', 'next',
    // Java / Rust / C++
    'put', 'contains', 'containsKey', 'size', 'isEmpty', 'equals', 'hashCode', 'length', 'stream',
    'collect', 'unwrap', 'expect', 'clone', 'iter', 'into_iter', 'len', 'is_empty', 'to_string', 'as_ref',
    'push_back', 'emplace_back', 'begin', 'end', 'erase', 'empty', 'c_str', 'at',
]);

/** Barrel files mostly re-export: importing one makes the files *it* imports visible too. */
const BARREL_STEMS = new Set(['__init__', 'index', 'mod', 'lib']);

function fileOf(id: string): string {
    const i = id.indexOf('::');
    return i < 0 ? id : id.slice(0, i);
}

function stemOf(file: string): string {
    return path.posix.parse(file).name;
}

function dirNameOf(file: string): string {
    return path.posix.basename(path.posix.dirname(file));
}

function unambiguous(targets: string[]): string[] {
    return targets.length <= MAX_AMBIGUOUS_TARGETS ? targets : [];
}

interface SymbolInfo {
    /** Enclosing class / impl / function */
    parent: string | null;
    /** Owning class, for methods only */
    owner: string | null;
}

/**
 * @param files  parsed sources keyed by workspace-relative path
 * @param imports  each file's resolved imports (workspace-relative paths); used to prefer
 *                 callees in imported files over same-named functions elsewhere
 */
export function buildCallGraph(
    files: ReadonlyMap<string, ParsedSource>,
    imports: ReadonlyMap<string, readonly string[]> = new Map(),
): CallGraph {
    const graph: CallGraph = new Map();
    const familyMemo = new Map<string, string>();
    const familyOf = (file: string) => {
        let family = familyMemo.get(file);
        if (family === undefined) {
            family = languageFamily(file) ?? '';
            familyMemo.set(file, family);
        }
        return family;
    };
    const primaryMemo = new Map<string, boolean>();
    const primary = (file: string) => {
        let result = primaryMemo.get(file);
        if (result === undefined) {
            result = isPrimary(file);
            primaryMemo.set(file, result);
        }
        return result;
    };
    const registry = new Map<string, string[]>();   // `${family}\0${name}` -> node ids
    const names = new Set<string>();                // every registered bare name
    const symbolInfo = new Map<string, SymbolInfo>();

    // Phase 1: registry of all known functions
    for (const [file, parsed] of files) {
        const family = familyOf(file);
        const language = languageName(file);
        const category = classifyPath(file);
        for (const sym of parsed.symbols) {
            if (!FUNCTION_KINDS.has(sym.kind)) {
                continue;
            }
            const qual = qualname(sym);
            const id = `${file}::${qual}`;
            if (graph.has(id)) {
                continue; // e.g. a property getter and its setter
            }
            graph.set(id, {
                id, name: qual, file, line: sym.line, startLine: sym.startLine, endLine: sym.endLine,
                kind: sym.kind, language, category, calls: [], calledBy: [],
            });
            const key = `${family}\u0000${sym.name}`;
            const list = registry.get(key);
            if (list) {
                list.push(id);
            } else {
                registry.set(key, [id]);
            }
            names.add(sym.name);
            symbolInfo.set(id, { parent: sym.parent, owner: sym.kind === 'method' ? sym.parent : null });
        }
    }

    // Barrel expansion of each file's imports
    const isBarrel = (file: string) => BARREL_STEMS.has(stemOf(file));
    const expanded = new Map<string, Set<string>>();
    for (const file of files.keys()) {
        const resolved = new Set(imports.get(file) ?? []);
        for (const dep of [...resolved]) {
            if (isBarrel(dep)) {
                for (const inner of imports.get(dep) ?? []) {
                    resolved.add(inner);
                }
            }
        }
        expanded.set(file, resolved);
    }

    const parentOf = (id: string) => symbolInfo.get(id)?.parent ?? null;
    const ownerOf = (id: string) => symbolInfo.get(id)?.owner ?? null;

    const resolve = (
        name: string, qualifier: string | null, isMember: boolean, currentFile: string,
        callerQual: string, callerClass: string | null, resolvedDeps: ReadonlySet<string>,
    ): string[] => {
        const family = familyOf(currentFile);
        let candidates = registry.get(`${family}\u0000${name}`) ?? [];
        if (candidates.length === 0) {
            return [];
        }
        let sameFile = candidates.filter(c => fileOf(c) === currentFile);
        let imported = candidates.filter(c => resolvedDeps.has(fileOf(c)));

        if (qualifier !== null && SELF_QUALIFIERS.has(qualifier)) {
            // self.x() / this.x(): a method of the caller's own class, else same file, else imported
            if (callerClass) {
                const own = sameFile.filter(c => ownerOf(c) === callerClass);
                if (own.length > 0) {
                    return own;
                }
                // Inherited: a method of another class in this file, else of an imported one
                for (const tier of [sameFile.filter(c => ownerOf(c)), imported.filter(c => ownerOf(c))]) {
                    if (tier.length > 0) {
                        return unambiguous(tier);
                    }
                }
            }
            return unambiguous(sameFile.length > 0 ? sameFile : imported);
        }
        if (qualifier) {
            // Type::x() / Type.x(): functions whose parent is Type (impl / class) ...
            const byParent = candidates.filter(c => parentOf(c) === qualifier);
            if (byParent.length > 0) {
                const preferred = byParent.filter(c => fileOf(c) === currentFile || resolvedDeps.has(fileOf(c)));
                return preferred.length > 0 ? preferred : byParent.slice(0, 3);
            }
            // ... else a module / package qualifier: utils.fmt(), click.echo(), routes::serve()
            const byModule = candidates.filter(c => stemOf(fileOf(c)) === qualifier || dirNameOf(fileOf(c)) === qualifier);
            if (byModule.length > 0) {
                const preferred = byModule.filter(c => resolvedDeps.has(fileOf(c)));
                return preferred.length > 0 ? preferred : byModule.slice(0, 3);
            }
        } else if (!isMember) {
            // inner(): a nested function of the caller or of an enclosing function
            const scoped = sameFile.filter(c => {
                const p = parentOf(c);
                return ownerOf(c) === null && p !== null && (callerQual === p || callerQual.startsWith(`${p}.`));
            });
            if (scoped.length > 0) {
                return scoped;
            }
            if (BARE_CALLS_SKIP_METHODS.has(family)) {
                // `open_session()` is never `SomeClass.open_session` (constructors aside)
                const bareOk = (c: string) => ownerOf(c) === null || ownerOf(c) === name;
                candidates = candidates.filter(bareOk);
                sameFile = sameFile.filter(bareOk);
                imported = imported.filter(bareOk);
            } else if (callerClass) {
                // Java / C++: an unqualified call inside a class targets that class first
                const own = sameFile.filter(c => ownerOf(c) === callerClass);
                if (own.length > 0) {
                    return own;
                }
            }
        }
        if (sameFile.length > 0) {
            return isMember ? unambiguous(sameFile) : sameFile;
        }
        if (imported.length > 0) {
            return isMember ? unambiguous(imported) : imported;
        }
        // Unknown receiver / not imported: only link when unambiguous. For a call from the
        // product's own code, drop test / example / generated candidates when a primary one exists.
        if (primary(currentFile)) {
            const primaryCandidates = candidates.filter(c => primary(fileOf(c)));
            if (primaryCandidates.length > 0) {
                candidates = primaryCandidates;
            }
        }
        if (isMember) {
            return candidates.length === 1 && !BUILTIN_MEMBER_NAMES.has(name) ? candidates : [];
        }
        return candidates.length <= 3 ? candidates : [];
    };

    // Phase 2: call edges from parsed call sites
    for (const [file, parsed] of files) {
        const resolvedDeps = expanded.get(file) ?? new Set<string>();
        for (const sym of parsed.symbols) {
            if (!FUNCTION_KINDS.has(sym.kind)) {
                continue;
            }
            const callerId = `${file}::${qualname(sym)}`;
            const caller = graph.get(callerId);
            if (!caller) {
                continue;
            }
            // The class of the caller, or of the method a nested function / closure sits in
            let callerClass: string | null = null;
            for (let id: string | null = callerId; id !== null && callerClass === null;) {
                callerClass = ownerOf(id);
                const parent = parentOf(id);
                id = parent ? `${file}::${parent}` : null;
            }
            const seen = new Set(caller.calls);
            for (const call of sym.calls) {
                if (!names.has(call.name)) {
                    continue;
                }
                for (const target of resolve(call.name, call.qualifier, call.isMember, file, qualname(sym), callerClass, resolvedDeps)) {
                    if (target !== callerId && !seen.has(target)) {
                        seen.add(target);
                        caller.calls.push(target);
                    }
                }
            }
        }
    }

    // Phase 3: reverse mapping
    for (const [id, node] of graph) {
        for (const callee of node.calls) {
            graph.get(callee)?.calledBy.push(id);
        }
    }
    return graph;
}
