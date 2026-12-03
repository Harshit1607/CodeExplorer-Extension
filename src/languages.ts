import * as path from 'path';

/** Language ids attached to every scanned file and sent to the graph webview. */
export type Language =
    | 'typescript'
    | 'javascript'
    | 'vue'
    | 'svelte'
    | 'python'
    | 'java'
    | 'kotlin'
    | 'go'
    | 'rust'
    | 'c'
    | 'cpp'
    | 'csharp'
    | 'php'
    | 'ruby';

export const LANGUAGE_BY_EXTENSION: Readonly<Record<string, Language>> = {
    '.ts': 'typescript',
    '.tsx': 'typescript',
    '.mts': 'typescript',
    '.cts': 'typescript',
    '.js': 'javascript',
    '.jsx': 'javascript',
    '.mjs': 'javascript',
    '.cjs': 'javascript',
    '.vue': 'vue',
    '.svelte': 'svelte',
    '.py': 'python',
    '.pyi': 'python',
    '.java': 'java',
    '.kt': 'kotlin',
    '.kts': 'kotlin',
    '.go': 'go',
    '.rs': 'rust',
    '.c': 'c',
    '.h': 'cpp',
    '.cc': 'cpp',
    '.cpp': 'cpp',
    '.cxx': 'cpp',
    '.c++': 'cpp',
    '.hpp': 'cpp',
    '.hh': 'cpp',
    '.hxx': 'cpp',
    '.h++': 'cpp',
    '.ipp': 'cpp',
    '.inl': 'cpp',
    '.cs': 'csharp',
    '.php': 'php',
    '.rb': 'ruby',
};

export const SOURCE_EXTENSIONS: ReadonlySet<string> = new Set(Object.keys(LANGUAGE_BY_EXTENSION));

/** Language of a file path, or undefined when the extension is not a supported source file. */
export function languageForPath(filePath: string): Language | undefined {
    return LANGUAGE_BY_EXTENSION[path.extname(filePath).toLowerCase()];
}

/** Languages that share the JavaScript / TypeScript module resolver. */
export function isJsLike(language: Language): boolean {
    return language === 'typescript' || language === 'javascript' || language === 'vue' || language === 'svelte';
}

/** Languages that share the C / C++ #include resolver. */
export function isCLike(language: Language): boolean {
    return language === 'c' || language === 'cpp';
}

/** JVM languages share one class index, so Kotlin can import Java classes and vice versa. */
export function isJvm(language: Language): boolean {
    return language === 'java' || language === 'kotlin';
}
