/**
 * Loads web-tree-sitter and the bundled WASM grammars, and parses source text into the
 * symbols and call sites the call graph needs.
 *
 * Everything is read as bytes through `fs` (no URLs, no `fetch`), so the same code loads on
 * Windows, macOS and Linux. Grammars load lazily, the first time a file of that language is
 * parsed; one parser per grammar is reused.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Language as TSLanguage, Parser as TSParser } from 'web-tree-sitter';
import { extractSymbols, ParsedSource, SyntaxNode } from './extractors';
import { GRAMMAR_WASM, GrammarId, grammarFor } from './languages';

/** Skip generated / amalgamated giants. */
export const MAX_PARSE_BYTES = 1_500_000;

/** Where `npm run compile` copies the grammar WASM files (next to the compiled code). */
export function defaultGrammarDir(): string {
    return path.join(__dirname, '..', 'grammars');
}

type WebTreeSitter = typeof import('web-tree-sitter');

let runtime: Promise<WebTreeSitter> | undefined;

function loadRuntime(): Promise<WebTreeSitter> {
    if (!runtime) {
        runtime = (async () => {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const wts: WebTreeSitter = require('web-tree-sitter');
            const wasmBinary = fs.readFileSync(require.resolve('web-tree-sitter/tree-sitter.wasm'));
            await wts.Parser.init({ wasmBinary } as object);
            return wts;
        })();
        runtime.catch(() => { runtime = undefined; });
    }
    return runtime;
}

export class SourceParser {
    private readonly languages = new Map<GrammarId, Promise<TSLanguage | null>>();
    private readonly parsers = new Map<GrammarId, TSParser>();
    /** Grammars that failed to load, with the reason (reported once). */
    readonly unavailable = new Map<GrammarId, string>();

    constructor(private readonly grammarDir: string = defaultGrammarDir()) {}

    private language(grammar: GrammarId): Promise<TSLanguage | null> {
        let lang = this.languages.get(grammar);
        if (!lang) {
            lang = (async () => {
                try {
                    const wts = await loadRuntime();
                    const bytes = fs.readFileSync(path.join(this.grammarDir, GRAMMAR_WASM[grammar]));
                    return await wts.Language.load(bytes);
                } catch (err) {
                    this.unavailable.set(grammar, err instanceof Error ? err.message : String(err));
                    return null;
                }
            })();
            this.languages.set(grammar, lang);
        }
        return lang;
    }

    private async parser(grammar: GrammarId): Promise<TSParser | null> {
        const existing = this.parsers.get(grammar);
        if (existing) {
            return existing;
        }
        const lang = await this.language(grammar);
        if (!lang) {
            return null;
        }
        const wts = await loadRuntime();
        const parser = new wts.Parser();
        parser.setLanguage(lang);
        this.parsers.set(grammar, parser);
        return parser;
    }

    /** Symbols and call sites of `content`, or null when the file's language is unsupported,
     *  its grammar failed to load, or it is too large. */
    async parse(filePath: string, content: string): Promise<ParsedSource | null> {
        const grammar = grammarFor(filePath);
        if (!grammar || content.length > MAX_PARSE_BYTES) {
            return null;
        }
        const parser = await this.parser(grammar);
        if (!parser) {
            return null;
        }
        const tree = parser.parse(content);
        if (!tree) {
            return null;
        }
        try {
            return extractSymbols(grammar, tree.rootNode as unknown as SyntaxNode);
        } finally {
            tree.delete(); // WASM memory is not garbage collected
        }
    }

    dispose(): void {
        for (const parser of this.parsers.values()) {
            parser.delete();
        }
        this.parsers.clear();
    }
}
