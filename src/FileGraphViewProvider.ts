import * as vscode from 'vscode';
import * as path from 'path';
import { FileScanner, ScanResult } from './fileScanner';
import { buildGraphForFile, GraphData } from './graphDataBuilder';

export class FileGraphViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'codeExplorer.fileGraphView';

    private _view?: vscode.WebviewView;
    private _scanner?: FileScanner;
    private _scanResult?: ScanResult;
    private _extensionUri: vscode.Uri;

    constructor(private readonly context: vscode.ExtensionContext) {
        this._extensionUri = context.extensionUri;
    }

    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken
    ): void {
        this._view = webviewView;

        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.joinPath(this._extensionUri, 'media')
            ]
        };

        webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

        webviewView.webview.onDidReceiveMessage(async (data) => {
            switch (data.type) {
                case 'openFile':
                    this._openFile(data.filePath);
                    break;
                case 'ready':
                    this._updateCurrentFile();
                    break;
            }
        });

        webviewView.onDidChangeVisibility(() => {
            if (webviewView.visible) {
                this._updateCurrentFile();
            }
        });
    }

    public async refresh(): Promise<void> {
        if (this._scanner) {
            this._scanner.clearCache();
            this._scanResult = undefined;
        }
        await this._updateCurrentFile();
    }

    public async updateGraph(filePath: string): Promise<void> {
        if (!this._view) {
            return;
        }

        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        if (!workspaceFolder) {
            this._view.webview.postMessage({
                type: 'error',
                message: 'No workspace folder open'
            });
            return;
        }

        if (!this._scanner) {
            this._scanner = new FileScanner(workspaceFolder.uri.fsPath);
        }

        if (!this._scanResult) {
            this._view.webview.postMessage({ type: 'scanning' });
            this._scanResult = await this._scanner.scan();
        }

        const relativePath = path.relative(workspaceFolder.uri.fsPath, filePath)
            .replace(/\\/g, '/');

        const graphData = buildGraphForFile(relativePath, this._scanResult);

        this._view.webview.postMessage({
            type: 'updateGraph',
            data: graphData
        });
    }

    private async _updateCurrentFile(): Promise<void> {
        const editor = vscode.window.activeTextEditor;
        if (editor) {
            await this.updateGraph(editor.document.uri.fsPath);
        }
    }

    private _openFile(relativePath: string): void {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        if (!workspaceFolder) {
            return;
        }

        const fullPath = path.join(workspaceFolder.uri.fsPath, relativePath);
        const uri = vscode.Uri.file(fullPath);
        vscode.window.showTextDocument(uri);
    }

    private _getHtmlForWebview(webview: vscode.Webview): string {
        const scriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'media', 'fileGraph.js')
        );
        const styleUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'media', 'fileGraph.css')
        );

        const nonce = getNonce();

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' https://d3js.org;">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link href="${styleUri}" rel="stylesheet">
    <title>File Graph</title>
</head>
<body>
    <div id="status"></div>
    <div id="graph-container">
        <svg id="graph"></svg>
    </div>
    <div id="tooltip"></div>
    <script src="https://d3js.org/d3.v7.min.js"></script>
    <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
    }
}

function getNonce(): string {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}
