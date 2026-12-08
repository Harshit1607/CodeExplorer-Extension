import * as path from 'path';
import * as fs from 'fs';
import { ImportRef, ParsedSource, parseSource } from './importExtractor';
import { ImportResolver, ResolverFile, isConfigFile } from './importResolver';
import { Language, languageForPath } from './languages';

export const IGNORE_DIRS: ReadonlySet<string> = new Set([
    'node_modules', '.git', 'dist', 'build', 'out',
    '.next', 'coverage', '__pycache__', '.venv', 'venv',
    '.idea', '.vscode', 'vendor', 'target',
    'obj', '.gradle', '.mypy_cache', '.pytest_cache', '.tox', '.svelte-kit', '.nuxt',
]);

export interface FileInfo {
    path: string;
    relativePath: string;
    language: Language;
    /** Raw import specifiers as written in the source. */
    imports: string[];
    importRefs: ImportRef[];
    /** Workspace-relative paths of the project files this file depends on. */
    resolvedImports: string[];
    /** Import specifiers that point outside the workspace (packages, system headers, ...). */
    externalImports: string[];
}

export interface ScanResult {
    files: Map<string, FileInfo>;
    fileList: string[];
    importedBy: Map<string, string[]>;
}

export class FileScanner {
    private workspaceRoot: string;
    private cachedResult: ScanResult | null = null;

    constructor(workspaceRoot: string) {
        this.workspaceRoot = workspaceRoot;
    }

    async scan(): Promise<ScanResult> {
        if (this.cachedResult) {
            return this.cachedResult;
        }

        const files = new Map<string, FileInfo>();
        const parsed = new Map<string, ResolverFile>();
        const fileList: string[] = [];
        const configFiles: string[] = [];

        this.scanDirectory(this.workspaceRoot, files, parsed, fileList, configFiles);

        const resolver = new ImportResolver(this.workspaceRoot, parsed, configFiles);
        for (const [relativePath, fileInfo] of files) {
            const { resolved, external } = resolver.resolveFile(relativePath);
            fileInfo.resolvedImports = resolved;
            fileInfo.externalImports = external;
        }

        const importedBy = this.buildImportedByMap(files);

        this.cachedResult = { files, fileList, importedBy };
        return this.cachedResult;
    }

    clearCache(): void {
        this.cachedResult = null;
    }

    private scanDirectory(
        dir: string,
        files: Map<string, FileInfo>,
        parsed: Map<string, ResolverFile>,
        fileList: string[],
        configFiles: string[]
    ): void {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }

        for (const entry of entries) {
            const fullPath = path.join(dir, entry.name);

            if (entry.isDirectory()) {
                if (!IGNORE_DIRS.has(entry.name)) {
                    this.scanDirectory(fullPath, files, parsed, fileList, configFiles);
                }
                continue;
            }
            if (!entry.isFile()) {
                continue;
            }
            const relativePath = path.relative(this.workspaceRoot, fullPath).replace(/\\/g, '/');
            if (isConfigFile(entry.name)) {
                configFiles.push(relativePath);
            }
            const language = languageForPath(entry.name);
            if (!language) {
                continue;
            }
            fileList.push(relativePath);
            const source = this.analyzeFile(fullPath, language);
            parsed.set(relativePath, { language, parsed: source });
            files.set(relativePath, {
                path: fullPath,
                relativePath,
                language,
                imports: Array.from(new Set(source.imports.map(ref => ref.module))),
                importRefs: source.imports,
                resolvedImports: [],
                externalImports: []
            });
        }
    }

    private analyzeFile(fullPath: string, language: Language): ParsedSource {
        let content: string;
        try {
            content = fs.readFileSync(fullPath, 'utf-8');
        } catch {
            content = '';
        }
        return parseSource(content, language);
    }

    private buildImportedByMap(files: Map<string, FileInfo>): Map<string, string[]> {
        const importedBy = new Map<string, string[]>();

        for (const [filePath, fileInfo] of files) {
            for (const resolved of fileInfo.resolvedImports) {
                if (!importedBy.has(resolved)) {
                    importedBy.set(resolved, []);
                }
                importedBy.get(resolved)!.push(filePath);
            }
        }

        return importedBy;
    }
}
