import * as vscode from 'vscode';
import * as path from 'path';
import { FileScanner, ScanResult } from './fileScanner';
import { buildGraphForFiles, GraphData } from './graphDataBuilder';
import { getHtmlForWebview } from './FileGraphUtils';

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

        webviewView.webview.html = getHtmlForWebview(webviewView.webview, this._extensionUri);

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

    public async updateGraph(filePaths: string | string[]): Promise<void> {
        if (!this._view) {
            return;
        }

        const graphData = await this.getGraphData(filePaths);
        if (graphData) {
            this._view.webview.postMessage({
                type: 'updateGraph',
                data: graphData
            });
        }
    }

    public async getGraphData(filePaths: string | string[]): Promise<GraphData | null> {
        const paths = Array.isArray(filePaths) ? filePaths : [filePaths];

        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        if (!workspaceFolder) {
            this._view?.webview.postMessage({
                type: 'error',
                message: 'No workspace folder open'
            });
            return null;
        }

        if (!this._scanner) {
            this._scanner = new FileScanner(workspaceFolder.uri.fsPath);
        }

        if (!this._scanResult) {
            this._view?.webview.postMessage({ type: 'scanning' });
            this._scanResult = await this._scanner.scan();
        }

        const relativePaths = paths.map(p => 
            path.relative(workspaceFolder.uri.fsPath, p).replace(/\\/g, '/')
        );

        return buildGraphForFiles(relativePaths, this._scanResult);
    }

    private async _updateCurrentFile(): Promise<void> {
        const editor = vscode.window.activeTextEditor;
        if (editor) {
            await this.updateGraph([editor.document.uri.fsPath]);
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
}
