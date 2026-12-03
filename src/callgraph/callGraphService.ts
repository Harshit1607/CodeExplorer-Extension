/**
 * Owns the workspace call graph inside VS Code: builds it lazily the first time it is asked
 * for (with progress), keeps parse results cached, and marks it stale when supported source
 * files change so the next request re-parses only what changed.
 */
import * as path from 'path';
import * as vscode from 'vscode';
import { FileScanner } from '../fileScanner';
import {
    CallGraphBuild, CallGraphIndex, CancelledError, DEFAULT_MAX_FILE_BYTES, DEFAULT_MAX_FILES,
} from './callGraphIndex';
import { EXTENSION_GRAMMAR } from './languages';
import { SourceParser } from './sourceParser';

/** Resolved imports from the file graph's scanner, so calls prefer functions in imported files. */
async function resolveImports(root: string): Promise<ReadonlyMap<string, readonly string[]>> {
    const scan = await new FileScanner(root).scan();
    const out = new Map<string, readonly string[]>();
    for (const [rel, info] of scan.files) {
        out.set(rel, info.resolvedImports);
    }
    return out;
}

export class CallGraphService implements vscode.Disposable {
    private readonly index = new CallGraphIndex(new SourceParser(), resolveImports);
    private readonly disposables: vscode.Disposable[] = [];
    private readonly changed = new vscode.EventEmitter<void>();
    /** Fires (debounced) when source files changed after a build. */
    readonly onDidChange = this.changed.event;

    private current?: CallGraphBuild;
    private currentRoot?: string;
    private dirty = true;
    private building?: Promise<CallGraphBuild | undefined>;
    private changeTimer?: NodeJS.Timeout;
    private reportedGrammars = new Set<string>();

    constructor() {
        const exts = Object.keys(EXTENSION_GRAMMAR).map(e => e.slice(1)).join(',');
        const watcher = vscode.workspace.createFileSystemWatcher(`**/*.{${exts}}`);
        const onFile = () => this.markDirty();
        this.disposables.push(
            watcher,
            watcher.onDidChange(onFile),
            watcher.onDidCreate(onFile),
            watcher.onDidDelete(onFile),
            vscode.workspace.onDidChangeConfiguration(e => {
                if (e.affectsConfiguration('codeExplorer.callGraph')) {
                    this.markDirty();
                }
            }),
            vscode.workspace.onDidChangeWorkspaceFolders(() => {
                this.index.clear();
                this.markDirty();
            }),
            this.changed,
        );
    }

    get workspaceRoot(): string | undefined {
        return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    }

    /** Workspace-relative path with `/` separators, or undefined outside the workspace. */
    relativePath(fsPath: string): string | undefined {
        const root = this.workspaceRoot;
        if (!root) {
            return undefined;
        }
        const rel = path.relative(root, fsPath);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
            return undefined;
        }
        return rel.replace(/\\/g, '/');
    }

    markDirty(): void {
        this.dirty = true;
        if (this.changeTimer) {
            clearTimeout(this.changeTimer);
        }
        this.changeTimer = setTimeout(() => this.changed.fire(), 1000);
    }

    /** The up-to-date call graph, building or refreshing it first when needed.
     *  Rebuilds when `priorityFiles` are not in the current graph, so they get parsed first.
     *  Undefined when no folder is open or the build was cancelled. */
    async get(priorityFiles: readonly string[] = []): Promise<CallGraphBuild | undefined> {
        const root = this.workspaceRoot;
        if (!root) {
            return undefined;
        }
        const covers = (build: CallGraphBuild) => priorityFiles.every(f => build.files.has(f));
        if (this.building) {
            const joined = await this.building;
            if (!joined || covers(joined)) {
                return joined;
            }
        }
        if (this.current && !this.dirty && this.currentRoot === root && covers(this.current)) {
            return this.current;
        }
        if (!this.building) {
            this.building = this.build(root, priorityFiles).finally(() => { this.building = undefined; });
        }
        return this.building;
    }

    private async build(root: string, priorityFiles: readonly string[]): Promise<CallGraphBuild | undefined> {
        const config = vscode.workspace.getConfiguration('codeExplorer.callGraph');
        const maxFiles = config.get<number>('maxFiles', DEFAULT_MAX_FILES);
        const maxFileBytes = config.get<number>('maxFileSizeKB', DEFAULT_MAX_FILE_BYTES / 1024) * 1024;
        this.dirty = false;
        const first = !this.current || this.currentRoot !== root;
        try {
            const result = await vscode.window.withProgress(
                {
                    location: first ? vscode.ProgressLocation.Notification : vscode.ProgressLocation.Window,
                    title: 'Building call graph',
                    cancellable: first,
                },
                (progress, token) => {
                    let last = 0;
                    return this.index.build({ root, maxFiles, maxFileBytes, priorityFiles }, {
                        report: (done, total) => {
                            const pct = total ? Math.floor((done / total) * 100) : 100;
                            progress.report({ message: `${done}/${total} files`, increment: pct - last });
                            last = pct;
                        },
                        get isCancellationRequested() {
                            return token.isCancellationRequested;
                        },
                    });
                },
            );
            this.current = result;
            this.currentRoot = root;
            this.reportProblems(result);
            return result;
        } catch (err) {
            this.dirty = true;
            if (err instanceof CancelledError) {
                return undefined;
            }
            throw err;
        }
    }

    private reportProblems(build: CallGraphBuild): void {
        const failed = Object.entries(build.stats.unavailableGrammars)
            .filter(([grammar]) => !this.reportedGrammars.has(grammar));
        if (failed.length > 0) {
            failed.forEach(([grammar]) => this.reportedGrammars.add(grammar));
            console.error('Codebase Explorer: call graph grammars failed to load:', failed);
            vscode.window.showWarningMessage(
                `Codebase Explorer: the call graph could not load the ${failed.map(f => f[0]).join(', ')} grammar(s); those files are left out.`,
            );
        }
    }

    dispose(): void {
        if (this.changeTimer) {
            clearTimeout(this.changeTimer);
        }
        this.disposables.forEach(d => d.dispose());
    }
}
