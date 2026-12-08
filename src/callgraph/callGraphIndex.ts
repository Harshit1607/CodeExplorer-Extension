/**
 * Builds and caches the workspace call graph. Independent of the VS Code API so it can be
 * unit tested.
 *
 * Cost is bounded on large workspaces: the same directories the file graph skips are skipped,
 * at most `maxFiles` files are parsed (the files asked for first, then product code before
 * tests / examples / docs), files above `maxFileBytes` are skipped, and parse results are
 * cached by modification time and size so a rebuild only re-parses files that changed. Import
 * facts are read from each file as it is parsed and cached with the parse; imports are resolved
 * again only when the parsed files, their import facts or the project manifests change.
 */
import * as fs from 'fs';
import * as path from 'path';
import { IGNORE_DIRS } from '../fileScanner';
import { buildCallGraph } from './callGraphBuilder';
import { CallGraphQuery } from './callGraphQuery';
import { ParsedSource } from './extractors';
import { classifyPath, isCallGraphSource } from './languages';
import { SourceParser } from './sourceParser';

export const DEFAULT_MAX_FILES = 5000;
export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;

export interface IndexOptions {
    /** Absolute workspace root */
    root: string;
    maxFiles?: number;
    maxFileBytes?: number;
    /** Workspace-relative paths parsed before anything else (e.g. the active editor's file). */
    priorityFiles?: readonly string[];
}

export interface IndexStats {
    /** Supported source files found under the root */
    candidateFiles: number;
    /** Files parsed (or reused from the cache) into the graph */
    parsedFiles: number;
    /** Files re-parsed by this build */
    reparsedFiles: number;
    /** Files skipped for being larger than `maxFileBytes` */
    skippedLarge: number;
    /** True when `maxFiles` left files out */
    capped: boolean;
    /** Grammars that failed to load: grammar -> error */
    unavailableGrammars: Record<string, string>;
}

export interface CallGraphBuild {
    query: CallGraphQuery;
    /** Workspace-relative paths of the files selected for this build. */
    files: ReadonlySet<string>;
    stats: IndexStats;
}

/** Reads and resolves a file's imports; optional, sharpens call resolution. */
export interface ImportResolver<Facts = unknown> {
    /** True for project manifests (tsconfig.json, Cargo.toml, ...) the resolver reads. */
    isConfigFile?(name: string): boolean;
    /** What resolution needs to know about one file, read from its source when it is parsed. */
    extract(rel: string, content: string): Facts;
    /**
     * A resolver over the parsed files (workspace-relative path -> facts) and the project
     * manifests (workspace-relative paths). It returns the workspace-relative paths a file's
     * imports resolve to. Made again whenever the files, their facts or the manifests change.
     */
    against(root: string, files: ReadonlyMap<string, Facts>, configFiles: readonly string[]): (rel: string) => readonly string[];
}

export interface Progress {
    report(done: number, total: number): void;
    readonly isCancellationRequested?: boolean;
}

interface CandidateFile {
    rel: string;
    abs: string;
    size: number;
    mtimeMs: number;
}

interface CacheEntry {
    size: number;
    mtimeMs: number;
    parsed: ParsedSource | null;
    /** Import facts from the import resolver, and their serialized form to detect changes. */
    facts?: unknown;
    factsKey?: string;
    /** Resolved imports; cleared whenever the resolver is made again. */
    imports?: readonly string[];
}

export class CancelledError extends Error {
    constructor() {
        super('Call graph build cancelled');
    }
}

const YIELD_EVERY = 25;

function yieldToEventLoop(): Promise<void> {
    return new Promise(resolve => setImmediate(resolve));
}

export class CallGraphIndex {
    private readonly cache = new Map<string, CacheEntry>();
    /** Resolves imports for the parsed files and manifests it was made for. */
    private resolution?: { configKey: string; resolve: ReturnType<ImportResolver['against']> };

    constructor(
        private readonly parser: SourceParser = new SourceParser(),
        private readonly importResolver?: ImportResolver,
    ) {}

    /** Drop every cached parse result. */
    clear(): void {
        this.cache.clear();
        this.resolution = undefined;
    }

