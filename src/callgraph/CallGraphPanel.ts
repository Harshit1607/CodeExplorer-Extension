/**
 * The call graph webview: a bounded neighbourhood (callers and callees up to an adjustable
 * depth) around one function, with search, and click-to-open-source.
 */
import * as path from 'path';
import * as vscode from 'vscode';
import { CallGraphService } from './callGraphService';
import { MAX_DEPTH } from './callGraphQuery';

const DEFAULT_DEPTH = 2;
const DEFAULT_MAX_NODES = 150;
const SEARCH_LIMIT = 50;

interface ViewState {
    seed?: string;
    depth: number;
    maxNodes: number;
    includeSecondary: boolean;
}

export class CallGraphPanel {
    public static currentPanel: CallGraphPanel | undefined;
    private static readonly viewType = 'codeExplorerCallGraph';

    private readonly disposables: vscode.Disposable[] = [];
    private readonly state: ViewState = { depth: DEFAULT_DEPTH, maxNodes: DEFAULT_MAX_NODES, includeSecondary: false };
    private ready = false;
    private renderSeq = 0;

    /** Opens (or reveals) the panel; centres it on `seed` when given. */
    public static show(extensionUri: vscode.Uri, service: CallGraphService, seed?: string): CallGraphPanel {
        const editorColumn = vscode.window.activeTextEditor?.viewColumn;
        if (CallGraphPanel.currentPanel) {
            const current = CallGraphPanel.currentPanel;
            if (editorColumn && editorColumn !== current.panel.viewColumn) {
                current.sourceColumn = editorColumn; // source opens where the user was reading
            }
            current.panel.reveal(undefined, true);
            if (seed) {
                current.state.seed = seed;
            }
            current.render();
            return current;
        }
        const panel = vscode.window.createWebviewPanel(
            CallGraphPanel.viewType,
            'Call Graph',
            { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')],
            },
        );
        CallGraphPanel.currentPanel = new CallGraphPanel(panel, extensionUri, service, editorColumn ?? vscode.ViewColumn.One, seed);
        return CallGraphPanel.currentPanel;
    }

    private constructor(
        private readonly panel: vscode.WebviewPanel,
        extensionUri: vscode.Uri,
        private readonly service: CallGraphService,
        private sourceColumn: vscode.ViewColumn,
        seed?: string,
    ) {
        this.state.seed = seed;
        panel.webview.html = getHtml(panel.webview, extensionUri);
        panel.onDidDispose(() => this.dispose(), null, this.disposables);
        panel.webview.onDidReceiveMessage(message => this.onMessage(message), null, this.disposables);
        service.onDidChange(() => {
            if (this.panel.visible) {
                this.render();
            }
        }, null, this.disposables);
    }

    private async onMessage(message: { type: string; [key: string]: unknown }): Promise<void> {
        switch (message.type) {
            case 'ready':
                this.ready = true;
                await this.render();
                break;
            case 'focus':
                if (typeof message.id === 'string') {
                    this.state.seed = message.id;
                    await this.render();
                }
                break;
            case 'setDepth':
                if (typeof message.depth === 'number') {
                    this.state.depth = Math.max(1, Math.min(MAX_DEPTH, Math.floor(message.depth)));
                    await this.render();
                }
                break;
            case 'setMaxNodes':
                if (typeof message.maxNodes === 'number') {
                    this.state.maxNodes = message.maxNodes;
                    await this.render();
                }
                break;
            case 'setIncludeSecondary':
                this.state.includeSecondary = message.value === true;
                await this.render();
                break;
            case 'search':
                await this.search(typeof message.query === 'string' ? message.query : '');
                break;
            case 'openSource':
                if (typeof message.id === 'string') {
                    await this.openSource(message.id);
                }
                break;
            case 'refresh':
                this.service.markDirty();
                await this.render();
                break;
        }
    }

    private post(message: object): void {
        this.panel.webview.postMessage(message);
    }

