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

export function buildGraphForFile(
    activeFile: string,
    scanResult: ScanResult,
    maxDepth: number = 2
): GraphData {
    const nodes: GraphNode[] = [];
    const links: GraphLink[] = [];
    const nodeIds = new Set<string>();

    const fileInfo = scanResult.files.get(activeFile);
    if (!fileInfo) {
        return { nodes: [], links: [], activeFile };
    }

    const addNode = (filePath: string, type: GraphNode['type']): void => {
        if (nodeIds.has(filePath)) {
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

    addNode(activeFile, 'active');

    for (const imported of fileInfo.resolvedImports) {
        addNode(imported, 'import');
        links.push({
            source: activeFile,
            target: imported,
            type: 'imports'
        });
    }

    const importedByList = scanResult.importedBy.get(activeFile) || [];
    for (const importer of importedByList) {
        addNode(importer, 'importedBy');
        links.push({
            source: importer,
            target: activeFile,
            type: 'importedBy'
        });
    }

    if (maxDepth >= 2) {
        for (const imported of fileInfo.resolvedImports) {
            const importedFileInfo = scanResult.files.get(imported);
            if (importedFileInfo) {
                for (const secondLevel of importedFileInfo.resolvedImports) {
                    if (!nodeIds.has(secondLevel)) {
                        addNode(secondLevel, 'indirect');
                        links.push({
                            source: imported,
                            target: secondLevel,
                            type: 'imports'
                        });
                    }
                }
            }
        }

        for (const importer of importedByList) {
            const importerFileInfo = scanResult.files.get(importer);
            if (importerFileInfo) {
                const secondLevelImporters = scanResult.importedBy.get(importer) || [];
                for (const secondLevel of secondLevelImporters) {
                    if (!nodeIds.has(secondLevel)) {
                        addNode(secondLevel, 'indirect');
                        links.push({
                            source: secondLevel,
                            target: importer,
                            type: 'importedBy'
                        });
                    }
                }
            }
        }
    }

    return { nodes, links, activeFile };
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