    async build(options: IndexOptions, progress?: Progress): Promise<CallGraphBuild> {
        const maxFiles = Math.max(1, options.maxFiles ?? DEFAULT_MAX_FILES);
        const maxFileBytes = Math.max(1, options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);

        const { sources: all, configs } = await this.walk(options.root);
        const small = all.filter(f => f.size <= maxFileBytes);
        const priority = new Map((options.priorityFiles ?? []).map((rel, i) => [rel, i]));
        const rank = (f: CandidateFile) => {
            const p = priority.get(f.rel);
            if (p !== undefined) {
                return p - priority.size;
            }
            return classifyPath(f.rel) === 'primary' ? 0 : 1;
        };
        small.sort((a, b) => rank(a) - rank(b) || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
        const selected = small.slice(0, maxFiles);

        const parsed = new Map<string, ParsedSource>();
        const live = new Set<string>();
        let reparsed = 0;
        let factsChanged = false;
        for (let i = 0; i < selected.length; i++) {
            if (progress?.isCancellationRequested) {
                throw new CancelledError();
            }
            const file = selected[i];
            live.add(file.rel);
            let entry = this.cache.get(file.rel);
            if (!entry || entry.size !== file.size || entry.mtimeMs !== file.mtimeMs) {
                const previousFacts = entry ? entry.factsKey : null;
                entry = { size: file.size, mtimeMs: file.mtimeMs, ...await this.parseFile(file) };
                factsChanged ||= entry.factsKey !== previousFacts;
                this.cache.set(file.rel, entry);
                reparsed++;
                if (reparsed % YIELD_EVERY === 0) {
                    progress?.report(i + 1, selected.length);
                    await yieldToEventLoop();
                }
            }
            if (entry.parsed) {
                parsed.set(file.rel, entry.parsed);
            }
        }
        progress?.report(selected.length, selected.length);
        for (const rel of [...this.cache.keys()]) {
            if (!live.has(rel)) {
                this.cache.delete(rel);
                factsChanged = true;
            }
        }

        const imports = new Map<string, readonly string[]>();
        if (this.importResolver) {
            let resolved = 0;
            try {
                // Resolving one file can depend on what other files declare (Java packages, Go
                // symbols, C# namespaces, ...), so any change to the facts makes a new resolver.
                const configKey = configs.map(c => `${c.rel}\0${c.size}\0${c.mtimeMs}`).join('\n');
                if (!this.resolution || factsChanged || this.resolution.configKey !== configKey) {
                    const facts = new Map<string, unknown>();
                    for (const file of selected) {
                        const entry = this.cache.get(file.rel)!;
                        entry.imports = undefined;
                        if (entry.facts !== undefined) {
                            facts.set(file.rel, entry.facts);
                        }
                    }
                    this.resolution = undefined;
                    const resolve = this.importResolver.against(options.root, facts, configs.map(c => c.rel));
                    this.resolution = { configKey, resolve };
                }
                for (const file of selected) {
                    const entry = this.cache.get(file.rel)!;
                    if (!entry.imports) {
                        entry.imports = this.resolution.resolve(file.rel);
                        if (++resolved % YIELD_EVERY === 0) {
                            await yieldToEventLoop();
                        }
                    }
                    imports.set(file.rel, entry.imports);
                }
            } catch (err) {
                console.error('Codebase Explorer: import resolution for the call graph failed:', err);
            }
        }

        const graph = buildCallGraph(parsed, imports);
        return {
            query: new CallGraphQuery(graph),
            files: live,
            stats: {
                candidateFiles: all.length,
                parsedFiles: parsed.size,
                reparsedFiles: reparsed,
                skippedLarge: all.length - small.length,
                capped: small.length > selected.length,
                unavailableGrammars: Object.fromEntries(this.parser.unavailable),
            },
        };
    }

    private async parseFile(file: CandidateFile): Promise<Pick<CacheEntry, 'parsed' | 'facts' | 'factsKey'>> {
        let content: string;
        try {
            content = await fs.promises.readFile(file.abs, 'utf-8');
        } catch (err) {
            console.error(`Codebase Explorer: could not read ${file.rel}:`, err);
            return { parsed: null };
        }
        let parsed: ParsedSource | null = null;
        try {
            parsed = await this.parser.parse(file.rel, content);
        } catch (err) {
            console.error(`Codebase Explorer: could not parse ${file.rel}:`, err);
        }
        if (!this.importResolver) {
            return { parsed };
        }
        try {
            const facts = this.importResolver.extract(file.rel, content);
            return { parsed, facts, factsKey: JSON.stringify(facts) ?? '' };
        } catch (err) {
            console.error(`Codebase Explorer: could not read the imports of ${file.rel}:`, err);
            return { parsed };
        }
    }

    /** Supported source files and, when the import resolver reads any, project manifests. */
    private async walk(root: string): Promise<{ sources: CandidateFile[]; configs: CandidateFile[] }> {
        const out: CandidateFile[] = [];
        const configs: CandidateFile[] = [];
        const isConfig = (name: string) => this.importResolver?.isConfigFile?.(name) ?? false;
        const dirs = [root];
        while (dirs.length > 0) {
            const dir = dirs.pop()!;
            let entries: fs.Dirent[];
            try {
                entries = await fs.promises.readdir(dir, { withFileTypes: true });
            } catch {
                continue;
            }
            for (const entry of entries) {
                const abs = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    if (!IGNORE_DIRS.has(entry.name)) {
                        dirs.push(abs);
                    }
                } else if (entry.isFile() && (isCallGraphSource(entry.name) || isConfig(entry.name))) {
                    try {
                        const stat = await fs.promises.stat(abs);
                        (isCallGraphSource(entry.name) ? out : configs).push({
                            rel: path.relative(root, abs).replace(/\\/g, '/'),
                            abs,
                            size: stat.size,
                            mtimeMs: stat.mtimeMs,
                        });
                    } catch {
                        // vanished while scanning
                    }
                }
            }
        }
        configs.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
        return { sources: out, configs };
    }
}
