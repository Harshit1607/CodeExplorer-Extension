/**
 * Resolve extracted import references to files inside the workspace, per language.
 *
 * Ported from the CodeExplorer web app (server/app/services/import_resolver.py) and extended:
 *
 *   JS / TS     relative paths with extension probing (incl. TS ESM `./x.js` -> `x.ts`), index files,
 *               tsconfig/jsconfig `baseUrl` + `paths` (following `extends`), workspace packages
 *               (package.json `workspaces`, pnpm-workspace.yaml, lerna.json)
 *   Python      dotted modules by their importable names (src/ and project-dir aware), relative imports with
 *               levels (`from ..core import X`), submodule imports (`from pkg import mod`)
 *   Java/Kotlin fully-qualified names via each file's `package`, static & wildcard imports, plus
 *               same-package references (no import needed); Java and Kotlin share one index
 *   Go          import paths under a go.mod module, narrowed to the files declaring the used symbols
 *   Rust        `mod foo;` declarations and `use crate::/self::/super::` paths, including other
 *               crates of the same Cargo workspace
 *   C / C++     `#include "..."` relative to the including file, then by path suffix;
 *               `<...>` includes only when they match a project header (e.g. <fmt/core.h>)
 *   C#          `using` namespaces narrowed to the files declaring referenced types, `using static`,
 *               aliases, `global using`, and same/enclosing-namespace references
 *   PHP         `use` by declared namespace, composer.json PSR-4 autoload, path suffix;
 *               `require`/`include` paths (incl. `__DIR__ . '/x.php'`)
 *   Ruby        `require_relative`, and `require` of project files (lib/ layout)
 *
 * Anything unresolved is reported as external.
 */
import * as fs from 'fs';
import * as path from 'path';
import { ImportRef, ParsedSource } from './importExtractor';
import { Language, isCLike, isJsLike, isJvm } from './languages';

const posix = path.posix;

export interface ResolverFile {
    language: Language;
    parsed: ParsedSource;
}

export interface Resolution {
    resolved: string[];
    external: string[];
}

/** File names (or patterns) of the project manifests the resolver reads. */
export function isConfigFile(name: string): boolean {
    return CONFIG_NAMES.has(name) || /^tsconfig\..+\.json$/.test(name);
}

const CONFIG_NAMES = new Set([
    'tsconfig.json', 'jsconfig.json', 'package.json', 'pnpm-workspace.yaml', 'lerna.json',
    'Cargo.toml', 'go.mod', 'composer.json', 'pyproject.toml', 'setup.cfg',
]);

const JS_RESOLVE_EXTS = ['', '.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte'];
const JS_INDEX = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].map(e => `/index${e}`);
const JS_ESM_SWAP: Record<string, string[]> = {
    '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'],
};
const MAX_PACKAGE_FILES = 20;

function commonPrefixLen(a: string, b: string): number {
    const pa = a.split('/');
    const pb = b.split('/');
    let n = 0;
    while (n < pa.length && n < pb.length && pa[n] === pb[n]) {
        n++;
    }
    return n;
}

/** The candidate sharing the longest directory prefix with `current` (shorter paths win ties). */
function closest(candidates: Iterable<string>, current: string): string | undefined {
    let best: string | undefined;
    let bestScore = -1;
    for (const c of Array.from(candidates).sort()) {
        const score = commonPrefixLen(c, current) * 10000 - c.length;
        if (best === undefined || score > bestScore) {
            best = c;
            bestScore = score;
        }
    }
    return best;
}

/** Parse tsconfig-style JSON with comments and trailing commas. */
export function parseJsonc(text: string): any {
    const noComments = text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str) => str ?? '');
    return JSON.parse(noComments.replace(/,(\s*[}\]])/g, '$1'));
}

function globToRegExp(glob: string): RegExp {
    const g = glob.replace(/^\.\//, '').replace(/\/+$/, '');
    let re = '';
    for (let i = 0; i < g.length; i++) {
        const c = g[i];
        if (c === '*' && g[i + 1] === '*') {
            re += '.*';
            i++;
            if (g[i + 1] === '/') {
                re += '/?';
                i++;
            }
        } else if (c === '*') {
            re += '[^/]*';
        } else if (c === '?') {
            re += '[^/]';
        } else {
            re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        }
    }
    return new RegExp(`^${re}$`);
}

const intersects = (a: Iterable<string>, b: Set<string>): boolean => {
    for (const x of a) {
        if (b.has(x)) {
            return true;
        }
    }
    return false;
};

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
    const list = map.get(key);
    if (list) {
        list.push(value);
    } else {
        map.set(key, [value]);
    }
}

interface JsConfig {
    dir: string;          // workspace-relative directory of the config file ('' for the root)
    pathsBase: string;    // directory `paths` targets resolve against
    baseUrl?: string;     // directory bare specifiers resolve against, when baseUrl is set
    patterns: Array<{ pattern: string; targets: string[] }>;
}

interface JsPackage {
    name: string;
    dir: string;
    manifest: any;
}

interface TsOptions {
    baseUrl?: string;                                         // absolute
    paths?: { map: Record<string, string[]>; dir: string };   // dir absolute
}

export class ImportResolver {
    private readonly paths: Set<string>;
    private readonly pathList: string[];
    private readonly phpPathsLower: Array<[string, string]>;
    private readonly rubyPaths: string[];
    private readonly refSets = new Map<string, Set<string>>();
    private readonly declaredSets = new Map<string, Set<string>>();

