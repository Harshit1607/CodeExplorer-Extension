import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { buildGraphForFiles } from '../graphDataBuilder';
import { scan } from './helpers';

describe('graph data', () => {
    it('connects files of the new languages and reports their language', async () => {
        const result = await scan({
            'native/app.cpp': '#include "lib.hpp"',
            'native/lib.hpp': '#include "detail.h"',
            'native/detail.h': '',
            'native/main.c': '#include "lib.hpp"',
        });
        const graph = buildGraphForFiles(['native/lib.hpp'], result);
        const nodes = Object.fromEntries(graph.nodes.map(n => [n.id, `${n.type}:${n.language}`]));
        assert.deepEqual(nodes, {
            'native/lib.hpp': 'active:cpp',
            'native/detail.h': 'import:cpp',
            'native/app.cpp': 'importedBy:cpp',
            'native/main.c': 'importedBy:c',
        });
        assert.equal(graph.links.length, 3);
    });
});
