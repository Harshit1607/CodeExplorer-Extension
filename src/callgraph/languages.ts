/**
 * Which grammar parses a file, which language family a file belongs to (calls never resolve
 * across families), and what a path *is* (the product's own code, or tests / examples / docs /
 * generated output). Ported from the CodeExplorer web app's source_parser.py and
 * path_classifier.py.
 */
import * as path from 'path';

export type GrammarId = 'python' | 'javascript' | 'typescript' | 'tsx' | 'java' | 'rust' | 'cpp';

/** extension -> grammar id */
export const EXTENSION_GRAMMAR: Readonly<Record<string, GrammarId>> = {
    '.py': 'python', '.pyi': 'python',
    '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
    '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
    '.tsx': 'tsx',
    '.java': 'java',
    '.rs': 'rust',
    '.c': 'cpp', '.h': 'cpp', '.cc': 'cpp', '.cpp': 'cpp', '.cxx': 'cpp',
    '.hpp': 'cpp', '.hh': 'cpp', '.hxx': 'cpp', '.ipp': 'cpp',
};

/** grammar id -> wasm file name (as shipped by the grammar's npm package) */
export const GRAMMAR_WASM: Readonly<Record<GrammarId, string>> = {
    python: 'tree-sitter-python.wasm',
    javascript: 'tree-sitter-javascript.wasm',
    typescript: 'tree-sitter-typescript.wasm',
    tsx: 'tree-sitter-tsx.wasm',
    java: 'tree-sitter-java.wasm',
    rust: 'tree-sitter-rust.wasm',
    cpp: 'tree-sitter-cpp.wasm',
};

/** Human-readable language name shown in the call graph. */
const GRAMMAR_LANGUAGE: Readonly<Record<GrammarId, string>> = {
    python: 'Python',
    javascript: 'JavaScript',
    typescript: 'TypeScript',
    tsx: 'TypeScript',
    java: 'Java',
    rust: 'Rust',
    cpp: 'C/C++',
};

const FAMILY_BY_EXT: Record<string, string> = {};
for (const [family, exts] of Object.entries({
    python: ['.py', '.pyi'],
    javascript: ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte'],
    jvm: ['.java', '.kt', '.kts', '.scala'],
    rust: ['.rs'],
    cpp: ['.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh', '.hxx', '.ipp'],
    go: ['.go'],
})) {
    for (const ext of exts) {
        FAMILY_BY_EXT[ext] = family;
    }
}

function extOf(filePath: string): string {
    return path.posix.extname(filePath.replace(/\\/g, '/')).toLowerCase();
}

export function grammarFor(filePath: string): GrammarId | undefined {
    return EXTENSION_GRAMMAR[extOf(filePath)];
}

export function isCallGraphSource(filePath: string): boolean {
    return grammarFor(filePath) !== undefined;
}

export function languageName(filePath: string): string {
    const grammar = grammarFor(filePath);
    return grammar ? GRAMMAR_LANGUAGE[grammar] : 'Unknown';
}

/** A call written in one family never resolves to a function in another. */
export function languageFamily(filePath: string): string | undefined {
    return FAMILY_BY_EXT[extOf(filePath)];
}

// ----------------------------------------------------------------------------
// Path categories
// ----------------------------------------------------------------------------
export type PathCategory = 'primary' | 'test' | 'example' | 'docs' | 'generated';

const DIR_CATEGORIES: Record<Exclude<PathCategory, 'primary'>, string[]> = {
    test: ['test', 'tests', '__tests__', '__mocks__', 'spec', 'specs', 'e2e', 'testdata', 'test-data',
        'testing-data', 'fixture', 'fixtures', 'benchmark', 'benchmarks', 'benches', 'bench',
        'playwright', 'cypress'],
    example: ['example', 'examples', 'sample', 'samples', 'demo', 'demos', 'playground', 'playgrounds',
        'cookbook', 'tutorial', 'tutorials'],
    docs: ['doc', 'docs', 'documentation', 'docs_src', 'docs-src', 'website'],
    generated: ['__generated__', 'generated', 'gen-src'],
};
const DIR_LOOKUP = new Map<string, PathCategory>();
for (const [category, names] of Object.entries(DIR_CATEGORIES)) {
    for (const name of names) {
        DIR_LOOKUP.set(name, category as PathCategory);
    }
}

const GENERATED_FILE_RE = new RegExp(
    '(\\.gen\\.[cm]?[jt]sx?|\\.generated\\.\\w+|_pb2(_grpc)?\\.pyi?|\\.pb\\.(go|cc|h)|_grpc\\.pb\\.(go|cc|h)'
    + '|\\.pb\\.gw\\.go|_pb\\.[jt]s|_grpc_pb\\.[jt]s|\\.min\\.(js|css|mjs)|[-.]bundle\\.js|\\.g\\.dart|\\.freezed\\.dart'
    + '|_generated\\.\\w+|\\.designer\\.cs)$', 'i');
const TEST_FILE_RE = new RegExp(
    '^(test_.+\\.py|.+_test\\.py|conftest\\.py|.+_test\\.go|.+\\.(test|spec)\\.[cm]?[jt]sx?'
    + '|.+(Test|Tests|IT|Spec)\\.(java|kt|scala)|.+_spec\\.rb|.+_test\\.rb|.+Test\\.php'
    + '|.+_tests?\\.(rs|cc|cpp|c)|test_.+\\.(cc|cpp|c))$');
const EXAMPLE_FILE_RE = /^.+\.stories\.[cm]?[jt]sx?$/;

/**
 * primary | test | example | docs | generated for a workspace-relative path.
 * Generated file names win; otherwise the outermost categorised directory decides; then
 * test / story file names next to sources.
 */
export function classifyPath(filePath: string): PathCategory {
    const norm = filePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!norm) {
        return 'primary';
    }
    const parts = norm.split('/');
    const name = parts[parts.length - 1];
    if (GENERATED_FILE_RE.test(name)) {
        return 'generated';
    }
    for (const seg of parts.slice(0, -1)) {
        const category = DIR_LOOKUP.get(seg.toLowerCase());
        if (category) {
            return category;
        }
    }
    if (TEST_FILE_RE.test(name)) {
        return 'test';
    }
    if (EXAMPLE_FILE_RE.test(name)) {
        return 'example';
    }
    return 'primary';
}

export function isPrimary(filePath: string): boolean {
    return classifyPath(filePath) === 'primary';
}

/** Tests, examples and docs are hidden from the call graph by default. */
export function isSecondaryCategory(category: PathCategory): boolean {
    return category === 'test' || category === 'example' || category === 'docs';
}