    // Python
    private readonly pyModules = new Map<string, string[]>();
    // JS / TS
    private readonly jsConfigs: JsConfig[] = [];
    private readonly jsPackages: JsPackage[] = [];
    // JVM
    private readonly jvmClasses = new Map<string, string>();
    private readonly jvmPackages = new Map<string, string[]>();
    // Go
    private readonly goModules: Array<{ path: string; dir: string }> = [];
    private readonly goDirs = new Map<string, string[]>();
    // Rust
    private readonly rustCrates = new Map<string, string>(); // crate dir -> crate name
    private readonly rustTargetRoots = new Map<string, string[]>(); // crate dir -> explicit target files
    private readonly rustCrateByName = new Map<string, string>();
    private readonly rustModOf = new Map<string, [string, string[]]>();
    private readonly rustFiles = new Map<string, string>(); // `${crateDir}\0${mod::path}` -> file
    // C / C++
    private readonly cppByName = new Map<string, string[]>();
    // C#
    private readonly csNamespaces = new Map<string, string[]>();
    private readonly csTypes = new Map<string, string[]>();
    private readonly csGlobalUsings: ImportRef[] = [];
    // PHP
    private readonly phpSymbols = new Map<string, string>(); // lower-cased fqn -> file
    private readonly phpNamespaces = new Map<string, string[]>();
    private readonly psr4: Array<{ prefix: string; dirs: string[] }> = [];

    /**
     * @param root         absolute workspace root
     * @param files        workspace-relative posix path -> parsed file
     * @param configFiles  workspace-relative posix paths of project manifests (see isConfigFile)
     */
    constructor(
        private readonly root: string,
        private readonly files: Map<string, ResolverFile>,
        private readonly configFiles: string[] = [],
    ) {
        this.paths = new Set(files.keys());
        this.pathList = Array.from(this.paths);
        this.phpPathsLower = this.pathList.filter(p => p.endsWith('.php')).map(p => [p.toLowerCase(), p]);
        this.rubyPaths = this.pathList.filter(p => p.endsWith('.rb'));
        for (const [p, f] of files) {
            const declared = new Set(f.parsed.declared);
            this.declaredSets.set(p, declared);
            this.refSets.set(p, new Set(f.parsed.refs.filter(r => !declared.has(r))));
        }
        this.buildPythonIndex();
        this.buildJsConfig();
        this.buildJvmIndex();
        this.buildGoIndex();
        this.buildRustIndex();
        this.buildCppIndex();
        this.buildCSharpIndex();
        this.buildPhpIndex();
    }

    // ------------------------------------------------------------------ API
    resolveFile(filePath: string): Resolution {
        const file = this.files.get(filePath);
        if (!file) {
            return { resolved: [], external: [] };
        }
        const resolved: string[] = [];
        const external: string[] = [];
        const lang = file.language;

        if (lang === 'csharp') {
            this.resolveCSharp(filePath, file, resolved, external);
        } else {
            for (const ref of file.parsed.imports) {
                const targets = this.resolveRef(filePath, lang, ref);
                if (targets === null) {
                    if (ref.kind !== 'mod') {
                        external.push(ref.module);
                    }
                } else {
                    resolved.push(...targets);
                }
            }
            if (isJvm(lang)) {
                resolved.push(...this.jvmSamePackage(filePath, file));
            } else if (lang === 'go') {
                resolved.push(...this.goSamePackage(filePath, file));
            } else if (lang === 'php') {
                resolved.push(...this.phpSameNamespace(filePath, file));
            }
        }

        return {
            resolved: Array.from(new Set(resolved.filter(r => r !== filePath))),
            external: Array.from(new Set(external)),
        };
    }

    /** Files an import resolves to; [] when it is a project import with no file edge; null when external. */
    private resolveRef(filePath: string, lang: Language, ref: ImportRef): string[] | null {
        const one = (r: string | undefined | null): string[] | null => (r ? [r] : null);
        if (isJsLike(lang)) {
            return one(this.js(filePath, ref.module));
        }
        if (isCLike(lang)) {
            return one(this.cpp(filePath, ref));
        }
        switch (lang) {
            case 'python': return this.python(filePath, ref);
            case 'java':
            case 'kotlin': return this.jvm(filePath, ref);
            case 'go': return this.go(filePath, ref);
            case 'rust': return one(this.rust(filePath, ref));
            case 'php': return this.php(filePath, ref);
            case 'ruby': return one(this.ruby(filePath, ref));
            default: return null;
        }
    }

    private readText(relPath: string): string | undefined {
        try {
            return fs.readFileSync(path.join(this.root, relPath), 'utf-8');
        } catch {
            return undefined;
        }
    }

    private configsNamed(test: (name: string) => boolean): string[] {
        return this.configFiles.filter(p => test(posix.basename(p))).sort();
    }

    private toRel(abs: string): string {
        const rel = path.relative(this.root, abs).replace(/\\/g, '/');
        return rel === '' ? '' : rel;
    }

    // --------------------------------------------------------------- Python
    private buildPythonIndex(): void {
        const projectDirs = new Set([
            ...this.configsNamed(n => n === 'pyproject.toml' || n === 'setup.cfg'),
            ...this.pathList.filter(p => posix.basename(p) === 'setup.py'),
        ].map(p => (posix.dirname(p) === '.' ? '' : posix.dirname(p))));
        for (const [p, f] of this.files) {
            if (f.language !== 'python') {
                continue;
            }
            const parts = p.slice(0, p.lastIndexOf('.')).split('/');
            if (parts[parts.length - 1] === '__init__') {
                parts.pop();
            }
            // Keyed by the dotted path from each import root: the workspace root, a src/ dir or a Python project dir.
            for (let i = 0; i < parts.length; i++) {
                if (i === 0 || parts[i - 1] === 'src' || projectDirs.has(parts.slice(0, i).join('/'))) {
                    pushTo(this.pyModules, parts.slice(i).join('.'), p);
                }
            }
        }
    }

