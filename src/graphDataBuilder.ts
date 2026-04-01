import { ScanResult, FileInfo } from './fileScanner';
import * as path from 'path';

export interface GraphNode {
    id: string;
    label: string;
    type: 'active' | 'import' | 'importedBy' | 'indirect';
    language: string;
    fullPath: string;
}

export interface GraphLink {
    source: string;
    target: string;
    type: 'imports' | 'importedBy';
}

export interface GraphData {
    nodes: GraphNode[];
    links: GraphLink[];
    activeFile: string;
}

export function buildGraphForFiles(
    entryFiles: string[],
    scanResult: ScanResult
): GraphData {
    const nodes: GraphNode[] = [];
    const links: GraphLink[] = [];
    const nodeIds = new Set<string>();

    const addNode = (filePath: string, type: GraphNode['type']): void => {
        if (nodeIds.has(filePath)) {
            // If the node already exists as 'indirect' but now we found it's a direct connection
            if (type !== 'indirect') {
                const node = nodes.find(n => n.id === filePath);
                if (node && node.type === 'indirect') {
                    node.type = type;
                }
            }
            return;
        }
        nodeIds.add(filePath);

        const info = scanResult.files.get(filePath);
        nodes.push({
            id: filePath,
            label: path.basename(filePath),
            type,
            language: info?.language || 'unknown',
            fullPath: filePath
        });
    };

    // Add all initial selected files
    for (const file of entryFiles) {
        addNode(file, 'active');
    }

    // Add direct imports and importers for each selected file
    for (const file of entryFiles) {
        // Direct Imports (Outgoing Links)
        const fileInfo = scanResult.files.get(file);
        if (fileInfo) {
            for (const imported of fileInfo.resolvedImports) {
                addNode(imported, 'import');
                links.push({
                    source: file,
                    target: imported,
                    type: 'imports'
                });
            }
        }

        // Direct Importers (Incoming Links)
        const importedByList = scanResult.importedBy.get(file) || [];
        for (const importer of importedByList) {
            addNode(importer, 'importedBy');
            links.push({
                source: importer,
                target: file,
                type: 'importedBy'
            });
        }
    }

    return { nodes, links, activeFile: entryFiles[0] || '' };
}

export function buildFullGraph(scanResult: ScanResult): GraphData {
    const nodes: GraphNode[] = [];
    const links: GraphLink[] = [];
    const nodeIds = new Set<string>();

    for (const [filePath, fileInfo] of scanResult.files) {
        if (!nodeIds.has(filePath)) {
            nodeIds.add(filePath);
            nodes.push({
                id: filePath,
                label: path.basename(filePath),
                type: 'import',
                language: fileInfo.language,
                fullPath: filePath
            });
        }

        for (const imported of fileInfo.resolvedImports) {
            if (!nodeIds.has(imported)) {
                nodeIds.add(imported);
                const importedInfo = scanResult.files.get(imported);
                nodes.push({
                    id: imported,
                    label: path.basename(imported),
                    type: 'import',
                    language: importedInfo?.language || 'unknown',
                    fullPath: imported
                });
            }

            links.push({
                source: filePath,
                target: imported,
                type: 'imports'
            });
        }
    }

    return { nodes, links, activeFile: '' };
}
