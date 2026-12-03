/**
 * Pure helpers for turning git remotes into a canonical GitHub repository URL.
 * No `vscode` import, so this module can be unit-tested with plain Node.
 */

export interface GitRemote {
    name: string;
    url: string;
}

export type RepoSelection =
    | { kind: 'github'; remote: GitRemote; repoUrl: string }
    | { kind: 'no-remotes' }
    | { kind: 'not-github'; remotes: GitRemote[] };

const GITHUB_HOSTS = new Set(['github.com', 'www.github.com', 'ssh.github.com']);
const URL_SCHEMES = new Set(['https:', 'http:', 'ssh:', 'git:', 'git+ssh:', 'ssh+git:', 'git+https:']);
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const REPO_RE = /^[\w.-]+$/;

/**
 * Normalize a git remote URL (HTTPS, SSH, scp-like `git@github.com:o/r.git`, git://)
 * to `https://github.com/<owner>/<repo>`. Returns null for anything that is not a
 * github.com repository remote. Credentials, ports and a trailing `.git` or `/` are dropped.
 */
export function normalizeGithubRemote(raw: string): string | null {
    const input = (raw || '').trim();
    if (!input) {
        return null;
    }

    let host: string;
    let path: string;

    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
        let url: URL;
        try {
            url = new URL(input);
        } catch {
            return null;
        }
        if (!URL_SCHEMES.has(url.protocol.toLowerCase())) {
            return null;
        }
        host = url.hostname;
        try {
            path = decodeURIComponent(url.pathname);
        } catch {
            return null;
        }
    } else {
        // scp-like syntax: [user@]host:path
        const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/.exec(input);
        if (!scp) {
            return null;
        }
        host = scp[1];
        path = scp[2];
    }

    if (!GITHUB_HOSTS.has(host.toLowerCase())) {
        return null;
    }

    const segments = path.replace(/^\/+/, '').replace(/\/+$/, '').split('/');
    if (segments.length !== 2) {
        return null;
    }
    const owner = segments[0];
    const repo = segments[1].replace(/\.git$/i, '');
    if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === '.' || repo === '..') {
        return null;
    }
    return `https://github.com/${owner}/${repo}`;
}

/** Parse `git remote -v` output into unique remotes (fetch URL preferred). */
export function parseGitRemoteVerbose(output: string): GitRemote[] {
    const byName = new Map<string, string>();
    for (const line of output.split(/\r?\n/)) {
        const m = /^(\S+)\s+(\S+)(?:\s+\((fetch|push)\))?\s*$/.exec(line.trim());
        if (!m) {
            continue;
        }
        const [, name, url, kind] = m;
        if (!byName.has(name) || kind === 'fetch') {
            byName.set(name, url);
        }
    }
    return [...byName.entries()].map(([name, url]) => ({ name, url }));
}

/** Pick the GitHub repo for a set of remotes: `origin` first, then the first GitHub remote. */
export function selectGithubRepo(remotes: GitRemote[]): RepoSelection {
    if (remotes.length === 0) {
        return { kind: 'no-remotes' };
    }
    const ordered = [
        ...remotes.filter(r => r.name === 'origin'),
        ...remotes.filter(r => r.name !== 'origin'),
    ];
    for (const remote of ordered) {
        const repoUrl = normalizeGithubRemote(remote.url);
        if (repoUrl) {
            return { kind: 'github', remote, repoUrl };
        }
    }
    return { kind: 'not-github', remotes: ordered };
}

/** Validate the configured web app base URL; returns a normalized http(s) URL string or null. */
export function normalizeWebAppUrl(raw: string): string | null {
    const input = (raw || '').trim();
    let url: URL;
    try {
        url = new URL(input);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        return null;
    }
    return url.toString();
}