    private isPyPackage(dir: string): boolean {
        return this.paths.has(`${dir}/__init__.py`) || this.paths.has(`${dir}/__init__.pyi`);
    }

    private pyPackageFile(dirParts: string[]): string | undefined {
        const base = dirParts.join('/');
        if (!base) {
            return undefined;
        }
        return [`${base}.py`, `${base}/__init__.py`, `${base}.pyi`, `${base}/__init__.pyi`].find(c => this.paths.has(c));
    }

    private python(filePath: string, ref: ImportRef): string[] | null {
        const module = ref.module;
        const names = ref.names.filter(n => n !== '*');
        const found = (list: Array<string | undefined>) => list.filter((f): f is string => !!f);
        if (module.startsWith('.')) {
            const level = module.length - module.replace(/^\.+/, '').length;
            const rest = module.slice(level).split('.').filter(Boolean);
            let base = filePath.split('/').slice(0, -1);
            for (let i = 0; i < level - 1; i++) {
                base = base.slice(0, -1);
            }
            const out = found(names.map(n => this.pyPackageFile([...base, ...rest, n])));
            if (out.length) {
                return out;
            }
            const f = this.pyPackageFile([...base, ...rest]);
            return f ? [f] : null;
        }
        // absolute: prefer `pkg.submodule` for `from pkg import submodule`; the directory above the
        // importer's outermost package (its script dir) is on sys.path ahead of the import roots
        let dir = posix.dirname(filePath) === '.' ? '' : posix.dirname(filePath);
        while (dir && this.isPyPackage(dir)) {
            dir = posix.dirname(dir) === '.' ? '' : posix.dirname(dir);
        }
        const scriptDir = dir ? dir.split('/') : undefined;
        const lookup = (dotted: string) => (scriptDir && this.pyPackageFile([...scriptDir, ...dotted.split('.')]))
            || closest(this.pyModules.get(dotted) ?? [], filePath);
        const out = found(names.map(n => lookup(`${module}.${n}`)));
        if (out.length) {
            return out;
        }
        const f = lookup(module);
        return f ? [f] : null;
    }

    // ------------------------------------------------------------ JS / TS
    private buildJsConfig(): void {
        for (const cfg of this.configsNamed(n => n === 'tsconfig.json' || n === 'jsconfig.json' || /^tsconfig\..+\.json$/.test(n))) {
            const opts = this.loadTsOptions(path.join(this.root, cfg), new Set());
            if (!opts || (opts.baseUrl === undefined && !opts.paths)) {
                continue;
            }
            const dir = posix.dirname(cfg) === '.' ? '' : posix.dirname(cfg);
            const baseUrl = opts.baseUrl !== undefined ? this.toRel(opts.baseUrl) : undefined;
            const pathsBase = baseUrl ?? (opts.paths ? this.toRel(opts.paths.dir) : dir);
            const patterns = Object.entries(opts.paths?.map ?? {})
                .filter(([, targets]) => Array.isArray(targets))
                .map(([pattern, targets]) => ({ pattern, targets: targets.filter(t => typeof t === 'string') }))
                // exact patterns first, then the longest prefix before `*` (TypeScript's precedence)
                .sort((a, b) => {
                    const ka = a.pattern.includes('*') ? a.pattern.indexOf('*') : Infinity;
                    const kb = b.pattern.includes('*') ? b.pattern.indexOf('*') : Infinity;
                    return kb - ka;
                });
            this.jsConfigs.push({ dir, pathsBase, baseUrl, patterns });
        }
        // nearest config first
        this.jsConfigs.sort((a, b) => b.dir.length - a.dir.length);
        this.buildJsPackages();
    }

    /** compilerOptions.baseUrl / paths of a tsconfig, following `extends` chains. */
    private loadTsOptions(absFile: string, seen: Set<string>): TsOptions | undefined {
        if (seen.has(absFile)) {
            return undefined;
        }
        seen.add(absFile);
        let cfg: any;
        try {
            cfg = parseJsonc(fs.readFileSync(absFile, 'utf-8'));
        } catch {
            return undefined;
        }
        const dir = path.dirname(absFile);
        let result: TsOptions = {};
        const ext = cfg?.extends;
        for (const spec of (Array.isArray(ext) ? ext : ext ? [ext] : [])) {
            if (typeof spec !== 'string') {
                continue;
            }
            const baseFile = this.resolveTsExtends(spec, dir);
            const base = baseFile ? this.loadTsOptions(baseFile, seen) : undefined;
            if (base) {
                result = { ...result, ...base };
            }
        }
        const opts = cfg?.compilerOptions ?? {};
        if (typeof opts.baseUrl === 'string') {
            result.baseUrl = path.resolve(dir, opts.baseUrl);
        }
        if (opts.paths && typeof opts.paths === 'object') {
            result.paths = { map: opts.paths, dir };
        }
        return result;
    }

    private resolveTsExtends(spec: string, fromDir: string): string | undefined {
        const candidatesFor = (p: string) => [p, `${p}.json`, path.join(p, 'tsconfig.json')];
        const isFile = (p: string) => {
            try {
                return fs.statSync(p).isFile();
            } catch {
                return false;
            }
        };
        if (spec.startsWith('.') || path.isAbsolute(spec)) {
            return candidatesFor(path.resolve(fromDir, spec)).find(isFile);
        }
        // package specifier: look in node_modules up to the workspace root
        let dir = fromDir;
        for (;;) {
            const hit = candidatesFor(path.join(dir, 'node_modules', spec)).find(isFile);
            if (hit) {
                return hit;
            }
            const parent = path.dirname(dir);
            if (parent === dir || !(dir + path.sep).startsWith(this.root + path.sep)) {
                return undefined;
            }
            dir = parent;
        }
    }

