import * as vscode from 'vscode';
import { FileGraphViewProvider } from './FileGraphViewProvider';
import { FileGraphPanel } from './FileGraphPanel';
import { OPEN_IN_CODEEXPLORER_COMMAND, openInCodeExplorer } from './openInCodeExplorer';
import { registerCallGraph } from './callgraph/registerCallGraph';

export function activate(context: vscode.ExtensionContext) {
    console.log('Codebase Explorer extension is now active');

    const provider = new FileGraphViewProvider(context);
    let lastActiveFile: string | undefined = vscode.window.activeTextEditor?.document.uri.fsPath;

    const updateAllViews = (filePaths: string[]) => {
        if (filePaths.length > 0) {
            lastActiveFile = filePaths[0];
            provider.updateGraph(filePaths);
            if (FileGraphPanel.currentPanel) {
                FileGraphPanel.currentPanel.update(filePaths);
            }
        }
    };

    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider(
            FileGraphViewProvider.viewType,
            provider
        )
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeExplorer.refreshFileGraph', () => {
            provider.refresh();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeExplorer.openFullGraph', () => {
            FileGraphPanel.createOrShow(context.extensionUri, provider, lastActiveFile);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeExplorer.showInGraph', (uri: vscode.Uri, allSelections: vscode.Uri[]) => {
            const uris = allSelections && allSelections.length > 0 ? allSelections : [uri];
            if (uris.length > 0) {
                const paths = uris.map(u => u.fsPath);
                updateAllViews(paths);
                vscode.commands.executeCommand('codeExplorer.fileGraphView.focus');
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand(OPEN_IN_CODEEXPLORER_COMMAND, openInCodeExplorer)
    );

    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor((editor) => {
            if (editor) {
                updateAllViews([editor.document.uri.fsPath]);
            }
        })
    );

    registerCallGraph(context);
}

export function deactivate() {}
