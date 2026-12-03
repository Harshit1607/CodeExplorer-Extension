/**
 * Symbol and call-site extraction from tree-sitter syntax trees for Python, JavaScript/JSX,
 * TypeScript/TSX, Java, Rust and C/C++. A TypeScript port of the CodeExplorer web app's
 * source_parser.py (the parts the call graph needs).
 *
 * For each file it extracts functions, methods and class-like containers with their line
 * ranges, the class (or enclosing function) they belong to, and the calls made inside each
 * function as (name, qualifier, isMemberCall).
 */
import { GrammarId } from './languages';

/** The subset of a web-tree-sitter `Node` the extractors use. */
export interface SyntaxNode {
    readonly type: string;
    readonly text: string;
    readonly startPosition: { row: number; column: number };
    readonly endPosition: { row: number; column: number };
    readonly parent: SyntaxNode | null;
    readonly previousNamedSibling: SyntaxNode | null;
    readonly namedChildren: (SyntaxNode | null)[];
    readonly children: (SyntaxNode | null)[];
    childForFieldName(fieldName: string): SyntaxNode | null;
}

export type SymbolKind =
    | 'function' | 'method' | 'macro'
    | 'class' | 'struct' | 'interface' | 'trait' | 'enum' | 'record' | 'union' | 'type';

export const FUNCTION_KINDS: ReadonlySet<SymbolKind> = new Set<SymbolKind>(['function', 'method', 'macro']);

/** A call site: the called name, its qualifier (`self`, `this`, a type or module), and whether
 *  it is a member call (`obj.name()`). */
export interface CallSite {
    name: string;
    qualifier: string | null;
    isMember: boolean;
}

export interface SourceSymbol {
    name: string;
    kind: SymbolKind;
    /** Enclosing class-like container, or the enclosing function for nested functions. */
    parent: string | null;
    /** 1-based; includes decorators, attributes and leading doc comments. */
    startLine: number;
    /** 1-based line of the definition itself (where "go to source" lands). */
    line: number;
    /** 1-based, inclusive. */
    endLine: number;
    calls: CallSite[];
}

export interface ParsedSource {
    grammar: GrammarId;
    symbols: SourceSymbol[];
}

/** `Class.method` for members, `outer.inner` for nested functions, else the bare name. */
export function qualname(sym: Pick<SourceSymbol, 'name' | 'parent'>): string {
    return sym.parent ? `${sym.parent}.${sym.name}` : sym.name;
}

type Found = [name: string, kind: SymbolKind, parentOverride: string | null];

function text(node: SyntaxNode | null | undefined): string {
    return node ? node.text : '';
}

function named(node: SyntaxNode): SyntaxNode[] {
    return node.namedChildren.filter((c): c is SyntaxNode => c !== null);
}

function startsUpper(s: string): boolean {
    const ch = s.charAt(0);
    return ch !== '' && ch === ch.toUpperCase() && ch !== ch.toLowerCase();
}

