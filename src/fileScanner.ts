import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

const IGNORE_DIRS = new Set([
    'node_modules', '.git', 'dist', 'build', 'out',
    '.next', 'coverage', '__pycache__', '.venv', 'venv',
    '.idea', '.vscode', 'vendor', 'target'
]);

const SOURCE_EXTENSIONS = new Set([
    '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
    '.py', '.java', '.go', '.rs', '.vue', '.svelte'
]);

export interface FileInfo {
    path: string;
    relativePath: string;
    language: string;
    imports: string[];
    resolvedImports: string[];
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
    private fileMap: Map<string, string> = new Map();

    constructor(workspaceRoot: string) {
        this.workspaceRoot = workspaceRoot;
    }

    async scan(): Promise<ScanResult> {
        if (this.cachedResult) {
            return this.cachedResult;
        }

        const files = new Map<string, FileInfo>();
        const fileList: string[] = [];

        await this.scanDirectory(this.workspaceRoot, files, fileList);
        this.buildFileMap(fileList);

        for (const [filePath, fileInfo] of files) {
            this.resolveImports(fileInfo);
        }

        const importedBy = this.buildImportedByMap(files);

        this.cachedResult = { files, fileList, importedBy };
        return this.cachedResult;
    }

    clearCache(): void {
        this.cachedResult = null;
        this.fileMap.clear();
    }

    private async scanDirectory(
        dir: string,
        files: Map<string, FileInfo>,
        fileList: string[]
    ): Promise<void> {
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
                    await this.scanDirectory(fullPath, files, fileList);
                }
            } else if (entry.isFile()) {
                const ext = path.extname(entry.name).toLowerCase();
                if (SOURCE_EXTENSIONS.has(ext)) {
                    const relativePath = path.relative(this.workspaceRoot, fullPath)
                        .replace(/\\/g, '/');
                    fileList.push(relativePath);

                    const fileInfo = await this.analyzeFile(fullPath, relativePath);
                    files.set(relativePath, fileInfo);
                }
            }
        }
    }

    private async analyzeFile(fullPath: string, relativePath: string): Promise<FileInfo> {
        const ext = path.extname(fullPath).toLowerCase();
        const language = this.getLanguage(ext);

        let content: string;
        try {
            content = fs.readFileSync(fullPath, 'utf-8');
        } catch {
            content = '';
        }

        const imports = this.extractImports(content, language);

        return {
            path: fullPath,
            relativePath,
            language,
            imports,
            resolvedImports: [],
            externalImports: []
        };
    }

    private getLanguage(ext: string): string {
        const langMap: Record<string, string> = {
            '.ts': 'typescript',
            '.tsx': 'typescript',
            '.js': 'javascript',
            '.jsx': 'javascript',
            '.mjs': 'javascript',
            '.cjs': 'javascript',
            '.py': 'python',
            '.java': 'java',
            '.go': 'go',
            '.rs': 'rust',
            '.vue': 'vue',
            '.svelte': 'svelte'
        };
        return langMap[ext] || 'unknown';
    }

    private extractImports(content: string, language: string): string[] {
        const imports: string[] = [];

        if (['typescript', 'javascript', 'vue', 'svelte'].includes(language)) {
            // ES6 imports: import ... from '...'
            const esImportRegex = /import\s+(?:(?:\{[^}]*\}|\*\s+as\s+\w+|\w+)\s*,?\s*)*\s*from\s*['"]([^'"]+)['"]/g;
            let match;
            while ((match = esImportRegex.exec(content)) !== null) {
                imports.push(match[1]);
            }

            // Dynamic imports: import('...')
            const dynamicImportRegex = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
            while ((match = dynamicImportRegex.exec(content)) !== null) {
                imports.push(match[1]);
            }

            // require('...')
            const requireRegex = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
            while ((match = requireRegex.exec(content)) !== null) {
                imports.push(match[1]);
            }
        } else if (language === 'python') {
            // from ... import ...
            const fromImportRegex = /^from\s+([\w.]+)\s+import/gm;
            let match;
            while ((match = fromImportRegex.exec(content)) !== null) {
                imports.push(match[1]);
            }

            // import ...
            const importRegex = /^import\s+([\w.]+)/gm;
            while ((match = importRegex.exec(content)) !== null) {
                imports.push(match[1]);
            }
        } else if (language === 'go') {
            const goImportRegex = /import\s+(?:\(\s*([\s\S]*?)\s*\)|"([^"]+)")/g;
            let match;
            while ((match = goImportRegex.exec(content)) !== null) {
                if (match[1]) {
                    const multiImports = match[1].match(/"([^"]+)"/g);
                    if (multiImports) {
                        multiImports.forEach(imp => imports.push(imp.replace(/"/g, '')));
                    }
                } else if (match[2]) {
                    imports.push(match[2]);
                }
            }
        }

        return [...new Set(imports)];
    }

    private buildFileMap(fileList: string[]): void {
        this.fileMap.clear();

        for (const file of fileList) {
            const normalized = file.replace(/\\/g, '/');
            this.fileMap.set(normalized, file);

            const withoutExt = normalized.replace(/\.(ts|tsx|js|jsx|mjs|cjs)$/, '');
            if (!this.fileMap.has(withoutExt)) {
                this.fileMap.set(withoutExt, file);
            }

            const basename = path.basename(normalized);
            const basenameWithoutExt = basename.replace(/\.(ts|tsx|js|jsx|mjs|cjs)$/, '');
            if (basenameWithoutExt === 'index') {
                const dir = path.dirname(normalized);
                if (!this.fileMap.has(dir)) {
                    this.fileMap.set(dir, file);
                }
            }
        }
    }

    private resolveImports(fileInfo: FileInfo): void {
        const fileDir = path.dirname(fileInfo.relativePath).replace(/\\/g, '/');

        for (const imp of fileInfo.imports) {
            if (imp.startsWith('.')) {
                const resolved = this.resolveRelativeImport(imp, fileDir);
                if (resolved) {
                    fileInfo.resolvedImports.push(resolved);
                }
            } else if (imp.startsWith('@/') || imp.startsWith('~/')) {
                const resolved = this.resolveAliasImport(imp);
                if (resolved) {
                    fileInfo.resolvedImports.push(resolved);
                }
            } else {
                fileInfo.externalImports.push(imp);
            }
        }
    }

    private resolveRelativeImport(importPath: string, fromDir: string): string | null {
        const resolved = path.posix.normalize(path.posix.join(fromDir, importPath));

        if (this.fileMap.has(resolved)) {
            return this.fileMap.get(resolved)!;
        }

        const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs'];
        for (const ext of extensions) {
            if (this.fileMap.has(resolved + ext)) {
                return this.fileMap.get(resolved + ext)!;
            }
        }

        const indexPaths = ['/index.ts', '/index.tsx', '/index.js', '/index.jsx'];
        for (const idx of indexPaths) {
            if (this.fileMap.has(resolved + idx)) {
                return this.fileMap.get(resolved + idx)!;
            }
        }

        return null;
    }

    private resolveAliasImport(importPath: string): string | null {
        const withoutAlias = importPath.replace(/^[@~]\//, 'src/');

        if (this.fileMap.has(withoutAlias)) {
            return this.fileMap.get(withoutAlias)!;
        }

        const extensions = ['.ts', '.tsx', '.js', '.jsx'];
        for (const ext of extensions) {
            if (this.fileMap.has(withoutAlias + ext)) {
                return this.fileMap.get(withoutAlias + ext)!;
            }
        }

        return null;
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
