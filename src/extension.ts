import * as vscode from 'vscode';
import { FileGraphViewProvider } from './FileGraphViewProvider';

export function activate(context: vscode.ExtensionContext) {
    console.log('Code Explorer extension is now active');

    const provider = new FileGraphViewProvider(context);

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
        vscode.window.onDidChangeActiveTextEditor((editor) => {
            if (editor) {
                provider.updateGraph(editor.document.uri.fsPath);
            }
        })
    );
}

export function deactivate() {}
