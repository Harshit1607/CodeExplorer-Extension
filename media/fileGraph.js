(function () {
    const vscode = acquireVsCodeApi();

    let simulation = null;
    let svg = null;
    let container = null;
    let currentData = null;
    let selectedNode = null;

    const width = 400;
    const height = 400;

    function init() {
        svg = d3.select('#graph')
            .attr('width', '100%')
            .attr('height', '100%')
            .attr('viewBox', [0, 0, width, height]);

        svg.append('defs').append('marker')
            .attr('id', 'arrowhead')
            .attr('viewBox', '-0 -5 10 10')
            .attr('refX', 20)
            .attr('refY', 0)
            .attr('orient', 'auto')
            .attr('markerWidth', 6)
            .attr('markerHeight', 6)
            .append('path')
            .attr('d', 'M 0,-5 L 10,0 L 0,5')
            .attr('fill', '#6b7280');

        container = svg.append('g');

        const zoom = d3.zoom()
            .scaleExtent([0.1, 4])
            .on('zoom', (event) => {
                container.attr('transform', event.transform);
            });

        svg.call(zoom);

        vscode.postMessage({ type: 'ready' });
    }

    function updateStatus(message, type = '') {
        const status = document.getElementById('status');
        status.textContent = message;
        status.className = type;
    }

    function renderGraph(data) {
        currentData = data;
        selectedNode = data.activeFile;

        container.selectAll('*').remove();

        if (!data.nodes || data.nodes.length === 0) {
            updateStatus('No dependencies found for this file');
            return;
        }

        updateStatus(`${data.nodes.length} files, ${data.links.length} connections`);

        const nodeMap = new Map(data.nodes.map(n => [n.id, n]));

        const links = data.links.map(l => ({
            ...l,
            source: nodeMap.get(l.source) || l.source,
            target: nodeMap.get(l.target) || l.target
        }));

        simulation = d3.forceSimulation(data.nodes)
            .force('link', d3.forceLink(links).id(d => d.id).distance(80))
            .force('charge', d3.forceManyBody().strength(-200))
            .force('center', d3.forceCenter(width / 2, height / 2))
            .force('collision', d3.forceCollide().radius(30));

        const link = container.append('g')
            .attr('class', 'links')
            .selectAll('line')
            .data(links)
            .enter()
            .append('line')
            .attr('class', d => `link ${d.type}`)
            .attr('marker-end', 'url(#arrowhead)');

        const node = container.append('g')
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

        node.append('circle')
            .attr('r', d => d.type === 'active' ? 12 : 8);

        node.append('text')
            .attr('dy', 20)
            .text(d => d.label.length > 15 ? d.label.substring(0, 12) + '...' : d.label);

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
            clearHighlight(data.nodes, links, node, link);
        });

        simulation.on('tick', () => {
            link
                .attr('x1', d => d.source.x)
                .attr('y1', d => d.source.y)
                .attr('x2', d => d.target.x)
                .attr('y2', d => d.target.y);

            node.attr('transform', d => `translate(${d.x},${d.y})`);
        });
    }

    function highlightConnections(d, nodes, links, nodeSelection, linkSelection) {
        const connectedNodes = new Set([d.id]);
        const connectedLinks = new Set();

        links.forEach((link, i) => {
            const sourceId = typeof link.source === 'object' ? link.source.id : link.source;
            const targetId = typeof link.target === 'object' ? link.target.id : link.target;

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

    function clearHighlight(nodes, links, nodeSelection, linkSelection) {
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
            <strong>${d.label}</strong><br>
            <span style="color: var(--vscode-descriptionForeground)">${d.fullPath}</span><br>
            <span style="color: var(--vscode-descriptionForeground)">Language: ${d.language}</span>
        `;
        tooltip.style.left = (event.pageX + 10) + 'px';
        tooltip.style.top = (event.pageY - 10) + 'px';
        tooltip.classList.add('visible');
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
                updateStatus('Scanning workspace...', 'scanning');
                break;
            case 'error':
                updateStatus(message.message, 'error');
                break;
        }
    });

    init();
})();
