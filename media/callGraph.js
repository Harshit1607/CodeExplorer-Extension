(function () {
    const vscode = acquireVsCodeApi();

    const COLUMN_WIDTH = 230;
    /** Below this the labels are unreadable: pan instead of shrinking further. */
    const MIN_FIT_SCALE = 0.75;
    const ROW_HEIGHT = 52;

    const svg = d3.select('#graph');
    const zoomLayer = svg.append('g');
    const zoom = d3.zoom()
        .scaleExtent([0.1, 4])
        .on('zoom', (event) => zoomLayer.attr('transform', event.transform));
    svg.call(zoom).on('dblclick.zoom', null);

    const defs = svg.append('defs');
    for (const kind of ['callee', 'caller', 'other']) {
        defs.append('marker')
            .attr('id', `arrow-${kind}`)
            .attr('viewBox', '0 -5 10 10')
            .attr('refX', 10)
            .attr('refY', 0)
            .attr('orient', 'auto')
            .attr('markerWidth', 7)
            .attr('markerHeight', 7)
            .append('path')
            .attr('d', 'M0,-5L10,0L0,5')
            .attr('class', `arrow ${kind}`);
    }

    const searchInput = document.getElementById('search');
    const results = document.getElementById('results');
    const depthSelect = document.getElementById('depth');
    const maxSelect = document.getElementById('max-nodes');
    const secondaryBox = document.getElementById('secondary');
    const tooltip = document.getElementById('tooltip');

    let current = null;      // last 'graph' message
    let resultItems = [];
    let activeResult = -1;
    let searchTimer = null;

    // ------------------------------------------------------------------ helpers
    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function setStatus(parts, kind) {
        const status = document.getElementById('status');
        status.replaceChildren();
        status.className = kind || '';
        (Array.isArray(parts) ? parts : [parts]).forEach((part, i) => {
            if (i > 0) status.appendChild(el('span', 'sep', '·'));
            status.appendChild(typeof part === 'string' ? el('span', '', part) : part);
        });
    }

    function plural(count, noun) {
        return `${count} ${noun}${count === 1 ? '' : 's'}`;
    }

    function shortName(name) {
        return name.length > 30 ? name.slice(0, 27) + '...' : name;
    }

    function roleOf(node) {
        if (node.level === 0) return 'seed';
        return node.level > 0 ? 'callee' : 'caller';
    }

    // ------------------------------------------------------------------ layout
    /** Callers to the left, callees to the right, one column per hop. */
    function layout(nodes) {
        const columns = new Map();
        for (const node of nodes) {
            if (!columns.has(node.level)) columns.set(node.level, []);
            columns.get(node.level).push(node);
        }
        for (const [level, column] of columns) {
            column.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
            const top = -((column.length - 1) * ROW_HEIGHT) / 2;
            column.forEach((node, i) => {
                node.x = level * COLUMN_WIDTH;
                node.y = top + i * ROW_HEIGHT;
            });
        }
        // Order each column by the average position of its neighbours in the column nearer the
        // centre, so edges cross less (one sweep outwards on each side).
        const levels = [...columns.keys()].sort((a, b) => Math.abs(a) - Math.abs(b));
        const byId = new Map(nodes.map(n => [n.id, n]));
        for (const level of levels) {
            if (level === 0) continue;
            const column = columns.get(level);
            const inner = level > 0 ? level - 1 : level + 1;
            const key = new Map(column.map(node => {
                const ys = node.calls.concat(node.calledBy)
                    .map(id => byId.get(id))
                    .filter(other => other && other.level === inner)
                    .map(other => other.y);
                return [node, ys.length ? ys.reduce((s, y) => s + y, 0) / ys.length : node.y];
            }));
            column.sort((a, b) => key.get(a) - key.get(b));
            const top = -((column.length - 1) * ROW_HEIGHT) / 2;
            column.forEach((node, i) => { node.y = top + i * ROW_HEIGHT; });
        }
    }

    function radius(node) {
        const base = node.level === 0 ? 11 : 7;
        return base + Math.min(6, Math.log2(1 + node.calledByCount));
    }

    // ------------------------------------------------------------------ render
    function render(message) {
        current = message;
        const { neighbourhood, summary, stats, state } = message;
        depthSelect.value = String(state.depth);
        maxSelect.value = String(state.maxNodes);
        secondaryBox.checked = !!state.includeSecondary;

        zoomLayer.selectAll('*').remove();
        hideTooltip();

        const nodes = neighbourhood.nodes.map(n => Object.assign({}, n));
        if (nodes.length === 0) {
            setStatus(summary.totalFunctions === 0
                ? 'No functions found in supported files (Python, JS/TS, Java, Rust, C/C++)'
                : 'No calls found - search for a function above');
            return;
        }
        layout(nodes);

        const byId = new Map(nodes.map(n => [n.id, n]));
        const links = [];
        for (const node of nodes) {
            for (const target of node.calls) {
                const other = byId.get(target);
                if (other) links.push({ source: node, target: other });
            }
        }
        const linkKind = (l) => {
            if (l.target.level > 0 && l.source.level >= 0) return 'callee';
            if (l.source.level < 0 && l.target.level <= 0) return 'caller';
            return 'other';
        };

        const linkSel = zoomLayer.append('g').attr('class', 'links')
            .selectAll('path')
            .data(links)
            .enter()
            .append('path')
            .attr('class', l => `link ${linkKind(l)}`)
            .attr('marker-end', l => `url(#arrow-${linkKind(l)})`)
            .attr('d', l => edgePath(l.source, l.target));

        const nodeSel = zoomLayer.append('g').attr('class', 'nodes')
            .selectAll('g')
            .data(nodes)
            .enter()
            .append('g')
            .attr('class', n => `node ${roleOf(n)}${n.secondary ? ' secondary' : ''}`)
            .attr('transform', n => `translate(${n.x},${n.y})`)
            .attr('tabindex', 0)
            .attr('role', 'button')
            .attr('aria-label', n => `${n.name} (${n.file}:${n.line})`);

        nodeSel.append('circle').attr('r', radius);
        // Labels sit under the node, clear of the edges that enter and leave it sideways.
        nodeSel.append('text')
            .attr('y', n => radius(n) + 12)
            .attr('text-anchor', 'middle')
            .text(n => shortName(n.name));

        nodeSel.on('click', (event, n) => {
            event.stopPropagation();
            highlight(n, nodeSel, linkSel);
            vscode.postMessage({ type: 'openSource', id: n.id });
        });
        nodeSel.on('dblclick', (event, n) => {
            event.stopPropagation();
            if (n.level !== 0) vscode.postMessage({ type: 'focus', id: n.id });
        });
        // Keyboard: Enter opens the source, Shift+Enter centres the graph on the function.
        nodeSel.on('keydown', (event, n) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            if (event.shiftKey) {
                if (n.level !== 0) vscode.postMessage({ type: 'focus', id: n.id });
            } else {
                highlight(n, nodeSel, linkSel);
                vscode.postMessage({ type: 'openSource', id: n.id });
            }
        });
        nodeSel.on('mouseover', (event, n) => showTooltip(event, n));
        nodeSel.on('mousemove', (event) => moveTooltip(event));
        nodeSel.on('mouseout', hideTooltip);
        svg.on('click', () => clearHighlight(nodeSel, linkSel));

        const seed = byId.get(neighbourhood.seeds[0]);
        const parts = [];
        if (seed) {
            const name = el('strong', '', seed.name);
            name.title = `${seed.file}:${seed.line}`;
            parts.push(name);
        }
        parts.push(plural(nodes.length, 'function'));
        if (neighbourhood.truncated) parts.push(`limited to ${state.maxNodes}`);
        let workspace = `${summary.totalFunctions.toLocaleString()} functions in ${stats.parsedFiles.toLocaleString()} files`;
        if (stats.capped) workspace += ` (file limit reached: ${stats.candidateFiles.toLocaleString()} found)`;
        parts.push(workspace);
        setStatus(parts, stats.capped ? 'warning' : '');

        fitToView(nodes, seed);
    }

    function edgePath(s, t) {
        const sr = radius(s), tr = radius(t);
        if (s.x === t.x) {
            // same column: arc out to the side
            const dir = s.level < 0 ? -1 : 1;
            const x1 = s.x + dir * sr, x2 = t.x + dir * tr;
            const bulge = dir * (40 + Math.abs(t.y - s.y) / 4);
            return `M${x1},${s.y} C${x1 + bulge},${s.y} ${x2 + bulge},${t.y} ${x2},${t.y}`;
        }
        const dir = t.x > s.x ? 1 : -1;
        const x1 = s.x + dir * sr, x2 = t.x - dir * tr;
        const mx = (x1 + x2) / 2;
        return `M${x1},${s.y} C${mx},${s.y} ${mx},${t.y} ${x2},${t.y}`;
    }

    /** Fit the graph in view; when that would make it unreadable, centre on the seed instead. */
    function fitToView(nodes, seed) {
        const container = document.getElementById('graph-container');
        const width = container.clientWidth || window.innerWidth;
        const height = container.clientHeight || window.innerHeight;
        const xs = nodes.map(n => n.x), ys = nodes.map(n => n.y);
        const minX = Math.min(...xs) - 110, maxX = Math.max(...xs) + 110;
        const minY = Math.min(...ys) - 30, maxY = Math.max(...ys) + 40;
        const fit = 0.92 / Math.max((maxX - minX) / width, (maxY - minY) / height);
        const scale = Math.max(MIN_FIT_SCALE, Math.min(1.25, fit));
        let cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
        if (fit < MIN_FIT_SCALE && seed) {
            // Keep the seed in view, clamped so the graph still fills the panel where it can.
            const halfW = width / (2 * scale), halfH = height / (2 * scale);
            const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(Math.max(v, lo), hi));
            cx = clamp(seed.x, minX + halfW, maxX - halfW);
            cy = clamp(seed.y, minY + halfH, maxY - halfH);
        }
        const tx = width / 2 - scale * cx;
        const ty = height / 2 - scale * cy;
        svg.call(zoom.transform, d3.zoomIdentity.translate(tx, ty).scale(scale));
    }

    function highlight(n, nodeSel, linkSel) {
        const connected = new Set([n.id, ...n.calls, ...n.calledBy]);
        nodeSel.classed('dimmed', d => !connected.has(d.id)).classed('highlighted', d => d.id === n.id);
        linkSel.classed('dimmed', l => l.source.id !== n.id && l.target.id !== n.id)
            .classed('highlighted', l => l.source.id === n.id || l.target.id === n.id);
    }

    function clearHighlight(nodeSel, linkSel) {
        nodeSel.classed('dimmed', false).classed('highlighted', false);
        linkSel.classed('dimmed', false).classed('highlighted', false);
    }

    // ------------------------------------------------------------------ tooltip
    function showTooltip(event, n) {
        tooltip.replaceChildren(
            el('strong', '', n.name),
            el('div', 'path', `${n.file}:${n.line}`),
        );
        const tags = el('div', 'tags');
        tags.appendChild(el('span', 'tag', n.language));
        if (n.category !== 'primary') tags.appendChild(el('span', 'tag', n.category));
        tooltip.appendChild(tags);
        const shown = (total, count) => total === count ? `${total}` : `${total} (${count} shown)`;
        tooltip.appendChild(el('div', 'counts',
            `Calls ${shown(n.callsCount, n.calls.length)} · called by ${shown(n.calledByCount, n.calledBy.length)}`));
        tooltip.appendChild(el('div', 'hint',
            n.level === 0 ? 'Click: open source' : 'Click: open source · Double-click: centre here'));
        tooltip.classList.add('visible');
        moveTooltip(event);
    }

    function moveTooltip(event) {
        const pad = 14;
        let x = event.clientX + pad, y = event.clientY + pad;
        const rect = tooltip.getBoundingClientRect();
        if (x + rect.width > window.innerWidth) x = event.clientX - rect.width - pad;
        if (y + rect.height > window.innerHeight) y = event.clientY - rect.height - pad;
        tooltip.style.left = `${Math.max(0, x)}px`;
        tooltip.style.top = `${Math.max(0, y)}px`;
    }

    function hideTooltip() {
        tooltip.classList.remove('visible');
    }

    // ------------------------------------------------------------------ search
    function showResults(message) {
        if (message.query !== searchInput.value) return; // stale
        resultItems = message.items;
        activeResult = resultItems.length ? 0 : -1;
        results.replaceChildren();
        if (!searchInput.value.trim()) {
            results.hidden = true;
            return;
        }
        if (resultItems.length === 0) {
            results.appendChild(el('div', 'empty', 'No matching functions'));
        }
        resultItems.forEach((item, i) => {
            const row = el('div', 'result');
            row.appendChild(el('span', 'name', item.name));
            row.appendChild(el('span', 'meta', `${item.file}:${item.line}`));
            row.appendChild(el('span', 'counts', `${plural(item.calledByCount, 'caller')} · ${plural(item.callsCount, 'call')}`));
            row.addEventListener('mousedown', (event) => {
                event.preventDefault();
                choose(i);
            });
            results.appendChild(row);
        });
        if (message.total > resultItems.length) {
            results.appendChild(el('div', 'empty', `${message.total - resultItems.length} more - refine the search`));
        }
        markActive();
        results.hidden = false;
    }

    function markActive() {
        [...results.querySelectorAll('.result')].forEach((row, i) => row.classList.toggle('active', i === activeResult));
    }

    function choose(i) {
        const item = resultItems[i];
        if (!item) return;
        results.hidden = true;
        searchInput.blur();
        vscode.postMessage({ type: 'focus', id: item.id });
    }

    searchInput.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => vscode.postMessage({ type: 'search', query: searchInput.value }), 150);
    });
    searchInput.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!resultItems.length) return;
            const step = event.key === 'ArrowDown' ? 1 : -1;
            activeResult = (activeResult + step + resultItems.length) % resultItems.length;
            markActive();
        } else if (event.key === 'Enter') {
            choose(activeResult);
        } else if (event.key === 'Escape') {
            results.hidden = true;
        }
    });
    searchInput.addEventListener('focus', () => {
        if (searchInput.value.trim() && results.childElementCount) results.hidden = false;
    });
    searchInput.addEventListener('blur', () => { results.hidden = true; });

    // ------------------------------------------------------------------ controls
    depthSelect.addEventListener('change', () =>
        vscode.postMessage({ type: 'setDepth', depth: Number(depthSelect.value) }));
    maxSelect.addEventListener('change', () =>
        vscode.postMessage({ type: 'setMaxNodes', maxNodes: Number(maxSelect.value) }));
    secondaryBox.addEventListener('change', () =>
        vscode.postMessage({ type: 'setIncludeSecondary', value: secondaryBox.checked }));
    document.getElementById('refresh').addEventListener('click', () =>
        vscode.postMessage({ type: 'refresh' }));

    let resizeTimer = null;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => { if (current) render(current); }, 150);
    });

    window.addEventListener('message', (event) => {
        const message = event.data;
        switch (message.type) {
            case 'graph':
                render(message);
                break;
            case 'searchResults':
                showResults(message);
                break;
            case 'scanning':
                setStatus('Building call graph...', 'scanning');
                break;
            case 'error':
                setStatus(message.message, 'error');
                break;
        }
    });

    // Legend
    const legend = el('div', 'legend');
    for (const [kind, label] of [['seed', 'Centred function'], ['caller', 'Callers'], ['callee', 'Callees']]) {
        const item = el('div', 'legend-item');
        item.appendChild(el('span', `legend-color ${kind}`));
        item.appendChild(el('span', '', label));
        legend.appendChild(item);
    }
    document.body.appendChild(legend);

    vscode.postMessage({ type: 'ready' });
})();
