import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
    normalizeGithubRemote,
    normalizeWebAppUrl,
    parseGitRemoteVerbose,
    selectGithubRepo,
} from '../githubRemote';

const CANONICAL = 'https://github.com/Harshit1607/CodeExplorer';

test('normalizeGithubRemote accepts common HTTPS and SSH remote forms', () => {
    const inputs = [
        'https://github.com/Harshit1607/CodeExplorer',
        'https://github.com/Harshit1607/CodeExplorer.git',
        'https://github.com/Harshit1607/CodeExplorer/',
        'https://github.com/Harshit1607/CodeExplorer.git/',
        'http://github.com/Harshit1607/CodeExplorer',
        'https://www.github.com/Harshit1607/CodeExplorer',
        'https://GitHub.com/Harshit1607/CodeExplorer.git',
        'https://user:ghp_token@github.com/Harshit1607/CodeExplorer.git',
        'git@github.com:Harshit1607/CodeExplorer.git',
        'git@github.com:Harshit1607/CodeExplorer',
        'git@github.com:/Harshit1607/CodeExplorer.git',
        'github.com:Harshit1607/CodeExplorer.git',
        'ssh://git@github.com/Harshit1607/CodeExplorer.git',
        'ssh://git@github.com:22/Harshit1607/CodeExplorer.git',
        'ssh://git@ssh.github.com:443/Harshit1607/CodeExplorer.git',
        'git+ssh://git@github.com/Harshit1607/CodeExplorer.git',
        'git://github.com/Harshit1607/CodeExplorer.git',
        '  git@github.com:Harshit1607/CodeExplorer.git\n',
    ];
    for (const input of inputs) {
        assert.equal(normalizeGithubRemote(input), CANONICAL, input);
    }
});

test('normalizeGithubRemote keeps dots, dashes and underscores in repo names', () => {
    assert.equal(normalizeGithubRemote('git@github.com:my-org/my.repo_name.git'), 'https://github.com/my-org/my.repo_name');
    assert.equal(normalizeGithubRemote('https://github.com/a/b.github.io'), 'https://github.com/a/b.github.io');
});

test('normalizeGithubRemote rejects non-GitHub and malformed remotes', () => {
    const inputs = [
        '',
        '   ',
        'https://gitlab.com/owner/repo.git',
        'git@gitlab.com:owner/repo.git',
        'https://github.example.com/owner/repo.git',
        'https://notgithub.com/owner/repo',
        'https://github.com/owner',
        'https://github.com/owner/repo/tree/main',
        'https://github.com/-owner/repo',
        'https://github.com/owner/..',
        'ftp://github.com/owner/repo',
        'file:///home/me/repo.git',
        '/home/me/repo.git',
        'C:\\code\\repo',
        '../relative/repo',
    ];
    for (const input of inputs) {
        assert.equal(normalizeGithubRemote(input), null, input);
    }
});

test('parseGitRemoteVerbose reads fetch URLs and de-duplicates remotes', () => {
    const output = [
        'origin\tgit@github.com:o/r.git (fetch)',
        'origin\tgit@github.com:o/r-push.git (push)',
        'upstream\thttps://github.com/up/r.git (fetch)',
        'upstream\thttps://github.com/up/r.git (push)',
        '',
    ].join('\n');
    assert.deepEqual(parseGitRemoteVerbose(output), [
        { name: 'origin', url: 'git@github.com:o/r.git' },
        { name: 'upstream', url: 'https://github.com/up/r.git' },
    ]);
    assert.deepEqual(parseGitRemoteVerbose(''), []);
});

test('selectGithubRepo prefers origin, then the first GitHub remote', () => {
    const upstream = { name: 'upstream', url: 'https://github.com/up/r.git' };
    const origin = { name: 'origin', url: 'git@github.com:o/r.git' };
    const mirror = { name: 'mirror', url: 'https://gitlab.com/o/r.git' };

    assert.deepEqual(selectGithubRepo([upstream, origin]), { kind: 'github', remote: origin, repoUrl: 'https://github.com/o/r' });

    const gitlabOrigin = { name: 'origin', url: 'https://gitlab.com/o/r.git' };
    assert.deepEqual(selectGithubRepo([gitlabOrigin, upstream]), { kind: 'github', remote: upstream, repoUrl: 'https://github.com/up/r' });

    assert.deepEqual(selectGithubRepo([]), { kind: 'no-remotes' });
    assert.deepEqual(selectGithubRepo([mirror, gitlabOrigin]), { kind: 'not-github', remotes: [gitlabOrigin, mirror] });
});

test('normalizeWebAppUrl accepts only http(s) URLs', () => {
    assert.equal(normalizeWebAppUrl('https://code-explorer-rouge.vercel.app'), 'https://code-explorer-rouge.vercel.app/');
    assert.equal(normalizeWebAppUrl(' http://localhost:5173 '), 'http://localhost:5173/');
    assert.equal(normalizeWebAppUrl('javascript:alert(1)'), null);
    assert.equal(normalizeWebAppUrl('not a url'), null);
    assert.equal(normalizeWebAppUrl(''), null);
});
