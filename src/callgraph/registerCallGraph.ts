/**
 * Call graph commands. Kept apart from the file graph so the two compose independently.
 */
import * as vscode from 'vscode';
import { CallGraphPanel } from './CallGraphPanel';
import { CallGraphService } from './callGraphService';
import { isCallGraphSource } from './languages';

export function registerCallGraph(context: vscode.ExtensionContext): void {
    const service = new CallGraphService();
    context.subscriptions.push(service);

    context.subscriptions.push(
        vscode.commands.registerCommand('codeExplorer.showCallGraph', async () => {
            // Centre on the function at the cursor when there is one, else the most-called function.
            const seed = await functionAtCursor(service, false);
            CallGraphPanel.show(context.extensionUri, service, seed);
        }),

        vscode.commands.registerCommand('codeExplorer.showCallGraphAtCursor', async () => {
            const seed = await functionAtCursor(service, true);
            if (seed) {
                CallGraphPanel.show(context.extensionUri, service, seed);
            }
        }),

        vscode.commands.registerCommand('codeExplorer.refreshCallGraph', async () => {
            service.markDirty();
            if (CallGraphPanel.currentPanel) {
                await CallGraphPanel.currentPanel.render();
            } else {
                await service.get();
            }
        }),
    );
}

/** Id of the function containing the cursor in the active editor. With `explain`, tells the
 *  user why there is none. */
async function functionAtCursor(service: CallGraphService, explain: boolean): Promise<string | undefined> {
    const editor = vscode.window.activeTextEditor;
    const say = (message: string) => {
        if (explain) {
            vscode.window.showInformationMessage(message);
        }
        return undefined;
    };
    if (!editor) {
        return say('Open a source file and place the cursor inside a function.');
    }
    const rel = service.relativePath(editor.document.uri.fsPath);
    if (!rel) {
        return say('The call graph covers files in the (first) open workspace folder only.');
    }
    if (!isCallGraphSource(rel)) {
        return say('The call graph supports Python, JavaScript, TypeScript, Java, Rust and C/C++ files.');
    }
    const build = await service.get([rel]);
    if (!build) {
        return undefined;
    }
    if (!build.files.has(rel)) {
        return say('This file is left out of the call graph: it is in a skipped folder (such as build, out, vendor or target) or larger than the codeExplorer.callGraph.maxFileSizeKB setting.');
    }
    const fn = build.query.functionAt(rel, editor.selection.active.line + 1);
    if (!fn) {
        // The graph is built from the files on disk.
        return say(editor.document.isDirty
            ? 'No function found at the cursor. Save the file to include unsaved changes.'
            : 'No function found at the cursor.');
    }
    return fn.id;
}
