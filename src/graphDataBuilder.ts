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

    const directImports = new Set<string>();
    const directImporters = new Set<string>();

    // Step 1: Collect 1st level connections
    for (const file of entryFiles) {
        // Direct Imports (Outgoing Links)
        const fileInfo = scanResult.files.get(file);
        if (fileInfo) {
            for (const imported of fileInfo.resolvedImports) {
                directImports.add(imported);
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
            directImporters.add(importer);
            addNode(importer, 'importedBy');
            links.push({
                source: importer,
                target: file,
                type: 'importedBy'
            });
        }
    }

    // Step 2: Collect 2nd level connections (Indirect)
    // 2nd level imports (Imports of our direct imports)
    for (const file of directImports) {
        const fileInfo = scanResult.files.get(file);
        if (fileInfo) {
            for (const indirectImport of fileInfo.resolvedImports) {
                addNode(indirectImport, 'indirect');
                links.push({
                    source: file,
                    target: indirectImport,
                    type: 'imports'
                });
            }
        }
    }

    // 2nd level importers (Files importing our direct importers)
    for (const file of directImporters) {
        const importedByList = scanResult.importedBy.get(file) || [];
        for (const indirectImporter of importedByList) {
            addNode(indirectImporter, 'indirect');
            links.push({
                source: indirectImporter,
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
