(function () {
    const vscode = acquireVsCodeApi();

    // Short badge, display name and ring colour for every language the scanner reports.
    const LANGUAGES = {
        typescript: { short: 'TS', name: 'TypeScript', color: '#3178c6' },
        javascript: { short: 'JS', name: 'JavaScript', color: '#f1e05a' },
        vue: { short: 'VUE', name: 'Vue', color: '#41b883' },
        svelte: { short: 'SV', name: 'Svelte', color: '#ff3e00' },
        python: { short: 'PY', name: 'Python', color: '#3572a5' },
        java: { short: 'JAVA', name: 'Java', color: '#b07219' },
        kotlin: { short: 'KT', name: 'Kotlin', color: '#a97bff' },
        go: { short: 'GO', name: 'Go', color: '#00add8' },
        rust: { short: 'RS', name: 'Rust', color: '#dea584' },
        c: { short: 'C', name: 'C', color: '#a8b9cc' },
        cpp: { short: 'C++', name: 'C/C++', color: '#f34b7d' },
        csharp: { short: 'C#', name: 'C#', color: '#178600' },
        php: { short: 'PHP', name: 'PHP', color: '#777bb4' },
        ruby: { short: 'RB', name: 'Ruby', color: '#cc342d' }
    };
    const UNKNOWN_LANGUAGE = { short: '', name: 'Unknown', color: '#6b7280' };
    const languageOf = (d) => LANGUAGES[d.language] || UNKNOWN_LANGUAGE;
    const nodeRadius = (d) => {
        if (d.type === 'active') return 16;
        if (d.type === 'indirect') return 8;
        return 12;
    };

    let simulation = null;
    let svg = null;
    let zoomContent = null;
    let currentData = null;

    let width = window.innerWidth;
    let height = window.innerHeight;

    function init() {
        svg = d3.select('#graph')
            .attr('width', '100%')
            .attr('height', '100%');

        // Arrowhead definition
        svg.append('defs').append('marker')
            .attr('id', 'arrowhead')
            .attr('viewBox', '-0 -5 10 10')
            .attr('refX', 25)
            .attr('refY', 0)
            .attr('orient', 'auto')
            .attr('markerWidth', 6)
            .attr('markerHeight', 6)
            .append('path')
            .attr('d', 'M 0,-5 L 10,0 L 0,5')
            .attr('fill', '#6366f1');

        zoomContent = svg.append('g');

        const zoom = d3.zoom()
            .scaleExtent([0.1, 8])
            .on('zoom', (event) => {
                zoomContent.attr('transform', event.transform);
            });

        svg.call(zoom);

        // Resize handler
        window.addEventListener('resize', () => {
            width = window.innerWidth;
            height = window.innerHeight;
            if (currentData) renderGraph(currentData);
        });

        // Add Legend
        d3.select('.legend').remove();
        const legend = d3.select('body').append('div')
            .attr('class', 'legend');

        const legendItems = [
            { label: 'Selected Files', color: 'active' },
            { label: 'Imports', color: 'import' },
            { label: 'Imported By', color: 'importedBy' },
            { label: 'Indirect (2nd Level)', color: 'indirect' }
        ];

        legendItems.forEach(item => {
            const div = legend.append('div').attr('class', 'legend-item');
            div.append('div').attr('class', `legend-color ${item.color}`);
            div.append('span').text(item.label);
        });
        legend.append('div').attr('class', 'legend-languages');

        vscode.postMessage({ type: 'ready' });
    }

    function updateStatus(message, type = '') {
        const status = document.getElementById('status');
        if (status) {
            status.textContent = message;
            status.className = type;
        }
    }

    function renderGraph(data) {
        currentData = data;
        
        width = window.innerWidth;
        height = window.innerHeight;
        svg.attr('viewBox', [0, 0, width, height]);

        zoomContent.selectAll('*').remove();
        updateLanguageLegend(data.nodes || []);

        if (!data.nodes || data.nodes.length === 0) {
            updateStatus('No connections found');
            return;
        }

        updateStatus(`${data.nodes.length} files found`);

        const nodeMap = new Map(data.nodes.map(n => [n.id, n]));

        const links = data.links.map(l => ({
            ...l,
            source: nodeMap.get(l.source) || l.source,
            target: nodeMap.get(l.target) || l.target
        })).filter(l => l.source && l.target);

        simulation = d3.forceSimulation(data.nodes)
            .force('link', d3.forceLink(links).id(d => d.id).distance(150))
            .force('charge', d3.forceManyBody().strength(-400))
            .force('center', d3.forceCenter(width / 2, height / 2))
            .force('collision', d3.forceCollide().radius(50))
            .force('x', d3.forceX(width / 2).strength(0.1))
            .force('y', d3.forceY(height / 2).strength(0.1));

        const link = zoomContent.append('g')
            .attr('class', 'links')
            .selectAll('line')
            .data(links)
            .enter()
            .append('line')
            .attr('class', d => `link ${d.type}`)
            .attr('marker-end', 'url(#arrowhead)');

        const node = zoomContent.append('g')
            .attr('class', 'nodes')
            .selectAll('g')
            .data(data.nodes)
            .enter()
            .append('g')
            .attr('class', d => `node ${d.type}`)
            .call(d3.drag()
                .on('start', dragstarted)
                .on('drag', dragged)
                .on('end', dragended));

        // Outer ring in the language colour; the fill keeps encoding the node's relationship.
        node.append('circle')
            .attr('class', 'lang-ring')
            .attr('r', d => nodeRadius(d) + 3)
            .attr('stroke', d => languageOf(d).color);

        node.append('circle')
            .attr('class', 'node-body')
            .attr('r', nodeRadius);

        node.filter(d => d.type !== 'indirect' && languageOf(d).short)
            .append('text')
            .attr('class', 'lang-badge')
            .attr('dy', '0.35em')
            .style('font-size', d => (languageOf(d).short.length > 2 ? 6 : 8) + 'px')
            .text(d => languageOf(d).short);

        node.append('text')
            .attr('class', 'node-label')
            .attr('dy', 30)
            .text(d => d.label.length > 25 ? d.label.substring(0, 22) + '...' : d.label);

        node.on('click', (event, d) => {
            event.stopPropagation();
            highlightConnections(d, data.nodes, links, node, link);
        });

        node.on('dblclick', (event, d) => {
            event.stopPropagation();
            vscode.postMessage({
                type: 'openFile',
                filePath: d.fullPath
            });
        });

        node.on('mouseover', (event, d) => {
            showTooltip(event, d);
        });

        node.on('mouseout', () => {
            hideTooltip();
        });

        svg.on('click', () => {
            clearHighlight(node, link);
        });

        simulation.on('tick', () => {
            link
                .attr('x1', d => d.source.x)
                .attr('y1', d => d.source.y)
                .attr('x2', d => d.target.x)
                .attr('y2', d => d.target.y);

            node.attr('transform', d => `translate(${d.x},${d.y})`);
        });
        
        // Dynamic Zoom to Fit
        setTimeout(() => {
           const bounds = zoomContent.node().getBBox();
           if (bounds.width > 0 && bounds.height > 0) {
                const fullWidth = width;
                const fullHeight = height;
                const dx = bounds.width;
                const dy = bounds.height;
                const x = bounds.x + dx / 2;
                const y = bounds.y + dy / 2;
                const scale = 0.85 / Math.max(dx / fullWidth, dy / fullHeight);
                const translate = [fullWidth / 2 - scale * x, fullHeight / 2 - scale * y];

                svg.transition().duration(750).call(
                    d3.zoom().transform,
                    d3.zoomIdentity.translate(translate[0], translate[1]).scale(scale)
                );
           }
        }, 150);
    }

    function highlightConnections(d, nodes, links, nodeSelection, linkSelection) {
        const connectedNodes = new Set([d.id]);
        const connectedLinks = new Set();

        links.forEach((link, i) => {
            const sourceId = link.source.id;
            const targetId = link.target.id;

            if (sourceId === d.id || targetId === d.id) {
                connectedNodes.add(sourceId);
                connectedNodes.add(targetId);
                connectedLinks.add(i);
            }
        });

        nodeSelection
            .classed('highlighted', n => connectedNodes.has(n.id))
            .classed('dimmed', n => !connectedNodes.has(n.id));

        linkSelection
            .classed('highlighted', (l, i) => connectedLinks.has(i))
            .classed('dimmed', (l, i) => !connectedLinks.has(i));
    }

    function clearHighlight(nodeSelection, linkSelection) {
        nodeSelection
            .classed('highlighted', false)
            .classed('dimmed', false);

        linkSelection
            .classed('highlighted', false)
            .classed('dimmed', false);
    }

    function showTooltip(event, d) {
        const tooltip = document.getElementById('tooltip');
        tooltip.innerHTML = `
            <strong>${d.label}</strong>
            <div style="color: #9ca3af; font-size: 10px; margin-bottom: 4px;">${d.fullPath}</div>
            <div style="display: flex; gap: 8px; margin-top: 6px;">
                <span style="background: rgba(59, 130, 246, 0.2); color: ${languageOf(d).color}; padding: 2px 6px; border-radius: 4px; font-size: 10px;">${languageOf(d).name}</span>
                <span style="background: rgba(255, 255, 255, 0.1); color: #fff; padding: 2px 6px; border-radius: 4px; font-size: 10px;">${d.type.toUpperCase()}</span>
            </div>
        `;
        tooltip.style.left = (event.pageX + 15) + 'px';
        tooltip.style.top = (event.pageY - 15) + 'px';
        tooltip.classList.add('visible');
    }

    function updateLanguageLegend(nodes) {
        const container = d3.select('.legend-languages');
        container.selectAll('*').remove();
        const present = Array.from(new Set(nodes.map(n => n.language)))
            .filter(lang => LANGUAGES[lang])
            .sort((a, b) => LANGUAGES[a].name.localeCompare(LANGUAGES[b].name));
        if (present.length < 2) {
            return; // a single language needs no key
        }
        present.forEach(lang => {
            const div = container.append('div').attr('class', 'legend-item');
            div.append('div').attr('class', 'legend-ring').style('border-color', LANGUAGES[lang].color);
            div.append('span').text(LANGUAGES[lang].name);
        });
    }

    function hideTooltip() {
        const tooltip = document.getElementById('tooltip');
        tooltip.classList.remove('visible');
    }

    function dragstarted(event) {
        if (!event.active) simulation.alphaTarget(0.3).restart();
        event.subject.fx = event.subject.x;
        event.subject.fy = event.subject.y;
    }

    function dragged(event) {
        event.subject.fx = event.x;
        event.subject.fy = event.y;
    }

    function dragended(event) {
        if (!event.active) simulation.alphaTarget(0);
        event.subject.fx = null;
        event.subject.fy = null;
    }

    window.addEventListener('message', event => {
        const message = event.data;

        switch (message.type) {
            case 'updateGraph':
                renderGraph(message.data);
                break;
            case 'scanning':
                updateStatus('Analyzing Project structure...', 'scanning');
                break;
            case 'error':
                updateStatus(message.message, 'error');
                break;
        }
    });

    init();
})();


