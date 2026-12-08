/**
 * Adapts the file graph's import extraction and resolution (importExtractor / importResolver)
 * to the call graph's ImportResolver, so calls prefer functions in the files a caller imports.
 */
import { parseSource } from '../importExtractor';
import { ImportResolver as FileImportResolver, ResolverFile, isConfigFile } from '../importResolver';
import { languageForPath } from '../languages';
import { ImportResolver } from './callGraphIndex';

export const fileGraphImports: ImportResolver<ResolverFile | undefined> = {
    isConfigFile,
    extract(rel, content) {
        const language = languageForPath(rel);
        return language ? { language, parsed: parseSource(content, language) } : undefined;
    },
    against(root, files, configFiles) {
        const parsed = new Map<string, ResolverFile>();
        files.forEach((file, rel) => {
            if (file) {
                parsed.set(rel, file);
            }
        });
        const resolver = new FileImportResolver(root, parsed, [...configFiles]);
        return rel => resolver.resolveFile(rel).resolved;
    },
};
