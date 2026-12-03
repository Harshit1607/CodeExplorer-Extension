import { Language, isCLike, isJsLike } from './languages';

/**
 * One import-like reference found in a source file.
 *
 * `kind` tells the resolver how to interpret `module`:
 *   import / from / require / dynamic / reexport  JS, TS, Python
 *   static / wildcard                             Java, Kotlin, C# (`using static`)
 *   using / alias                                 C# namespaces and `using X = A.B.C`
 *   use / mod                                     Rust `use` paths and `mod foo;` declarations
 *   include / include_system                      C / C++ `#include "..."` and `#include <...>`
 *   require_relative / require                    Ruby, PHP (`require`, `include`)
 *   require_dir                                   PHP `require __DIR__ . '/x.php'`
 *   use_function / use_const                      PHP `use function` / `use const`
 */
export interface ImportRef {
    module: string;
    names: string[];
    kind: string;
}

/** Everything the resolver needs to know about one file, extracted with regular expressions. */
export interface ParsedSource {
    imports: ImportRef[];
    /** Java/Kotlin package, Go package name, PHP namespace, first C# namespace. */
    package?: string;
    /** All C# namespaces declared in the file. */
    namespaces?: string[];
    /** Type / top-level symbol names declared in the file. */
    declared: string[];
    /** Identifiers the file refers to (used for same-package / same-namespace links). */
    refs: string[];
    /** Go `pkg.Symbol` references, stored as "pkg.Symbol". */
    qualifiedRefs?: string[];
}

interface LexOptions {
    lineComments: string[];
    blockComments: boolean;
    quotes: string;
    tripleQuotes?: boolean;
    rubyBlockComments?: boolean;
}

const LEX: Partial<Record<Language, LexOptions>> = {
    typescript: { lineComments: ['//'], blockComments: true, quotes: '\'"`' },
    javascript: { lineComments: ['//'], blockComments: true, quotes: '\'"`' },
    vue: { lineComments: ['//'], blockComments: true, quotes: '\'"`' },
    svelte: { lineComments: ['//'], blockComments: true, quotes: '\'"`' },
    python: { lineComments: ['#'], blockComments: false, quotes: '\'"', tripleQuotes: true },
    java: { lineComments: ['//'], blockComments: true, quotes: '\'"', tripleQuotes: true },
    kotlin: { lineComments: ['//'], blockComments: true, quotes: '\'"', tripleQuotes: true },
    go: { lineComments: ['//'], blockComments: true, quotes: '\'"`' },
    rust: { lineComments: ['//'], blockComments: true, quotes: '"' },
    c: { lineComments: ['//'], blockComments: true, quotes: '\'"' },
    cpp: { lineComments: ['//'], blockComments: true, quotes: '\'"' },
    csharp: { lineComments: ['//'], blockComments: true, quotes: '\'"' },
    php: { lineComments: ['//', '#'], blockComments: true, quotes: '\'"' },
    ruby: { lineComments: ['#'], blockComments: false, quotes: '\'"', rubyBlockComments: true },
};

const blank = (s: string): string => s.replace(/[^\n]/g, ' ');

/**
 * Remove comments while keeping line structure.
 * Returns `code` (comments removed, strings intact) and `bare` (comments and strings blanked),
 * so import specifiers can be read from string literals while identifier scans ignore strings.
 */