    private buildJsPackages(): void {
        const manifests: Array<{ dir: string; json: any }> = [];
        for (const p of this.configsNamed(n => n === 'package.json')) {
            try {
                manifests.push({ dir: posix.dirname(p) === '.' ? '' : posix.dirname(p), json: JSON.parse(this.readText(p) ?? '') });
            } catch {
                // ignore malformed manifests
            }
        }

        // Workspace declarations: package.json `workspaces`, pnpm-workspace.yaml, lerna.json `packages`.
        const workspaces: Array<{ root: string; globs: string[] }> = [];
        for (const { dir, json } of manifests) {
            const ws = json?.workspaces;
            const globs = Array.isArray(ws) ? ws : Array.isArray(ws?.packages) ? ws.packages : [];
            if (globs.length) {
                workspaces.push({ root: dir, globs });
            }
        }
        for (const p of this.configsNamed(n => n === 'pnpm-workspace.yaml')) {
            const globs = parsePnpmWorkspace(this.readText(p) ?? '');
            if (globs.length) {
                workspaces.push({ root: posix.dirname(p) === '.' ? '' : posix.dirname(p), globs });
            }
        }
        for (const p of this.configsNamed(n => n === 'lerna.json')) {
            try {
                const globs = parseJsonc(this.readText(p) ?? '{}')?.packages;
                if (Array.isArray(globs) && globs.length) {
                    workspaces.push({ root: posix.dirname(p) === '.' ? '' : posix.dirname(p), globs });
                }
            } catch {
                // ignore
            }
        }

        const inWorkspace = (dir: string): boolean => workspaces.some(({ root, globs }) => {
            if (dir === root) {
                return true;
            }
            if (root && !dir.startsWith(root + '/')) {
                return false;
            }
            const rel = root ? dir.slice(root.length + 1) : dir;
            let included = false;
            for (const glob of globs.filter((g): g is string => typeof g === 'string')) {
                if (glob.startsWith('!')) {
                    if (globToRegExp(glob.slice(1)).test(rel)) {
                        return false;
                    }
                } else if (globToRegExp(glob).test(rel)) {
                    included = true;
                }
            }
            return included;
        });

        for (const { dir, json } of manifests) {
            const name = json?.name;
            // Without any workspace declaration every named package.json counts (web app behaviour).
            if (typeof name === 'string' && name && (workspaces.length === 0 || inWorkspace(dir))) {
                this.jsPackages.push({ name, dir, manifest: json });
            }
        }
        // longest names first so `@scope/pkg-extra` is not matched by `@scope/pkg`
        this.jsPackages.sort((a, b) => b.name.length - a.name.length);
    }

