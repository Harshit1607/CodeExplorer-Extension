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
    '.py', '.java', '.go', '.rs', '.vue', '.svelte',
    '.c', '.cpp', '.h', '.hpp', '.cc', '.hh'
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
            '.svelte': 'svelte',
            '.c': 'cpp',
            '.cpp': 'cpp',
            '.cc': 'cpp',
            '.h': 'cpp',
            '.hpp': 'cpp',
            '.hh': 'cpp'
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
            const fromImportRegex = /^\s*from\s+([.\w]+)\s+import\s+(?:\(([^)]+)\)|([^\n]+))/gm;
            let match;
            while ((match = fromImportRegex.exec(content)) !== null) {
                const baseModule = match[1];
                const importedItemsStr = match[2] || match[3];
                if (importedItemsStr) {
                    const importedItems = importedItemsStr.split(',')
                        .map(m => m.trim().split(/\s+/)[0])
                        .filter(m => m && m !== '*' && !m.startsWith('#'));
                    
                    imports.push(baseModule);
                    importedItems.forEach(item => {
                        if (baseModule.endsWith('.')) {
                            imports.push(`${baseModule}${item}`);
                        } else {
                            imports.push(`${baseModule}.${item}`);
                        }
                    });
                }
            }

            // import ...
            const importRegex = /^\s*import\s+([\w.,\s]+)/gm;
            while ((match = importRegex.exec(content)) !== null) {
                const modules = match[1].split(',').map(m => m.trim().split(/\s+/)[0]);
                modules.forEach(m => {
                    if (m) imports.push(m);
                });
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
        } else if (language === 'java') {
            const javaImportRegex = /^\s*import\s+(?:static\s+)?([\w.*]+);/gm;
            let match;
            while ((match = javaImportRegex.exec(content)) !== null) {
                imports.push(match[1]);
            }
        } else if (language === 'rust') {
            const rustImportRegex = /^\s*use\s+([\w::{}*]+);/gm;
            let match;
            while ((match = rustImportRegex.exec(content)) !== null) {
                // Simplified: take the first part before :: or {
                const base = match[1].split('::')[0].split('{')[0];
                if (base) imports.push(base);
            }
        } else if (language === 'cpp') {
            const cppImportRegex = /^\s*#include\s+["<]([^">]+)[">]/gm;
            let match;
            while ((match = cppImportRegex.exec(content)) !== null) {
                imports.push(match[1]);
            }
        }

        return [...new Set(imports)];
    }

    private buildFileMap(fileList: string[]): void {
        this.fileMap.clear();

        const allExts = Array.from(SOURCE_EXTENSIONS);

        for (const file of fileList) {
            const normalized = file.replace(/\\/g, '/');
            this.fileMap.set(normalized, file);

            // Strip extension for mapping
            for (const ext of allExts) {
                if (normalized.endsWith(ext)) {
                    const withoutExt = normalized.slice(0, -ext.length);
                    if (!this.fileMap.has(withoutExt)) {
                        this.fileMap.set(withoutExt, file);
                    }
                    
                    const basename = path.basename(normalized);
                    const basenameWithoutExt = basename.slice(0, -ext.length);
                    if (basenameWithoutExt === 'index' || basenameWithoutExt === '__init__') {
                        const dir = path.dirname(normalized);
                        if (!this.fileMap.has(dir)) {
                            this.fileMap.set(dir, file);
                        }
                    }
                    break;
                }
            }
        }
    }

    private resolveImports(fileInfo: FileInfo): void {
        const fileDir = path.dirname(fileInfo.relativePath).replace(/\\/g, '/');

        for (const imp of fileInfo.imports) {
            let resolved: string | null = null;

            if (imp.startsWith('.')) {
                resolved = this.resolveRelativeImport(imp, fileDir, fileInfo.language);
            } else if (imp.startsWith('@/') || imp.startsWith('~/')) {
                resolved = this.resolveAliasImport(imp);
            } else if (['python', 'java'].includes(fileInfo.language) && (imp.includes('.') || imp.startsWith('.'))) {
                // Handle dot-notation imports for Python and Java
                let pathFromDots = imp;
                let dotsCount = 0;
                while (pathFromDots.startsWith('.')) {
                    dotsCount++;
                    pathFromDots = pathFromDots.substring(1);
                }
                
                pathFromDots = pathFromDots.replace(/\./g, '/');
                
                if (dotsCount > 0) {
                    // Relative import (Python style: .module, ..module)
                    // . -> ./
                    // .. -> ../
                    // ... -> ../../
                    let relativePath = '';
                    if (dotsCount === 1) {
                        relativePath = './' + pathFromDots;
                    } else {
                        for (let i = 0; i < dotsCount - 1; i++) {
                            relativePath += '../';
                        }
                        relativePath += pathFromDots;
                    }
                    resolved = this.resolveRelativeImport(relativePath, fileDir, fileInfo.language);
                } else {
                    // Absolute import from workspace root or search path
                    if (this.fileMap.has(pathFromDots)) {
                        resolved = this.fileMap.get(pathFromDots)!;
                    } else {
                        // Look for a partial match (e.g., if pathFromDots is 'app/api/search', find 'server/app/api/search')
                        const suffix = '/' + pathFromDots;
                        for (const [key, value] of this.fileMap.entries()) {
                            if (key.endsWith(suffix) || key === pathFromDots) {
                                resolved = value;
                                break;
                            }
                        }
                    }
                }
            } else {
                // Check if it matches a file directly from root (e.g. for C++ includes)
                if (this.fileMap.has(imp)) {
                    resolved = this.fileMap.get(imp)!;
                }
            }

            if (resolved) {
                fileInfo.resolvedImports.push(resolved);
            } else {
                fileInfo.externalImports.push(imp);
            }
        }
    }

    private resolveRelativeImport(importPath: string, fromDir: string, language: string): string | null {
        const resolved = path.posix.normalize(path.posix.join(fromDir, importPath));

        if (this.fileMap.has(resolved)) {
            return this.fileMap.get(resolved)!;
        }

        const extensions = Array.from(SOURCE_EXTENSIONS);
        for (const ext of extensions) {
            if (this.fileMap.has(resolved + ext)) {
                return this.fileMap.get(resolved + ext)!;
            }
        }

        const indexPaths = [
            '/index.ts', '/index.js', '/__init__.py', '/index.jsx', 
            '/index.tsx', '/main.go', '/mod.rs', '/index.vue'
        ];
        for (const idx of indexPaths) {
            if (this.fileMap.has(resolved + idx)) {
                return this.fileMap.get(resolved + idx)!;
            }
        }

        return null;
    }

    private resolveAliasImport(importPath: string): string | null {
        const withoutAlias = importPath.replace(/^[@~]\//, '');

        const exactPaths = [withoutAlias, 'src/' + withoutAlias, 'lib/' + withoutAlias, 'app/' + withoutAlias];
        const extensions = Array.from(SOURCE_EXTENSIONS);

        for (const p of exactPaths) {
            if (this.fileMap.has(p)) return this.fileMap.get(p)!;
            for (const ext of extensions) {
                if (this.fileMap.has(p + ext)) return this.fileMap.get(p + ext)!;
            }
            const indexPaths = ['/index.ts', '/index.js', '/__init__.py', '/index.jsx', '/index.tsx', '/main.go', '/mod.rs', '/index.vue'];
            for (const idx of indexPaths) {
                if (this.fileMap.has(p + idx)) return this.fileMap.get(p + idx)!;
            }
        }

        // Try partial matching
        const suffix = '/' + withoutAlias;
        for (const [key, value] of this.fileMap.entries()) {
            if (key.endsWith(suffix) || key === withoutAlias) {
                return value;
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