export function lex(src: string, o: LexOptions): { code: string; bare: string } {
    const code: string[] = [];
    const bare: string[] = [];
    const n = src.length;
    let i = 0;
    let plainStart = 0;
    const flushPlain = (end: number) => {
        if (end > plainStart) {
            const s = src.slice(plainStart, end);
            code.push(s);
            bare.push(s);
        }
    };
    while (i < n) {
        const c = src[i];
        let stop = -1;
        let isString = false;
        if (o.blockComments && c === '/' && src[i + 1] === '*') {
            const end = src.indexOf('*/', i + 2);
            stop = end === -1 ? n : end + 2;
        } else if (o.rubyBlockComments && c === '=' && (i === 0 || src[i - 1] === '\n') && src.startsWith('=begin', i)) {
            const end = src.indexOf('\n=end', i);
            stop = end === -1 ? n : end + 5;
        } else if (o.lineComments.some(tok => src.startsWith(tok, i))) {
            const end = src.indexOf('\n', i);
            stop = end === -1 ? n : end;
        } else if (o.quotes.includes(c)) {
            isString = true;
            const triple = c + c + c;
            if (o.tripleQuotes && src.startsWith(triple, i)) {
                const end = src.indexOf(triple, i + 3);
                stop = end === -1 ? n : end + 3;
            } else {
                let j = i + 1;
                while (j < n) {
                    const d = src[j];
                    if (d === '\\') {
                        j += 2;
                    } else if (d === c) {
                        j++;
                        break;
                    } else if (d === '\n' && c !== '`') {
                        break; // unterminated: give up at end of line
                    } else {
                        j++;
                    }
                }
                stop = Math.min(j, n);
            }
        }
        if (stop === -1) {
            i++;
            continue;
        }
        flushPlain(i);
        const chunk = src.slice(i, stop);
        code.push(isString ? chunk : blank(chunk));
        bare.push(blank(chunk));
        i = stop;
        plainStart = stop;
    }
    flushPlain(n);
    return { code: code.join(''), bare: bare.join('') };
}

/**
 * Iterate regex matches over `text`. When `bare` (the same text with strings blanked) is given,
 * matches that start inside a string literal are skipped.
 */
function* matches(re: RegExp, text: string, bare?: string): Generator<RegExpExecArray> {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
        if (m[0].length === 0) {
            re.lastIndex++;
        }
        if (bare !== undefined) {
            const start = m.index + (m[0].length - m[0].trimStart().length);
            if (bare[start] !== text[start]) {
                continue;
            }
        }
        yield m;
    }
}

const uniq = <T>(items: Iterable<T>): T[] => Array.from(new Set(items));

function capitalizedIdentifiers(bare: string): string[] {
    return uniq(Array.from(bare.matchAll(/\b[A-Z][A-Za-z0-9_]*\b/g), m => m[0]));
}

/** Parse imports and the symbol metadata needed for resolution from one file's contents. */
export function parseSource(rawContent: string, language: Language): ParsedSource {
    const content = rawContent.replace(/^\uFEFF/, ''); // a byte-order mark would hide a first-line import
    const opts = LEX[language];
    const { code, bare } = opts ? lex(content, opts) : { code: content, bare: content };

    if (isJsLike(language)) {
        return { imports: extractJs(code, bare, language), declared: [], refs: [] };
    }
    if (isCLike(language)) {
        return { imports: extractC(code, bare), declared: [], refs: [] };
    }
    switch (language) {
        case 'python':
            return { imports: extractPython(bare), declared: [], refs: [] };
        case 'java':
            return extractJava(code, bare);
        case 'kotlin':
            return extractKotlin(code, bare);
        case 'go':
            return extractGo(code, bare);
        case 'rust':
            return { imports: extractRust(bare), declared: [], refs: [] };
        case 'csharp':
            return extractCSharp(code, bare);
        case 'php':
            return extractPhp(code, bare);
        case 'ruby':
            return { imports: extractRuby(code, bare), declared: [], refs: [] };
        default:
            return { imports: [], declared: [], refs: [] };
    }
}