    private jsProbe(base: string): string | undefined {
        let b = posix.normalize(base);
        if (b === '.' || b === '' || b.startsWith('../')) {
            return undefined;
        }
        b = b.replace(/^\.\//, '').replace(/\/$/, '');
        const candidates = JS_RESOLVE_EXTS.map(e => b + e).concat(JS_INDEX.map(i => b + i));
        const ext = posix.extname(b);
        const swap = JS_ESM_SWAP[ext];
        if (swap) { // TS ESM: import './x.js' refers to x.ts
            const stem = b.slice(0, -ext.length);
            candidates.push(...swap.map(e => stem + e));
        }
        return candidates.find(c => this.paths.has(c));
    }

    private js(filePath: string, rawModule: string): string | undefined {
        const module = rawModule.split('?')[0];
        const currentDir = posix.dirname(filePath);
        if (module.startsWith('.')) {
            return this.jsProbe(posix.join(currentDir, module));
        }
        if (module.startsWith('/')) {
            return this.jsProbe(module.slice(1));
        }

        // tsconfig / jsconfig paths & baseUrl (nearest applicable config first)
        for (const cfg of this.jsConfigs) {
            if (cfg.dir && !filePath.startsWith(cfg.dir + '/')) {
                continue;
            }
            for (const { pattern, targets } of cfg.patterns) {
                const star = pattern.indexOf('*');
                let wildcard: string | undefined;
                if (star === -1) {
                    if (module !== pattern) {
                        continue;
                    }
                } else {
                    const prefix = pattern.slice(0, star);
                    const suffix = pattern.slice(star + 1);
                    if (!module.startsWith(prefix) || !module.endsWith(suffix) || module.length < prefix.length + suffix.length) {
                        continue;
                    }
                    wildcard = module.slice(prefix.length, module.length - suffix.length);
                }
                for (const t of targets) {
                    const target = wildcard === undefined ? t : t.replace('*', wildcard);
                    const r = this.jsProbe(posix.join(cfg.pathsBase, target));
                    if (r) {
                        return r;
                    }
                }
            }
            if (cfg.baseUrl !== undefined) { // bare specifiers resolve against baseUrl only when it is set
                const r = this.jsProbe(posix.join(cfg.baseUrl, module));
                if (r) {
                    return r;
                }
            }
        }

        // Workspace packages: "@scope/pkg" or "@scope/pkg/sub"
        for (const pkg of this.jsPackages) {
            if (module === pkg.name || module.startsWith(pkg.name + '/')) {
                const r = this.jsPackageEntry(pkg, module.slice(pkg.name.length).replace(/^\//, ''));
                if (r) {
                    return r;
                }
            }
        }

        // Common alias conventions: "@/x" and "~/x" -> src/x
        if (module.startsWith('@/') || module.startsWith('~/')) {
            return this.jsProbe('src/' + module.slice(2)) ?? this.jsProbe(module.slice(2));
        }
        return undefined;
    }

    private jsPackageEntry(pkg: JsPackage, sub: string): string | undefined {
        const m = pkg.manifest ?? {};
        const targets: string[] = [];
        const exp = m.exports;
        const conditional = exp && typeof exp === 'object' && !Array.isArray(exp)
            && !Object.keys(exp).some(k => k.startsWith('.'));
        if (!sub) {
            targets.push(...exportTargets(typeof exp === 'string' || Array.isArray(exp) || conditional ? exp : exp?.['.']));
            for (const field of ['source', 'module', 'main', 'types', 'typings']) {
                if (typeof m[field] === 'string') {
                    targets.push(m[field]);
                }
            }
        } else if (exp && typeof exp === 'object' && !conditional) {
            for (const [key, value] of Object.entries(exp)) {
                if (key === `./${sub}`) {
                    targets.push(...exportTargets(value));
                } else if (key.includes('*')) {
                    const [prefix, suffix] = key.split('*', 2);
                    const want = `./${sub}`;
                    if (want.startsWith(prefix) && want.endsWith(suffix) && want.length >= prefix.length + suffix.length) {
                        const star = want.slice(prefix.length, want.length - suffix.length);
                        targets.push(...exportTargets(value).map(t => t.replace(/\*/g, star)));
                    }
                }
            }
        }
        for (const t of targets) {
            const r = this.jsProbe(posix.join(pkg.dir, t)) ?? this.jsProbe(posix.join(pkg.dir, buildOutputToSource(t)));
            if (r) {
                return r;
            }
        }
        const fallbacks = sub
            ? [posix.join(pkg.dir, sub), posix.join(pkg.dir, 'src', sub)]
            : [posix.join(pkg.dir, 'src/index'), posix.join(pkg.dir, 'index'), posix.join(pkg.dir, 'lib/index')];
        for (const base of fallbacks) {
            const r = this.jsProbe(base);
            if (r) {
                return r;
            }
        }
        return undefined;
    }

    // ----------------------------------------------------------------- JVM
    private buildJvmIndex(): void {
        for (const [p, f] of this.files) {
            if (!isJvm(f.language)) {
                continue;
            }
            const pkg = f.parsed.package ?? '';
            const stem = posix.basename(p).replace(/\.\w+$/, '');
            const q = (name: string) => (pkg ? `${pkg}.${name}` : name);
            pushTo(this.jvmPackages, pkg, p);
            this.jvmClasses.set(q(stem), p);
            if (f.language === 'kotlin') {
                this.jvmClasses.set(q(`${stem}Kt`), p); // facade class for top-level declarations
            }
            for (const name of f.parsed.declared) {
                if (!this.jvmClasses.has(q(name))) {
                    this.jvmClasses.set(q(name), p);
                }
            }
        }
    }

    private jvm(filePath: string, ref: ImportRef): string[] | null {
        let module = ref.module;
        if (module.endsWith('.*')) {
            const pkg = module.slice(0, -2);
            const files = this.jvmPackages.get(pkg);
            if (files) {
                // Only the files declaring a type this file actually uses.
                const refs = this.refSets.get(filePath) ?? new Set();
                return files.filter(f => f !== filePath && intersects(this.declaredSets.get(f) ?? [], refs)).sort();
            }
            module = pkg; // `import static a.b.Util.*`
        }
        const parts = module.split('.');
        while (parts.length) { // drop member / nested-class segments until a class matches
            const f = this.jvmClasses.get(parts.join('.'));
            if (f) {
                return [f];
            }
            parts.pop();
        }
        return null;
    }

    private jvmSamePackage(filePath: string, file: ResolverFile): string[] {
        const refs = this.refSets.get(filePath);
        if (!refs || refs.size === 0) {
            return [];
        }
        return (this.jvmPackages.get(file.parsed.package ?? '') ?? [])
            .filter(other => other !== filePath && intersects(this.declaredSets.get(other) ?? [], refs));
    }

    // ------------------------------------------------------------------ Go
    private buildGoIndex(): void {
        for (const p of this.configsNamed(n => n === 'go.mod')) {
            const mod = /^\s*module\s+("?)([^\s"]+)\1/m.exec(this.readText(p) ?? '')?.[2];
            if (mod) {
                this.goModules.push({ path: mod, dir: posix.dirname(p) === '.' ? '' : posix.dirname(p) });
            }
        }
        this.goModules.sort((a, b) => b.path.length - a.path.length);
        for (const [p, f] of this.files) {
            if (f.language === 'go') {
                pushTo(this.goDirs, posix.dirname(p), p);
            }
        }
    }

    private goPackageDir(filePath: string, importPath: string): string | undefined {
        if (importPath.startsWith('.')) {
            return posix.normalize(posix.join(posix.dirname(filePath), importPath));
        }
        for (const mod of this.goModules) {
            if (importPath === mod.path || importPath.startsWith(mod.path + '/')) {
                return posix.normalize(posix.join(mod.dir || '.', importPath.slice(mod.path.length)));
            }
        }
        return undefined;
    }

    private go(filePath: string, ref: ImportRef): string[] | null {
        const dir = this.goPackageDir(filePath, ref.module);
        const files = dir === undefined ? [] : (this.goDirs.get(dir) ?? [])
            .filter(f => f !== filePath && !f.endsWith('_test.go')).sort();
        if (!files.length) {
            return null;
        }
        const alias = ref.names[0];
        let wanted: Set<string> | undefined;
        if (alias === '.') {
            wanted = this.refSets.get(filePath);
        } else if (alias !== '_') {
            const qualifier = alias ?? this.files.get(files[0])?.parsed.package ?? posix.basename(ref.module);
            wanted = new Set((this.files.get(filePath)?.parsed.qualifiedRefs ?? [])
                .filter(q => q.startsWith(qualifier + '.'))
                .map(q => q.slice(qualifier.length + 1)));
        }
        if (wanted && wanted.size) {
            const used = files.filter(f => intersects(this.declaredSets.get(f) ?? [], wanted!));
            if (used.length) {
                return used;
            }
        }
        return files.slice(0, MAX_PACKAGE_FILES);
    }

    private goSamePackage(filePath: string, file: ResolverFile): string[] {
        const refs = this.refSets.get(filePath);
        if (!refs) {
            return [];
        }
        return (this.goDirs.get(posix.dirname(filePath)) ?? []).filter(other =>
            other !== filePath
            && this.files.get(other)?.parsed.package === file.parsed.package
            && intersects(this.declaredSets.get(other) ?? [], refs));
    }

    // ----------------------------------------------------------------- Rust
    private buildRustIndex(): void {
        for (const p of this.configsNamed(n => n === 'Cargo.toml')) {
            const rel = posix.dirname(p) === '.' ? '' : posix.dirname(p);
            const manifest = parseCargoManifest(this.readText(p) ?? '');
            const name = (manifest.name ?? posix.basename(rel || 'crate')).replace(/-/g, '_');
            this.rustCrates.set(rel, name);
            this.rustCrateByName.set(name, rel);
            // explicit target paths outside src/ (e.g. `[[bin]] path = "crates/core/main.rs"`)
            this.rustTargetRoots.set(rel, manifest.targetPaths
                .map(t => posix.normalize(t).replace(/^\.\//, ''))
                .filter(t => t.endsWith('.rs') && posix.dirname(t) !== '.' && posix.dirname(t) !== 'src'));
        }

        // module path for every .rs file: (crate_dir, ["a", "b"])
        for (const [p, f] of this.files) {
            if (f.language !== 'rust') {
                continue;
            }
            const crateDir = this.rustCrateDir(p);
            const rel = crateDir ? p.slice(crateDir.length + 1) : p;
            let parts = rel.slice(0, -3).split('/');
            let isCrateRoot = false;
            const target = (this.rustTargetRoots.get(crateDir) ?? [])
                .filter(t => t === rel || rel.startsWith(posix.dirname(t) + '/'))
                .sort((a, b) => posix.dirname(b).length - posix.dirname(a).length)[0];
            if (target === rel) {
                parts = [];
                isCrateRoot = true;
            } else if (target) {
                parts = rel.slice(posix.dirname(target).length + 1, -3).split('/');
            } else if (parts[0] === 'src') {
                parts = parts.slice(1);
                if (parts.length === 1 && (parts[0] === 'lib' || parts[0] === 'main')) {
                    isCrateRoot = true;
                }
                if (parts[0] === 'bin' && parts.length === 2) {
                    parts = []; // src/bin/x.rs is its own crate root
                }
            } else if (parts.length === 1) {
                parts = []; // build.rs: its own crate root
            } else {
                // tests/x.rs, examples/x.rs, benches/x.rs are crate roots; tests/common/mod.rs -> ["common"]
                parts = parts.length > 2 ? parts.slice(1) : [];
            }
            if (parts.length && ['mod', 'lib', 'main'].includes(parts[parts.length - 1])) {
                parts = parts.slice(0, -1);
            }
            this.rustModOf.set(p, [crateDir, parts]);
            const key = rustKey(crateDir, parts);
            if (isCrateRoot || !this.rustFiles.has(key)) {
                this.rustFiles.set(key, p); // src/lib.rs / src/main.rs win for the crate root
            }
        }
    }

    private rustCrateDir(p: string): string {
        let best = '';
        for (const d of this.rustCrates.keys()) {
            if ((d === '' || p.startsWith(d + '/')) && d.length >= best.length) {
                best = d;
            }
        }
        return best;
    }

    private rust(filePath: string, ref: ImportRef): string | undefined {
        const [crateDir, modpath] = this.rustModOf.get(filePath) ?? [this.rustCrateDir(filePath), []];
        const stem = posix.basename(filePath, '.rs');
        const isRootLike = ['mod', 'lib', 'main'].includes(stem) || filePath.includes('/bin/') || modpath.length === 0;

        if (ref.kind === 'mod') {
            const name = ref.module;
            const dir = posix.dirname(filePath);
            const here = isRootLike ? dir : posix.join(dir, stem);
            return [posix.join(here, `${name}.rs`), posix.join(here, name, 'mod.rs')]
                .map(c => posix.normalize(c))
                .find(c => this.paths.has(c));
        }

        let segs = ref.module.split('::').filter(Boolean);
        if (!segs.length) {
            return undefined;
        }
        const head = segs[0];
        let base: [string, string[]];
        if (head === 'crate') {
            base = [crateDir, []];
            segs = segs.slice(1);
        } else if (head === 'self') {
            base = [crateDir, modpath];
            segs = segs.slice(1);
        } else if (head === 'super') {
            let up = modpath;
            while (segs.length && segs[0] === 'super') {
                up = up.slice(0, -1);
                segs = segs.slice(1);
            }
            base = [crateDir, up];
        } else if (this.rustCrateByName.has(head)) { // another crate in this workspace
            base = [this.rustCrateByName.get(head)!, []];
            segs = segs.slice(1);
        } else if (this.rustFiles.has(rustKey(crateDir, [...modpath, head]))) { // 2018-style local module path
            base = [crateDir, modpath];
        } else {
            return undefined; // external crate (std, serde, ...)
        }

        segs = segs.filter(s => s !== '*');
        for (let k = segs.length; k >= 0; k--) { // longest module prefix that is a file
            const f = this.rustFiles.get(rustKey(base[0], [...base[1], ...segs.slice(0, k)]));
            if (f) {
                return f;
            }
        }
        return undefined;
    }

    // ------------------------------------------------------------------ C++
    private buildCppIndex(): void {
        for (const [p, f] of this.files) {
            if (isCLike(f.language)) {
                pushTo(this.cppByName, posix.basename(p), p);
            }
        }
    }

    private cpp(filePath: string, ref: ImportRef): string | undefined {
        const inc = ref.module.replace(/\\/g, '/');
        if (ref.kind === 'include') {
            const local = posix.normalize(posix.join(posix.dirname(filePath), inc));
            if (this.paths.has(local)) {
                return local;
            }
        }
        const cands = (this.cppByName.get(posix.basename(inc)) ?? []).filter(c => c === inc || c.endsWith('/' + inc));
        if (!cands.length) {
            return undefined;
        }
        if (ref.kind === 'include_system' && !inc.includes('/') && cands.length > 1) {
            return undefined; // <config.h>-style ambiguity: likely a system header
        }
        return closest(cands, filePath);
    }

    // ------------------------------------------------------------------- C#
    private buildCSharpIndex(): void {
        for (const [p, f] of this.files) {
            if (f.language !== 'csharp') {
                continue;
            }
            const namespaces = f.parsed.namespaces?.length ? f.parsed.namespaces : [''];
            for (const ns of namespaces) {
                pushTo(this.csNamespaces, ns, p);
                for (const name of f.parsed.declared) {
                    pushTo(this.csTypes, ns ? `${ns}.${name}` : name, p); // partial classes span files
                }
            }
            for (const ref of f.parsed.imports) {
                if (ref.names.includes('global')) {
                    this.csGlobalUsings.push(ref);
                }
            }
        }
    }

    private isNamespacePrefix(namespaces: Map<string, string[]>, name: string, sep: string): boolean {
        for (const ns of namespaces.keys()) {
            if (ns.startsWith(name + sep)) {
                return true;
            }
        }
        return false;
    }

    private resolveCSharp(filePath: string, file: ResolverFile, resolved: string[], external: string[]): void {
        const scopes = new Set<string>(['']);
        for (const ns of file.parsed.namespaces ?? []) {
            const parts = ns.split('.');
            for (let i = parts.length; i > 0; i--) {
                scopes.add(parts.slice(0, i).join('.'));
            }
        }
        const local = file.parsed.imports;
        const globals = this.csGlobalUsings.filter(g => !local.includes(g));
        for (const ref of [...local, ...globals]) {
            const types = this.csTypes.get(ref.module);
            if (ref.kind !== 'using' && types) {
                resolved.push(...types);
            } else if (this.csNamespaces.has(ref.module)) {
                scopes.add(ref.module);
            } else if (types) {
                resolved.push(...types);
            } else if (this.isNamespacePrefix(this.csNamespaces, ref.module, '.')) {
                // a project namespace that only contains nested namespaces: no file edge
            } else if (local.includes(ref)) {
                external.push(ref.module);
            }
        }
        const refs = this.refSets.get(filePath) ?? new Set();
        for (const ns of scopes) {
            for (const other of this.csNamespaces.get(ns) ?? []) {
                if (other !== filePath && intersects(this.declaredSets.get(other) ?? [], refs)) {
                    resolved.push(other);
                }
            }
        }
    }

    // ------------------------------------------------------------------ PHP
    private buildPhpIndex(): void {
        for (const [p, f] of this.files) {
            if (f.language !== 'php') {
                continue;
            }
            const ns = f.parsed.package ?? '';
            pushTo(this.phpNamespaces, ns, p);
            for (const name of f.parsed.declared) {
                const fq = (ns ? `${ns}\\${name}` : name).toLowerCase();
                if (!this.phpSymbols.has(fq)) {
                    this.phpSymbols.set(fq, p);
                }
            }
        }
        for (const p of this.configsNamed(n => n === 'composer.json')) {
            const dir = posix.dirname(p) === '.' ? '' : posix.dirname(p);
            let json: any;
            try {
                json = JSON.parse(this.readText(p) ?? '');
            } catch {
                continue;
            }
            for (const section of [json?.autoload, json?.['autoload-dev']]) {
                for (const [prefix, dirs] of Object.entries(section?.['psr-4'] ?? {})) {
                    const list = (Array.isArray(dirs) ? dirs : [dirs]).filter((d): d is string => typeof d === 'string');
                    this.psr4.push({ prefix, dirs: list.map(d => posix.join(dir || '.', d)) });
                }
            }
        }
        this.psr4.sort((a, b) => b.prefix.length - a.prefix.length);
    }

    private php(filePath: string, ref: ImportRef): string[] | null {
        if (ref.kind === 'require' || ref.kind === 'require_dir') {
            const r = this.phpRequire(filePath, ref);
            return r ? [r] : null;
        }
        const fq = ref.module.replace(/^\\/, '');
        const direct = this.phpSymbols.get(fq.toLowerCase());
        if (direct) {
            return [direct];
        }
        for (const { prefix, dirs } of this.psr4) {
            if (prefix && !fq.startsWith(prefix)) {
                continue;
            }
            const rel = fq.slice(prefix.length).replace(/\\/g, '/') + '.php';
            for (const d of dirs) {
                const cand = posix.normalize(posix.join(d, rel));
                if (this.paths.has(cand)) {
                    return [cand];
                }
            }
        }
        // Path suffix, case-insensitive (App\Models\User -> app/Models/User.php), at least two segments.
        const segs = fq.split('\\');
        for (let k = 0; k <= segs.length - 2; k++) {
            const tail = (segs.slice(k).join('/') + '.php').toLowerCase();
            const hits = this.phpPathsLower
                .filter(([lower]) => lower === tail || lower.endsWith('/' + tail))
                .map(([, original]) => original);
            if (hits.length) {
                return [closest(hits, filePath)!];
            }
        }
        if (this.phpNamespaces.has(fq) || this.isNamespacePrefix(this.phpNamespaces, fq, '\\')) {
            return []; // `use App\Models;` — a project namespace, no single file
        }
        return null;
    }

    private phpRequire(filePath: string, ref: ImportRef): string | undefined {
        const dir = posix.dirname(filePath);
        const mod = ref.module.replace(/\\/g, '/');
        const norm = (p: string) => posix.normalize(p).replace(/^\.\//, '');
        if (ref.kind === 'require_dir' || mod.startsWith('./') || mod.startsWith('../')) {
            const cand = norm(posix.join(dir, mod.replace(/^\/+/, '')));
            return this.paths.has(cand) ? cand : undefined;
        }
        for (const cand of [norm(posix.join(dir, mod)), norm(mod.replace(/^\/+/, ''))]) {
            if (this.paths.has(cand)) {
                return cand;
            }
        }
        const hits = this.pathList.filter(p => p.endsWith('/' + mod));
        return closest(hits, filePath);
    }

    private phpSameNamespace(filePath: string, file: ResolverFile): string[] {
        const refs = this.refSets.get(filePath);
        if (!refs || refs.size === 0) {
            return [];
        }
        return (this.phpNamespaces.get(file.parsed.package ?? '') ?? [])
            .filter(other => other !== filePath && intersects(this.declaredSets.get(other) ?? [], refs));
    }

    // ----------------------------------------------------------------- Ruby
    private ruby(filePath: string, ref: ImportRef): string | undefined {
        const mod = ref.module.replace(/\\/g, '/');
        const withRb = (p: string) => (p.endsWith('.rb') ? [p] : [p, `${p}.rb`]);
        const dir = posix.dirname(filePath);
        if (ref.kind === 'require_relative' || mod.startsWith('./') || mod.startsWith('../')) {
            return withRb(posix.normalize(posix.join(dir, mod))).find(c => this.paths.has(c));
        }
        const file = mod.endsWith('.rb') ? mod : `${mod}.rb`;
        for (const cand of [file, `lib/${file}`]) {
            if (this.paths.has(cand)) {
                return cand;
            }
        }
        // `require 'foo/bar'` from a gem-style lib/ directory anywhere in the workspace
        const rubyFiles = this.rubyPaths;
        const inLib = rubyFiles.filter(p => p.endsWith(`/lib/${file}`));
        if (inLib.length) {
            return closest(inLib, filePath);
        }
        if (mod.includes('/')) {
            return closest(rubyFiles.filter(p => p.endsWith('/' + file)), filePath);
        }
        return undefined;
    }
}

function rustKey(crateDir: string, parts: string[]): string {
    return `${crateDir}\u0000${parts.join('::')}`;
}

/**
 * Crate name (`[lib] name`, else `[package] name`) and explicit target paths
 * (`[lib]`, `[[bin]]`, `[[test]]`, `[[example]]`, `[[bench]]` `path = ...`) of a Cargo.toml,
 * without a TOML dependency.
 */
export function parseCargoManifest(toml: string): { name?: string; targetPaths: string[] } {
    let section = '';
    const names: Record<string, string> = {};
    const targetPaths: string[] = [];
    const targets = new Set(['lib', 'bin', 'test', 'example', 'bench']);
    for (const line of toml.split(/\r?\n/)) {
        const header = /^\s*\[\[?([^\]]+)\]\]?/.exec(line);
        if (header) {
            section = header[1].trim();
            continue;
        }
        const kv = /^\s*(name|path)\s*=\s*["']([^"']+)["']/.exec(line);
        if (!kv) {
            continue;
        }
        if (kv[1] === 'name' && (section === 'lib' || section === 'package') && !names[section]) {
            names[section] = kv[2];
        } else if (kv[1] === 'path' && targets.has(section)) {
            targetPaths.push(kv[2]);
        }
    }
    return { name: names.lib ?? names.package, targetPaths };
}

export function cargoCrateName(toml: string): string | undefined {
    return parseCargoManifest(toml).name;
}

/** `packages:` globs of a pnpm-workspace.yaml, without a YAML dependency. */
export function parsePnpmWorkspace(yaml: string): string[] {
    const globs: string[] = [];
    let inPackages = false;
    for (const line of yaml.split(/\r?\n/)) {
        if (/^packages\s*:/.test(line)) {
            inPackages = true;
            const inline = /\[(.*)\]/.exec(line);
            if (inline) {
                globs.push(...inline[1].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean));
                inPackages = false;
            }
            continue;
        }
        if (!inPackages) {
            continue;
        }
        const item = /^\s*-\s*(.+?)\s*(?:#.*)?$/.exec(line);
        if (item) {
            globs.push(item[1].replace(/^['"]|['"]$/g, ''));
        } else if (/^\S/.test(line)) {
            inPackages = false;
        }
    }
    return globs;
}

/** All path strings inside a package.json `exports` value (string, array or condition object). */
function exportTargets(value: unknown): string[] {
    if (typeof value === 'string') {
        return [value];
    }
    if (Array.isArray(value)) {
        return value.flatMap(exportTargets);
    }
    if (value && typeof value === 'object') {
        return Object.values(value).flatMap(exportTargets);
    }
    return [];
}

/** Map a build output path (dist/index.js, lib/index.d.ts) to its likely source (src/index). */
function buildOutputToSource(target: string): string {
    return target
        .replace(/^\.?\//, '')
        .replace(/^(?:dist|build|lib|out|esm|cjs)\//, 'src/')
        .replace(/\.d\.[mc]?ts$/, '')
        .replace(/\.(?:[mc]?js|jsx)$/, '');
}