function stripHash(s: string): string {
    return s.replace(/^#+/, '');
}

// ----------------------------------------------------------------------------
// Generic extractor
// ----------------------------------------------------------------------------
abstract class Extractor {
    /** Nodes whose start is used for a symbol inside them (decorators, export wrappers, ...). */
    protected wrappers: ReadonlySet<string> = new Set();
    /** Siblings absorbed above a symbol. */
    protected leading: ReadonlySet<string> = new Set(['comment', 'line_comment', 'block_comment']);
    /** Subtrees that never hold functions or calls worth walking. */
    protected skipped: ReadonlySet<string> = new Set();

    private readonly symbols: SourceSymbol[] = [];

    constructor(private readonly grammar: GrammarId) {}

    /** [name, kind, parentOverride] if `node` defines a symbol. */
    protected symbol(_node: SyntaxNode, _parent: string | null, _cur: SourceSymbol | null): Found | null {
        return null;
    }

    /** Class-like containers that are not themselves symbols (e.g. Rust `impl Foo`). */
    protected container(_node: SyntaxNode): string | null {
        return null;
    }

    protected call(_node: SyntaxNode): CallSite | null {
        return null;
    }

    run(root: SyntaxNode): ParsedSource {
        // (node, class parent, current function symbol)
        const stack: Array<[SyntaxNode, string | null, SourceSymbol | null]> = [[root, null, null]];
        while (stack.length > 0) {
            const [node, parent, cur] = stack.pop()!;
            if (this.skipped.has(node.type)) {
                continue;
            }

            let newParent = parent;
            let newCur = cur;
            const found = this.symbol(node, parent, cur);
            if (found) {
                const [name, foundKind, parentOverride] = found;
                let kind = foundKind;
                const symParent = parentOverride !== null ? parentOverride : (cur ? qualname(cur) : parent);
                if (FUNCTION_KINDS.has(kind) && cur !== null && parentOverride === null) {
                    kind = 'function'; // nested function / closure-like definition
                }
                const sym: SourceSymbol = {
                    name,
                    kind,
                    parent: symParent || null,
                    startLine: this.startLine(node),
                    line: node.startPosition.row + 1,
                    endLine: node.endPosition.row + 1,
                    calls: [],
                };
                this.symbols.push(sym);
                if (FUNCTION_KINDS.has(kind)) {
                    newCur = sym;
                } else {
                    newParent = name;
                    newCur = null;
                }
            } else {
                const cont = this.container(node);
                if (cont) {
                    newParent = cont;
                    newCur = null;
                } else {
                    const c = this.call(node);
                    if (c && c.name && cur !== null) {
                        cur.calls.push(c);
                    }
                }
            }

            const children = named(node);
            for (let i = children.length - 1; i >= 0; i--) {
                stack.push([children[i], newParent, newCur]);
            }
        }

        for (const s of this.symbols) { // de-duplicate calls, keep order
            const seen = new Set<string>();
            s.calls = s.calls.filter(c => {
                const key = `${c.name}\u0000${c.qualifier ?? ''}\u0000${c.isMember ? 1 : 0}`;
                if (seen.has(key)) {
                    return false;
                }
                seen.add(key);
                return true;
            });
        }
        return { grammar: this.grammar, symbols: this.symbols };
    }

    private startLine(node: SyntaxNode): number {
        let n = node;
        while (n.parent !== null && this.wrappers.has(n.parent.type)) {
            n = n.parent;
        }
        let start = n.startPosition.row;
        // A leading comment on the first member of a body can attach to the body's parent
        // (e.g. Python's `block` starts at the first `def`): climb while the parent starts here.
        let cur = n;
        let prev = n.previousNamedSibling;
        while (prev === null && cur.parent !== null && cur.parent.startPosition.row === start) {
            cur = cur.parent;
            prev = cur.previousNamedSibling;
        }
        while (prev !== null && this.leading.has(prev.type) && prev.endPosition.row >= start - 1) {
            start = prev.startPosition.row;
            prev = prev.previousNamedSibling;
        }
        return start + 1;
    }
}

// ----------------------------------------------------------------------------
// Python
// ----------------------------------------------------------------------------
class PythonExtractor extends Extractor {
    protected wrappers = new Set(['decorated_definition']);
    protected skipped = new Set(['import_statement', 'import_from_statement']);

    protected symbol(node: SyntaxNode, parent: string | null, cur: SourceSymbol | null): Found | null {
        if (node.type === 'function_definition') {
            const name = text(node.childForFieldName('name'));
            return [name, parent && cur === null ? 'method' : 'function', null];
        }
        if (node.type === 'class_definition') {
            return [text(node.childForFieldName('name')), 'class', null];
        }
        return null;
    }

    protected call(node: SyntaxNode): CallSite | null {
        if (node.type !== 'call') {
            return null;
        }
        const fn = node.childForFieldName('function');
        if (!fn) {
            return null;
        }
        if (fn.type === 'identifier') {
            return { name: text(fn), qualifier: null, isMember: false };
        }
        if (fn.type === 'attribute') {
            const obj = fn.childForFieldName('object');
            const qualifier = obj && obj.type === 'identifier' ? text(obj) : null;
            return { name: text(fn.childForFieldName('attribute')), qualifier, isMember: true };
        }
        return null;
    }
}

// ----------------------------------------------------------------------------
// JavaScript / TypeScript / TSX
// ----------------------------------------------------------------------------
const JS_FUNCTION_VALUES = new Set(['arrow_function', 'function_expression', 'function', 'generator_function']);
const JS_HOOK_WRAPPERS = new Set(['useCallback', 'useMemo', 'memo', 'forwardRef', 'React.memo', 'React.forwardRef',
    'React.useCallback', 'React.useMemo', 'observer', 'styled']);
const JS_NON_PARENT_OBJECTS = new Set(['exports', 'module', 'window', 'global', 'globalThis', 'self']);

class JsExtractor extends Extractor {
    protected wrappers = new Set(['export_statement', 'lexical_declaration', 'variable_declaration', 'expression_statement']);
    protected skipped = new Set(['import_statement']);

    /** CommonJS / prototype style: `exports.x = function`, `res.send = function send()`,
     *  `Foo.prototype.bar = () => {}`, `module.exports = function createApp() {}`. */
    private assignmentSymbol(node: SyntaxNode): Found | null {
        const left = node.childForFieldName('left');
        const right = node.childForFieldName('right');
        if (!left || !right || !JS_FUNCTION_VALUES.has(right.type)) {
            return null;
        }
        if (left.type === 'identifier') {
            return [text(left), 'function', null];
        }
        if (left.type !== 'member_expression') {
            return null;
        }
        const prop = text(left.childForFieldName('property'));
        const obj = left.childForFieldName('object');
        if (obj && obj.type === 'identifier' && text(obj) === 'module' && prop === 'exports') {
            const own = right.childForFieldName('name');
            return own ? [text(own), 'function', null] : null;
        }
        let parent: string | null = null;
        if (obj && obj.type === 'member_expression' && text(obj.childForFieldName('property')) === 'prototype') {
            parent = text(obj.childForFieldName('object'));
        } else if (obj && obj.type === 'identifier' && !JS_NON_PARENT_OBJECTS.has(text(obj))) {
            parent = text(obj);
        }
        return parent ? [prop, 'method', parent] : [prop, 'function', null];
    }

    protected symbol(node: SyntaxNode): Found | null {
        const t = node.type;
        if (t === 'function_declaration' || t === 'generator_function_declaration') {
            return [text(node.childForFieldName('name')), 'function', null];
        }
        if (t === 'assignment_expression') {
            return this.assignmentSymbol(node);
        }
        if (t === 'class_declaration' || t === 'abstract_class_declaration') {
            return [text(node.childForFieldName('name')), 'class', null];
        }
        if (t === 'method_definition') {
            return [stripHash(text(node.childForFieldName('name'))), 'method', null];
        }
        if (t === 'public_field_definition' || t === 'field_definition') {
            const value = node.childForFieldName('value');
            if (value && JS_FUNCTION_VALUES.has(value.type)) {
                const key = node.childForFieldName('name') ?? node.childForFieldName('property');
                return [stripHash(text(key)), 'method', null];
            }
        }
        if (t === 'variable_declarator') {
            const nameNode = node.childForFieldName('name');
            const value = node.childForFieldName('value');
            if (!nameNode || !value || nameNode.type !== 'identifier') {
                return null;
            }
            if (JS_FUNCTION_VALUES.has(value.type)) {
                return [text(nameNode), 'function', null];
            }
            if (value.type === 'class') {
                return [text(nameNode), 'class', null];
            }
            if (value.type === 'call_expression' && JS_HOOK_WRAPPERS.has(text(value.childForFieldName('function')))) {
                return [text(nameNode), 'function', null];
            }
        }
        if (t === 'pair') {
            const key = node.childForFieldName('key');
            const value = node.childForFieldName('value');
            if (key && value && JS_FUNCTION_VALUES.has(value.type)
                && (key.type === 'property_identifier' || key.type === 'identifier')) {
                return [text(key), 'method', null];
            }
        }
        if (t === 'interface_declaration') {
            return [text(node.childForFieldName('name')), 'interface', null];
        }
        if (t === 'enum_declaration') {
            return [text(node.childForFieldName('name')), 'enum', null];
        }
        if (t === 'type_alias_declaration') {
            return [text(node.childForFieldName('name')), 'type', null];
        }
        return null;
    }

    protected call(node: SyntaxNode): CallSite | null {
        const t = node.type;
        if (t === 'call_expression') {
            const fn = node.childForFieldName('function');
            if (!fn) {
                return null;
            }
            if (fn.type === 'identifier') {
                return { name: text(fn), qualifier: null, isMember: false };
            }
            if (fn.type === 'member_expression') {
                const obj = fn.childForFieldName('object');
                let qualifier: string | null = null;
                if (obj && (obj.type === 'identifier' || obj.type === 'this' || obj.type === 'super')) {
                    qualifier = obj.type === 'identifier' ? text(obj) : 'this';
                }
                return { name: stripHash(text(fn.childForFieldName('property'))), qualifier, isMember: true };
            }
            return null;
        }
        if (t === 'new_expression') {
            const ctor = node.childForFieldName('constructor');
            return ctor && ctor.type === 'identifier' ? { name: text(ctor), qualifier: null, isMember: false } : null;
        }
        if (t === 'jsx_opening_element' || t === 'jsx_self_closing_element') {
            const name = node.childForFieldName('name');
            if (name && name.type === 'identifier' && startsUpper(text(name))) {
                return { name: text(name), qualifier: null, isMember: false }; // <Component /> renders Component
            }
            if (name && name.type === 'member_expression') {
                return { name: text(name.childForFieldName('property')), qualifier: null, isMember: true };
            }
        }
        return null;
    }
}

// ----------------------------------------------------------------------------
// Java
// ----------------------------------------------------------------------------
const JAVA_CLASS_NODES: Record<string, SymbolKind> = {
    class_declaration: 'class', interface_declaration: 'interface', enum_declaration: 'enum',
    record_declaration: 'record', annotation_type_declaration: 'interface',
};

class JavaExtractor extends Extractor {
    protected skipped = new Set(['import_declaration', 'package_declaration']);

    protected symbol(node: SyntaxNode, parent: string | null): Found | null {
        const t = node.type;
        if (t in JAVA_CLASS_NODES) {
            return [text(node.childForFieldName('name')), JAVA_CLASS_NODES[t], null];
        }
        if (t === 'method_declaration' || t === 'constructor_declaration' || t === 'compact_constructor_declaration') {
            return [text(node.childForFieldName('name')) || parent || '', 'method', null];
        }
        return null;
    }

    protected call(node: SyntaxNode): CallSite | null {
        if (node.type === 'method_invocation') {
            const name = text(node.childForFieldName('name'));
            const obj = node.childForFieldName('object');
            if (!obj) {
                return { name, qualifier: null, isMember: false };
            }
            if (obj.type === 'this' || obj.type === 'super') {
                return { name, qualifier: 'this', isMember: true };
            }
            if (obj.type === 'identifier' && startsUpper(text(obj))) {
                return { name, qualifier: text(obj), isMember: false }; // static call: Util.helper()
            }
            return { name, qualifier: null, isMember: true };
        }
        if (node.type === 'object_creation_expression') {
            const typ = node.childForFieldName('type');
            if (typ) {
                const name = text(typ).split('<')[0].split('.').pop() ?? '';
                return { name, qualifier: null, isMember: false }; // constructor
            }
        }
        return null;
    }
}

// ----------------------------------------------------------------------------
// Rust
// ----------------------------------------------------------------------------
const RUST_TYPE_ITEMS: Record<string, SymbolKind> = {
    struct_item: 'struct', enum_item: 'enum', union_item: 'union', trait_item: 'trait',
};

function rustTypeName(node: SyntaxNode | null): string | null {
    if (!node) {
        return null;
    }
    switch (node.type) {
        case 'type_identifier':
            return text(node);
        case 'generic_type':
            return rustTypeName(node.childForFieldName('type'));
        case 'scoped_type_identifier':
            return text(node.childForFieldName('name'));
        case 'reference_type':
        case 'pointer_type':
            return rustTypeName(node.childForFieldName('type'));
        default:
            return null;
    }
}

class RustExtractor extends Extractor {
    protected leading = new Set(['line_comment', 'block_comment', 'attribute_item']);
    protected skipped = new Set(['use_declaration', 'extern_crate_declaration']);

    protected symbol(node: SyntaxNode, parent: string | null, cur: SourceSymbol | null): Found | null {
        const t = node.type;
        if (t === 'function_item') {
            return [text(node.childForFieldName('name')), parent && cur === null ? 'method' : 'function', null];
        }
        if (t === 'function_signature_item') {
            return [text(node.childForFieldName('name')), 'method', null];
        }
        if (t in RUST_TYPE_ITEMS) {
            return [text(node.childForFieldName('name')), RUST_TYPE_ITEMS[t], null];
        }
        if (t === 'macro_definition') {
            return [text(node.childForFieldName('name')), 'macro', null];
        }
        if (t === 'type_item') {
            return [text(node.childForFieldName('name')), 'type', null];
        }
        return null;
    }

    protected container(node: SyntaxNode): string | null {
        return node.type === 'impl_item' ? rustTypeName(node.childForFieldName('type')) : null;
    }

    protected call(node: SyntaxNode): CallSite | null {
        const t = node.type;
        if (t === 'call_expression') {
            let fn = node.childForFieldName('function');
            if (fn && fn.type === 'generic_function') {
                fn = fn.childForFieldName('function');
            }
            if (!fn) {
                return null;
            }
            if (fn.type === 'identifier') {
                return { name: text(fn), qualifier: null, isMember: false };
            }
            if (fn.type === 'scoped_identifier') {
                const p = fn.childForFieldName('path');
                let qualifier: string | null = null;
                if (p && p.type === 'generic_type') {
                    qualifier = rustTypeName(p);
                } else if (p) {
                    qualifier = text(p).split('::').pop() || null;
                }
                return { name: text(fn.childForFieldName('name')), qualifier, isMember: false };
            }
            if (fn.type === 'field_expression') {
                const value = fn.childForFieldName('value');
                const qualifier = value && value.type === 'self' ? 'self' : null;
                return { name: text(fn.childForFieldName('field')), qualifier, isMember: true };
            }
            return null;
        }
        if (t === 'macro_invocation') {
            const m = node.childForFieldName('macro');
            if (m) {
                const name = m.type === 'scoped_identifier' ? text(m.childForFieldName('name')) : text(m);
                return { name, qualifier: null, isMember: false };
            }
        }
        return null;
    }
}

// ----------------------------------------------------------------------------
// C / C++
// ----------------------------------------------------------------------------
const CPP_CLASS_NODES: Record<string, SymbolKind> = {
    class_specifier: 'class', struct_specifier: 'struct', union_specifier: 'union', enum_specifier: 'enum',
};
const CPP_DECLARATOR_WRAPPERS = new Set(['pointer_declarator', 'reference_declarator', 'attributed_declarator',
    'parenthesized_declarator']);

function stripTemplate(name: string): string {
    return name.replace(/<.*>$/, '').trim();
}

/** Innermost (scope, name) of a possibly nested qualified identifier, templates unwrapped. */
function cppQualified(node: SyntaxNode): [SyntaxNode | null, SyntaxNode | null] {
    let scope = node.childForFieldName('scope');
    let name = node.childForFieldName('name');
    while (name && name.type === 'qualified_identifier') {
        scope = name.childForFieldName('scope');
        name = name.childForFieldName('name');
    }
    if (name && name.type === 'template_function') {
        name = name.childForFieldName('name');
    }
    return [scope, name];
}

/** [name, scopeParent] from a function_definition's declarator. */
function cppFunctionName(declarator: SyntaxNode | null): [string | null, string | null] {
    let n = declarator;
    while (n && CPP_DECLARATOR_WRAPPERS.has(n.type)) {
        const kids = named(n);
        n = n.childForFieldName('declarator') ?? (kids.length > 0 ? kids[kids.length - 1] : null);
    }
    if (!n || n.type !== 'function_declarator') {
        return [null, null];
    }
    const d = n.childForFieldName('declarator');
    if (!d) {
        return [null, null];
    }
    if (['identifier', 'field_identifier', 'destructor_name', 'operator_name'].includes(d.type)) {
        return [text(d), null];
    }
    if (d.type === 'template_function') {
        return [text(d.childForFieldName('name')), null];
    }
    if (d.type === 'qualified_identifier') {
        const [scope, name] = cppQualified(d);
        const parent = scope ? stripTemplate(text(scope).split('::').pop() ?? '') : '';
        return [text(name), parent || null];
    }
    return [null, null];
}

class CppExtractor extends Extractor {
    protected wrappers = new Set(['template_declaration']);
    protected skipped = new Set(['preproc_include']);

    protected symbol(node: SyntaxNode, parent: string | null, cur: SourceSymbol | null): Found | null {
        const t = node.type;
        if (t === 'function_definition') {
            const [name, scopeParent] = cppFunctionName(node.childForFieldName('declarator'));
            if (!name) {
                return null;
            }
            if (scopeParent) {
                return [name, 'method', scopeParent];
            }
            return [name, parent && cur === null ? 'method' : 'function', null];
        }
        if (t in CPP_CLASS_NODES && node.childForFieldName('body')) {
            const nameNode = node.childForFieldName('name');
            if (!nameNode) {
                return null; // anonymous struct / enum
            }
            return [stripTemplate(text(nameNode).split('::').pop() ?? ''), CPP_CLASS_NODES[t], null];
        }
        return null;
    }

    protected call(node: SyntaxNode): CallSite | null {
        const t = node.type;
        if (t === 'call_expression') {
            const fn = node.childForFieldName('function');
            if (!fn) {
                return null;
            }
            if (fn.type === 'identifier') {
                return { name: text(fn), qualifier: null, isMember: false };
            }
            if (fn.type === 'template_function') {
                return { name: text(fn.childForFieldName('name')), qualifier: null, isMember: false };
            }
            if (fn.type === 'qualified_identifier') {
                const [scope, name] = cppQualified(fn);
                const qual = scope ? stripTemplate(text(scope).split('::').pop() ?? '') : null;
                return { name: text(name), qualifier: qual === 'std' || !qual ? null : qual, isMember: false };
            }
            if (fn.type === 'field_expression') {
                const arg = fn.childForFieldName('argument');
                const qualifier = arg && arg.type === 'this' ? 'this' : null;
                return { name: text(fn.childForFieldName('field')), qualifier, isMember: true };
            }
            return null;
        }
        if (t === 'new_expression') {
            const typ = node.childForFieldName('type');
            if (typ) {
                return { name: stripTemplate(text(typ).split('::').pop() ?? ''), qualifier: null, isMember: false };
            }
        }
        return null;
    }
}

const EXTRACTORS: Record<GrammarId, new (grammar: GrammarId) => Extractor> = {
    python: PythonExtractor,
    javascript: JsExtractor,
    typescript: JsExtractor,
    tsx: JsExtractor,
    java: JavaExtractor,
    rust: RustExtractor,
    cpp: CppExtractor,
};

export function extractSymbols(grammar: GrammarId, root: SyntaxNode): ParsedSource {
    return new EXTRACTORS[grammar](grammar).run(root);
}