    /** Recompute the neighbourhood for the current state and send it to the webview. */
    public async render(): Promise<void> {
        if (!this.ready) {
            return; // the webview asks once it is loaded
        }
        const seq = ++this.renderSeq;
        if (!this.service.workspaceRoot) {
            this.post({ type: 'error', message: 'Open a folder to see its call graph' });
            return;
        }
        this.post({ type: 'scanning' });
        let build;
        try {
            build = await this.getBuild();
        } catch (err) {
            console.error('Codebase Explorer: call graph build failed:', err);
            this.post({ type: 'error', message: 'Failed to build the call graph' });
            return;
        }
        if (seq !== this.renderSeq) {
            return; // superseded by a newer request
        }
        if (!build) {
            this.post({ type: 'error', message: 'Call graph build cancelled. Use Refresh to try again.' });
            return;
        }
        const { query, stats } = build;
        const summary = query.summary();
        if (!this.state.seed || !query.graph.has(this.state.seed)) {
            this.state.seed = summary.mostCalled?.id;
        }
        const neighbourhood = this.state.seed
            ? query.neighbourhood([this.state.seed], this.state.depth, this.state.includeSecondary, this.state.maxNodes)
            : { seeds: [], depth: this.state.depth, nodes: [], truncated: false };
        this.post({
            type: 'graph',
            state: this.state,
            summary,
            stats,
            neighbourhood,
        });
    }

    /** The call graph, keeping the seed's file in it. */
    private getBuild() {
        const seed = this.state.seed;
        return this.service.get(seed ? [seed.slice(0, seed.indexOf('::'))] : []);
    }

    private async search(text: string): Promise<void> {
        const build = await this.getBuild();
        if (!build) {
            return;
        }
        const page = build.query.functions(text, this.state.includeSecondary, 0, SEARCH_LIMIT);
        this.post({ type: 'searchResults', query: text, ...page });
    }

    private async openSource(id: string): Promise<void> {
        const build = await this.getBuild();
        const node = build?.query.graph.get(id);
        const root = this.service.workspaceRoot;
        if (!node || !root) {
            return;
        }
        const uri = vscode.Uri.file(path.join(root, ...node.file.split('/')));
        const position = new vscode.Position(Math.max(0, node.line - 1), 0);
        try {
            await vscode.window.showTextDocument(uri, {
                viewColumn: this.sourceColumn,
                preserveFocus: true,
                selection: new vscode.Range(position, position),
            });
        } catch (err) {
            vscode.window.showErrorMessage(`Could not open ${node.file}: ${err instanceof Error ? err.message : err}`);
        }
    }

    public dispose(): void {
        CallGraphPanel.currentPanel = undefined;
        this.panel.dispose();
        while (this.disposables.length) {
            this.disposables.pop()?.dispose();
        }
    }
}

function getHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'callGraph.js'));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'callGraph.css'));
    const nonce = getNonce();
    const depthOptions = Array.from({ length: MAX_DEPTH }, (_, i) => i + 1)
        .map(d => `<option value="${d}"${d === DEFAULT_DEPTH ? ' selected' : ''}>${d}</option>`).join('');
    const maxOptions = [50, 150, 400]
        .map(m => `<option value="${m}"${m === DEFAULT_MAX_NODES ? ' selected' : ''}>${m}</option>`).join('');

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' https://d3js.org;">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link href="${styleUri}" rel="stylesheet">
    <title>Call Graph</title>
</head>
<body>
    <div id="toolbar">
        <div id="search-box">
            <input id="search" type="text" placeholder="Search functions..." autocomplete="off" spellcheck="false">
            <div id="results" hidden></div>
        </div>
        <label title="How many calls away from the centred function to show">Depth
            <select id="depth">${depthOptions}</select>
        </label>
        <label title="Most functions to draw">Max
            <select id="max-nodes">${maxOptions}</select>
        </label>
        <label title="Show functions in tests, examples and docs">
            <input id="secondary" type="checkbox"> Tests &amp; examples
        </label>
        <button id="refresh" title="Re-scan the workspace">Refresh</button>
    </div>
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

function getNonce(): string {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}
