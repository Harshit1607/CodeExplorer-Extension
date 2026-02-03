import * as vscode from 'vscode';

export function activate(context: vscode.ExtensionContext) {
    console.log('Code Explorer extension is now active');

    const disposable = vscode.commands.registerCommand('codeExplorer.showFileGraph', () => {
        vscode.window.showInformationMessage('File Graph coming soon!');
    });

    context.subscriptions.push(disposable);
}

export function deactivate() {}
