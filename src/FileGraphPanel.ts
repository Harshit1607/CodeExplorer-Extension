import * as vscode from 'vscode';
import * as path from 'path';
import { getHtmlForWebview } from './FileGraphUtils';
import { FileGraphViewProvider } from './FileGraphViewProvider';

export class FileGraphPanel {
    public static currentPanel: FileGraphPanel | undefined;
    private readonly _panel: vscode.WebviewPanel;
    private readonly _extensionUri: vscode.Uri;
    private _disposables: vscode.Disposable[] = [];

    public static createOrShow(extensionUri: vscode.Uri, provider: FileGraphViewProvider, lastActiveFile?: string) {
        const column = vscode.window.activeTextEditor
            ? vscode.window.activeTextEditor.viewColumn
            : undefined;

        if (FileGraphPanel.currentPanel) {
            FileGraphPanel.currentPanel._panel.reveal(column);
            if (lastActiveFile) {
                FileGraphPanel.currentPanel.update([lastActiveFile]);
            }
            return;
        }

        const panel = vscode.window.createWebviewPanel(
            'codeExplorerFullGraph',
            'File Graph (Full)',
            column || vscode.ViewColumn.One,
            {
                enableScripts: true,
                localResourceRoots: [
                    vscode.Uri.joinPath(extensionUri, 'media')
                ]
            }
        );

        FileGraphPanel.currentPanel = new FileGraphPanel(panel, extensionUri, provider, lastActiveFile);
    }

    private constructor(
        panel: vscode.WebviewPanel, 
        extensionUri: vscode.Uri, 
        private readonly _provider: FileGraphViewProvider,
        private _initialFile?: string
    ) {
        this._panel = panel;
        this._extensionUri = extensionUri;

        this._panel.webview.html = getHtmlForWebview(this._panel.webview, this._extensionUri);

        this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

        // Update when the panel becomes visible again
        this._panel.onDidChangeViewState(
            e => {
                if (this._panel.visible) {
                    this.update();
                }
            },
            null,
            this._disposables
        );

        this._panel.webview.onDidReceiveMessage(
            async message => {
                switch (message.type) {
                    case 'ready':
                        if (this._initialFile) {
                            this.update([this._initialFile]);
                        }
                        break;
                    case 'openFile':
                        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
                        if (workspaceFolder) {
                            const fullPath = path.join(workspaceFolder.uri.fsPath, message.filePath);
                            const uri = vscode.Uri.file(fullPath);
                            vscode.window.showTextDocument(uri);
                        }
                        break;
                }
            },
            null,
            this._disposables
        );
    }

    public async update(filePaths?: string[]) {
        let paths = filePaths;
        
        if (!paths || paths.length === 0) {
            const editor = vscode.window.activeTextEditor;
            if (editor) {
                paths = [editor.document.uri.fsPath];
            } else if (this._initialFile) {
                paths = [this._initialFile];
            }
        }

        if (paths && paths.length > 0) {
            // Keep our initial file updated for re-syncs
            this._initialFile = paths[0];

            try {
                // Show scanning state in the panel
                this._panel.webview.postMessage({ type: 'scanning' });

                const data = await this._provider.getGraphData(paths);
                if (data && this._panel.visible) {
                    this._panel.webview.postMessage({
                        type: 'updateGraph',
                        data: data
                    });
                }
            } catch (err) {
                console.error('Failed to update full graph:', err);
                this._panel.webview.postMessage({
                    type: 'error',
                    message: 'Failed to build graph'
                });
            }
        }
    }

    public dispose() {
        FileGraphPanel.currentPanel = undefined;
        this._panel.dispose();
        while (this._disposables.length) {
            const x = this._disposables.pop();
            if (x) {
                x.dispose();
            }
        }
    }
}
