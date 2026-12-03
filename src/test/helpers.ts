import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileScanner, ScanResult } from '../fileScanner';

const created: string[] = [];
process.on('exit', () => {
    for (const dir of created) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/** Write a small fixture workspace into a temporary directory and return its root. */
export function makeWorkspace(files: Record<string, string>): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codebase-explorer-test-'));
    created.push(root);
    for (const [rel, content] of Object.entries(files)) {
        const full = path.join(root, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
    }
    return root;
}

/** Scan a fixture workspace with the real FileScanner. */
export async function scan(files: Record<string, string>): Promise<ScanResult> {
    return new FileScanner(makeWorkspace(files)).scan();
}

/** Sorted resolved dependencies of one file. */
export function deps(result: ScanResult, file: string): string[] {
    const info = result.files.get(file);
    if (!info) {
        throw new Error(`${file} was not scanned; scanned: ${Array.from(result.files.keys()).join(', ')}`);
    }
    return [...info.resolvedImports].sort();
}

/** Sorted external imports of one file. */
export function externals(result: ScanResult, file: string): string[] {
    return [...(result.files.get(file)?.externalImports ?? [])].sort();
}
