import * as vscode from 'vscode';
import { execFile } from 'child_process';
import {
    GitRemote,
    normalizeWebAppUrl,
    parseGitRemoteVerbose,
    selectGithubRepo,
} from './githubRemote';

export const OPEN_IN_CODEEXPLORER_COMMAND = 'codeExplorer.openInCodeExplorer';
const DEFAULT_WEB_APP_URL = 'https://code-explorer-rouge.vercel.app';

/** Minimal slice of the built-in Git extension API (vscode.git, API version 1). */
interface GitApi {
    getRepository(uri: vscode.Uri): { state: { remotes: { name: string; fetchUrl?: string; pushUrl?: string }[] } } | null;
}

class UserFacingError extends Error {}

export async function openInCodeExplorer(): Promise<void> {
    try {
        const folder = await pickWorkspaceFolder();
        if (!folder) {
            return;
        }

        const remotes = await getRemotes(folder);
        const selection = selectGithubRepo(remotes);
        if (selection.kind === 'no-remotes') {
            throw new UserFacingError(
                `CodeExplorer: "${folder.name}" has no git remotes. Push it to a public GitHub repository first.`
            );
        }
        if (selection.kind === 'not-github') {
            const listed = selection.remotes.map(r => `${r.name} (${r.url})`).join(', ');
            throw new UserFacingError(
                `CodeExplorer: "${folder.name}" has no GitHub remote. CodeExplorer only analyzes public github.com repositories. Remotes found: ${listed}`
            );
        }

        const configured = vscode.workspace
            .getConfiguration('codeExplorer')
            .get<string>('webAppUrl', DEFAULT_WEB_APP_URL);
        const webAppUrl = normalizeWebAppUrl(configured);
        if (!webAppUrl) {
            throw new UserFacingError(
                `CodeExplorer: the "codeExplorer.webAppUrl" setting must be an http(s) URL (got "${configured}").`
            );
        }

        // The web app has no deep-link for a repository yet, so hand the URL over via the clipboard.
        await vscode.env.clipboard.writeText(selection.repoUrl);
        const opened = await vscode.env.openExternal(vscode.Uri.parse(webAppUrl, true));
        if (!opened) {
            vscode.window.showWarningMessage(
                `CodeExplorer: could not open ${webAppUrl}. ${selection.repoUrl} is copied to your clipboard.`
            );
            return;
        }
        vscode.window.showInformationMessage(
            `Opened CodeExplorer. ${selection.repoUrl} is copied to your clipboard; paste it into the repository field to analyze it.`
        );
    } catch (err) {
        const message = err instanceof UserFacingError
            ? err.message
            : `CodeExplorer: failed to open the repository: ${err instanceof Error ? err.message : String(err)}`;
        vscode.window.showErrorMessage(message);
    }
}

async function pickWorkspaceFolder(): Promise<vscode.WorkspaceFolder | undefined> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length === 0) {
        vscode.window.showErrorMessage('CodeExplorer: open a folder that is a GitHub repository first.');
        return undefined;
    }
    if (folders.length === 1) {
        return folders[0];
    }
    return vscode.window.showWorkspaceFolderPick({
        placeHolder: 'Select the workspace folder to open in CodeExplorer',
    });
}

async function getRemotes(folder: vscode.WorkspaceFolder): Promise<GitRemote[]> {
    const fromApi = await getRemotesFromGitExtension(folder.uri);
    if (fromApi) {
        return fromApi;
    }
    return getRemotesFromCli(folder);
}

/** Returns undefined when the Git extension is unavailable or does not know this folder. */
async function getRemotesFromGitExtension(uri: vscode.Uri): Promise<GitRemote[] | undefined> {
    try {
        const extension = vscode.extensions.getExtension<{ getAPI(version: 1): GitApi }>('vscode.git');
        if (!extension) {
            return undefined;
        }
        const exports = extension.isActive ? extension.exports : await extension.activate();
        const repository = exports.getAPI(1).getRepository(uri);
        if (!repository) {
            return undefined;
        }
        return repository.state.remotes
            .map(r => ({ name: r.name, url: r.fetchUrl ?? r.pushUrl ?? '' }))
            .filter(r => r.url);
    } catch {
        return undefined;
    }
}

function getRemotesFromCli(folder: vscode.WorkspaceFolder): Promise<GitRemote[]> {
    if (folder.uri.scheme !== 'file') {
        return Promise.reject(new UserFacingError(
            `CodeExplorer: "${folder.name}" is not a local folder, so its git remote cannot be read.`
        ));
    }
    return new Promise((resolve, reject) => {
        execFile('git', ['remote', '-v'], { cwd: folder.uri.fsPath, timeout: 10000 }, (error, stdout, stderr) => {
            if (!error) {
                resolve(parseGitRemoteVerbose(stdout));
                return;
            }
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                reject(new UserFacingError('CodeExplorer: git was not found. Install git or enable the built-in Git extension.'));
            } else if (/not a git repository/i.test(stderr)) {
                reject(new UserFacingError(`CodeExplorer: "${folder.name}" is not a git repository.`));
            } else {
                reject(new UserFacingError(`CodeExplorer: could not read git remotes for "${folder.name}": ${stderr.trim() || error.message}`));
            }
        });
    });
}