// ------------------------------------------------------------------ JS / TS
const JS_PATTERNS: Array<[RegExp, string]> = [
    // import x from 'm' / import { a, b as c } from 'm' / import * as ns from 'm' / import type { T } from 'm'
    [/(?<![\w$.])import\s+(?:type\s+)?[\w$*{}\s,]+?\s*\bfrom\s*(['"])([^'"\n]+)\1/g, 'import'],
    // import 'side-effect'
    [/(?<![\w$.])import\s*(['"])([^'"\n]+)\1/g, 'import'],
    // export * from 'm' / export { a } from 'm' / export * as ns from 'm'
    [/(?<![\w$.])export\s+(?:type\s+)?(?:\*\s*(?:as\s+[\w$]+\s*)?|\{[^}]*\}\s*)from\s*(['"])([^'"\n]+)\1/g, 'reexport'],
    // import('m')
    [/(?<![\w$.])import\s*\(\s*(['"`])([^'"`\n]+)\1\s*[,)]/g, 'dynamic'],
    // require('m')
    [/(?<![\w$.])require\s*\(\s*(['"`])([^'"`\n]+)\1\s*\)/g, 'require'],
];

function extractJs(code: string, bare: string, language: Language): ImportRef[] {
    const refs: ImportRef[] = [];
    for (const [re, kind] of JS_PATTERNS) {
        for (const m of matches(re, code, bare)) {
            if (!m[2].includes('${')) {
                refs.push({ module: m[2], names: [], kind });
            }
        }
    }
    if (language === 'vue' || language === 'svelte') {
        for (const m of matches(/<script\b[^>]*\bsrc\s*=\s*(['"])([^'"]+)\1/g, code, bare)) {
            refs.push({ module: m[2], names: [], kind: 'import' });
        }
    }
    return dedupeRefs(refs);
}

// ------------------------------------------------------------------ Python
function pythonNames(list: string): string[] {
    return list
        .replace(/[()\\]/g, ' ')
        .split(',')
        .map(item => item.trim().split(/\s+/)[0])
        .filter(name => name === '*' || /^[A-Za-z_]\w*$/.test(name));
}

function extractPython(bare: string): ImportRef[] {
    const refs: ImportRef[] = [];
    const fromRe = /^[ \t]*from[ \t]+(\.+[\w.]*|[A-Za-z_][\w.]*)[ \t]+import[ \t]*(\([^)]*\)|[^\n;]*(?:\\\n[^\n;]*)*)/gm;
    for (const m of matches(fromRe, bare)) {
        refs.push({ module: m[1], names: pythonNames(m[2]), kind: 'from' });
    }
    const importRe = /^[ \t]*import[ \t]+([^\n;]*(?:\\\n[^\n;]*)*)/gm;
    for (const m of matches(importRe, bare)) {
        for (const item of m[1].replace(/\\\n/g, ' ').split(',')) {
            const name = item.trim().split(/\s+/)[0];
            if (/^[A-Za-z_][\w.]*$/.test(name)) {
                refs.push({ module: name, names: [], kind: 'import' });
            }
        }
    }
    return dedupeRefs(refs);
}

// ------------------------------------------------------------------ Java / Kotlin
const JVM_KEYWORDS = new Set(['class', 'interface', 'enum', 'record', 'object', 'fun', 'extends', 'implements']);

function extractJava(code: string, bare: string): ParsedSource {
    const pkg = /^\s*package\s+([\w.]+)\s*;/m.exec(code)?.[1];
    const imports: ImportRef[] = [];
    for (const m of matches(/^\s*import\s+(static\s+)?([\w.]+?)(\.\*)?\s*;/gm, code, bare)) {
        if (m[3]) {
            imports.push({ module: `${m[2]}.*`, names: [], kind: 'wildcard' });
        } else {
            imports.push({ module: m[2], names: [], kind: m[1] ? 'static' : 'import' });
        }
    }
    const declared = uniq(
        Array.from(bare.matchAll(/(?:\b(?:class|interface|enum|record)|@interface)\s+([A-Za-z_]\w*)/g), m => m[1])
            .filter(name => !JVM_KEYWORDS.has(name))
    );
    return { imports: dedupeRefs(imports), package: pkg, declared, refs: capitalizedIdentifiers(withoutHeader(bare)) };
}

function extractKotlin(code: string, bare: string): ParsedSource {
    const pkg = /^\s*package\s+([\w.`]+)/m.exec(code)?.[1]?.replace(/`/g, '');
    const imports: ImportRef[] = [];
    for (const m of matches(/^[ \t]*import[ \t]+([\w.`]+?)(\.\*)?(?:[ \t]+as[ \t]+[\w`]+)?[ \t]*;?[ \t]*$/gm, code, bare)) {
        const module = m[1].replace(/`/g, '');
        imports.push(m[2]
            ? { module: `${module}.*`, names: [], kind: 'wildcard' }
            : { module, names: [], kind: 'import' });
    }
    const declared = Array.from(bare.matchAll(/\b(?:class|interface|object|typealias)\s+([A-Za-z_]\w*)/g), m => m[1]);
    // Top-level functions and properties (declared at column 0) can be imported by name.
    for (const m of bare.matchAll(/^(?:[a-z]+[ \t]+)*(?:fun|val|var)[ \t]+(?:<[^>\n]*>[ \t]*)?(?:[\w.<>?]+\.)?([A-Za-z_]\w*)/gm)) {
        declared.push(m[1]);
    }
    const body = withoutHeader(bare);
    const refs = capitalizedIdentifiers(body);
    for (const m of body.matchAll(/\b([a-z_]\w*)\s*\(/g)) {
        refs.push(m[1]);
    }
    return {
        imports: dedupeRefs(imports),
        package: pkg,
        declared: uniq(declared.filter(name => !JVM_KEYWORDS.has(name))),
        refs: uniq(refs),
    };
}

/** Drop package/import lines so imported names are not mistaken for same-package references. */
function withoutHeader(bare: string): string {
    return bare.replace(/^[ \t]*(?:package|import)\b[^\n]*/gm, '');
}

// ------------------------------------------------------------------ Go
function extractGo(code: string, bare: string): ParsedSource {
    const imports: ImportRef[] = [];
    const add = (alias: string | undefined, module: string) =>
        imports.push({ module, names: alias ? [alias] : [], kind: 'import' });
    for (const m of matches(/^[ \t]*import[ \t]+(?:([\w.]+)[ \t]+)?["`]([^"`\n]+)["`]/gm, code, bare)) {
        add(m[1], m[2]);
    }
    for (const block of matches(/^[ \t]*import[ \t]*\(([\s\S]*?)\)/gm, code, bare)) {
        for (const m of block[1].matchAll(/(?:^|\n)[ \t]*(?:([\w.]+)[ \t]+)?["`]([^"`\n]+)["`]/g)) {
            add(m[1], m[2]);
        }
    }
    const pkg = /^\s*package\s+(\w+)/m.exec(code)?.[1];
    const declared: string[] = [];
    for (const m of bare.matchAll(/^func[ \t]+([A-Za-z_]\w*)/gm)) {
        declared.push(m[1]);
    }
    for (const m of bare.matchAll(/^(?:type|var|const)[ \t]+([A-Za-z_]\w*)/gm)) {
        declared.push(m[1]);
    }
    for (const block of bare.matchAll(/^(?:type|var|const)[ \t]*\(([\s\S]*?)^\)/gm)) {
        for (const m of block[1].matchAll(/^[ \t]+([A-Za-z_]\w*)/gm)) {
            declared.push(m[1]);
        }
    }
    const body = bare.replace(/^[ \t]*import[ \t]*\([\s\S]*?\)/gm, '').replace(/^[ \t]*(?:package|import)\b[^\n]*/gm, '');
    const refs = uniq(Array.from(body.matchAll(/\b[A-Za-z_]\w*\b/g), m => m[0]));
    const qualifiedRefs = uniq(Array.from(body.matchAll(/\b([A-Za-z_]\w*)\.([A-Z]\w*)/g), m => `${m[1]}.${m[2]}`));
    return {
        imports: dedupeRefs(imports),
        package: pkg,
        declared: uniq(declared.filter(name => name !== '_' && name !== 'init' && name !== 'main')),
        refs,
        qualifiedRefs,
    };
}

// ------------------------------------------------------------------ Rust
/** Split on commas that are not nested inside braces. */
function splitTopLevel(text: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '{') {
            depth++;
        } else if (c === '}') {
            depth--;
        } else if (c === ',' && depth === 0) {
            parts.push(text.slice(start, i));
            start = i + 1;
        }
    }
    parts.push(text.slice(start));
    return parts.map(p => p.trim()).filter(Boolean);
}

/** Expand a use tree into full paths: `a::{b, c::d as e, f::*}` -> a::b, a::c::d, a::f::* */
export function expandRustUseTree(tree: string, prefix = ''): string[] {
    const join = (s: string) => (prefix ? `${prefix}::${s}` : s);
    let t = tree.replace(/\s+/g, ' ').trim().replace(/^::/, '');
    const brace = t.indexOf('{');
    if (brace !== -1 && t.endsWith('}')) {
        const head = t.slice(0, brace).replace(/::\s*$/, '').trim();
        const newPrefix = head ? join(head) : prefix;
        const out: string[] = [];
        for (const part of splitTopLevel(t.slice(brace + 1, -1))) {
            if (part === 'self') {
                if (newPrefix) {
                    out.push(newPrefix);
                }
            } else {
                out.push(...expandRustUseTree(part, newPrefix));
            }
        }
        return out;
    }
    t = t.replace(/\s+as\s+\w+$/, '').replace(/\s+/g, '');
    return t ? [join(t)] : [];
}

function extractRust(bare: string): ImportRef[] {
    const refs: ImportRef[] = [];
    for (const m of matches(/(?<![\w.:])use\s+([^;]+);/g, bare)) {
        if (!/^[\w\s:{},*]+$/.test(m[1].replace(/\bas\s+\w+/g, ''))) {
            continue;
        }
        for (const p of expandRustUseTree(m[1])) {
            refs.push({ module: p, names: [], kind: 'use' });
        }
    }
    for (const m of matches(/(?<![\w.:])mod\s+([A-Za-z_]\w*)\s*;/g, bare)) {
        refs.push({ module: m[1], names: [], kind: 'mod' });
    }
    for (const m of matches(/\bextern\s+crate\s+(\w+)/g, bare)) {
        refs.push({ module: m[1], names: [], kind: 'use' });
    }
    return dedupeRefs(refs);
}

// ------------------------------------------------------------------ C / C++
function extractC(code: string, bare: string): ImportRef[] {
    const refs: ImportRef[] = [];
    for (const m of matches(/^[ \t]*#[ \t]*(?:include|import|include_next)[ \t]*(?:"([^"\n]+)"|<([^>\n]+)>)/gm, code, bare)) {
        refs.push(m[1] !== undefined
            ? { module: m[1].trim(), names: [], kind: 'include' }
            : { module: m[2].trim(), names: [], kind: 'include_system' });
    }
    return dedupeRefs(refs);
}

// ------------------------------------------------------------------ C#
const CSHARP_KEYWORDS = new Set(['class', 'struct', 'interface', 'enum', 'record', 'where']);

function extractCSharp(code: string, bare: string): ParsedSource {
    const namespaces = uniq(Array.from(bare.matchAll(/\bnamespace\s+([\w.]+)/g), m => m[1]));
    const imports: ImportRef[] = [];
    for (const m of matches(/^[ \t]*(global[ \t]+)?using[ \t]+(static[ \t]+)?(?:(\w+)[ \t]*=[ \t]*)?([\w.]+)(?:<[^;\n]*>)?[ \t]*;/gm, code, bare)) {
        const kind = m[2] ? 'static' : m[3] ? 'alias' : 'using';
        imports.push({ module: m[4], names: m[1] ? ['global'] : [], kind });
    }
    const declared = uniq(
        Array.from(bare.matchAll(/\b(?:class|struct|interface|enum|record)\s+([A-Za-z_]\w*)/g), m => m[1])
            .filter(name => !CSHARP_KEYWORDS.has(name))
    );
    const body = bare
        .replace(/^[ \t]*(?:global[ \t]+)?using\b[^;\n]*;/gm, '')
        .replace(/\bnamespace\s+[\w.]+/g, '');
    return {
        imports: dedupeRefs(imports),
        package: namespaces[0],
        namespaces,
        declared,
        refs: capitalizedIdentifiers(body),
    };
}

// ------------------------------------------------------------------ PHP
const PHP_KEYWORDS = new Set(['class', 'interface', 'trait', 'enum', 'extends', 'implements']);

function phpUseItems(body: string): string[] {
    const t = body.replace(/\s+/g, ' ').trim();
    const brace = t.indexOf('{');
    if (brace !== -1) {
        const prefix = t.slice(0, brace).trim().replace(/\\$/, '');
        const inner = t.slice(brace + 1, t.lastIndexOf('}'));
        return inner.split(',').map(s => s.trim()).filter(Boolean)
            .map(s => `${prefix}\\${s.replace(/^(?:function|const)\s+/, '')}`);
    }
    return t.split(',').map(s => s.trim()).filter(Boolean);
}

function extractPhp(code: string, bare: string): ParsedSource {
    const pkg = /^\s*namespace\s+([\w\\]+)\s*[;{]/m.exec(code)?.[1];
    const imports: ImportRef[] = [];
    const traitRefs: string[] = [];
    for (const m of matches(/^[ \t]*use[ \t]+(function[ \t]+|const[ \t]+)?([^;(]+);/gm, code, bare)) {
        const kind = m[1] ? `use_${m[1].trim()}` : 'use';
        for (const item of phpUseItems(m[2])) {
            const name = item.replace(/\s+as\s+\w+$/i, '').trim().replace(/^\\/, '');
            if (!/^[\w\\]+$/.test(name)) {
                continue;
            }
            if (name.includes('\\')) {
                imports.push({ module: name, names: [], kind });
            } else {
                traitRefs.push(name); // `use SomeTrait;` inside a class body
            }
        }
    }
    for (const m of matches(/(?<![\w$])(?:require|include)(?:_once)?\b\s*\(?([^;]+?)\)?\s*;/g, code, bare)) {
        const expr = m[1];
        const literal = expr.match(/(['"])([^'"\n]+)\1/);
        if (!literal) {
            continue;
        }
        const fromDir = /__DIR__|dirname\s*\(\s*__FILE__\s*\)/.test(expr);
        imports.push({ module: literal[2], names: [], kind: fromDir ? 'require_dir' : 'require' });
    }
    const declared = Array.from(bare.matchAll(/\b(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/g), m => m[1])
        .filter(name => !PHP_KEYWORDS.has(name));
    for (const m of bare.matchAll(/^function\s+&?\s*([A-Za-z_]\w*)/gm)) {
        declared.push(m[1]);
    }
    const body = bare
        .replace(/^[ \t]*use\b[^;(]*;/gm, '')
        .replace(/\bnamespace\s+[\w\\]+/g, '');
    return {
        imports: dedupeRefs(imports),
        package: pkg,
        declared: uniq(declared),
        refs: uniq([...capitalizedIdentifiers(body), ...traitRefs]),
    };
}

// ------------------------------------------------------------------ Ruby
function extractRuby(code: string, bare: string): ImportRef[] {
    const refs: ImportRef[] = [];
    for (const m of matches(/(?<![\w.:])(require_relative|require|load)\b[ \t]*\(?[ \t]*(['"])([^'"\n]+)\2/g, code, bare)) {
        if (!m[3].includes('#{')) {
            refs.push({ module: m[3], names: [], kind: m[1] === 'require_relative' ? 'require_relative' : 'require' });
        }
    }
    for (const m of matches(/(?<![\w.:])autoload\b[ \t]*\(?[ \t]*:?\w+[ \t]*,[ \t]*(['"])([^'"\n]+)\1/g, code, bare)) {
        refs.push({ module: m[2], names: [], kind: 'require' });
    }
    return dedupeRefs(refs);
}

function dedupeRefs(refs: ImportRef[]): ImportRef[] {
    const seen = new Set<string>();
    return refs.filter(ref => {
        const key = `${ref.kind}\u0000${ref.module}\u0000${ref.names.join(',')}`;
        if (seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
}
