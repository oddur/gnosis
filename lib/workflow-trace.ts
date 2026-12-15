import type { WorkflowGraph, WorkflowPort } from './workflow-graph';

/** Lay out the existing focused projection as a single readable column alongside the job inspector.
 * Consecutive jobs connect vertically. Longer dependencies use the margins, never another card. */
export function workflowTrace<T extends Pick<WorkflowGraph, 'nodes' | 'edges' | 'focus'>>(graph: T): T {
  if (!graph.focus) return graph;
  const gap = 38;
  const nodesById = new Map(
    graph.nodes.map((node) => [
      node.id,
      {
        node,
        incoming: 0,
        outgoing: [] as string[],
      },
    ])
  );
  for (const { source, target } of graph.edges) {
    const from = nodesById.get(source),
      to = nodesById.get(target);
    if (!from || !to) return graph;
    from.outgoing.push(target);
    to.incoming++;
  }
  const order = [...nodesById.values()].filter((item) => !item.incoming);
  for (const item of order) {
    for (const id of item.outgoing) {
      const next = nodesById.get(id);
      if (next && --next.incoming === 0) order.push(next);
    }
  }
  // Keep the original routed graph if a provider reports a cycle.
  if (order.length !== graph.nodes.length) return graph;
  let y = 0;
  const nodes = order.map(({ node }) => {
    const height = node.collapsed ? 48 : node.outsidePrerequisites?.length ? 110 : 84;
    const result = { ...node, x: 0, y, height, ports: [] as WorkflowPort[] };
    y += height + gap;
    return result;
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const lanes = { left: [] as number[], right: [] as number[] };
  const port = (node: (typeof nodes)[number], type: WorkflowPort['type'], id: string, x: number, offset: number) => {
    node.ports.push({ id: type + ':' + id, type, x, y: offset });
    return { x, y: node.y + offset };
  };
  const edges = graph.edges.map((edge) => {
    const from = byId.get(edge.source),
      to = byId.get(edge.target);
    if (!from || !to) return edge;
    if (to.y === from.y + from.height + gap) {
      return {
        ...edge,
        points: [port(from, 'source', edge.id, 122, from.height), port(to, 'target', edge.id, 122, 0)],
      };
    }
    const left = (nodesById.get(from.id)?.outgoing.length ?? 0) > 1;
    const tracks = left ? lanes.left : lanes.right;
    const available = tracks.findIndex((end) => end < from.y);
    const lane = available === -1 ? tracks.length : available;
    tracks[lane] = to.y;
    const side = left ? 0 : 244;
    const x = side + (left ? -1 : 1) * (18 + lane * 8);
    const start = port(from, 'source', edge.id, side, from.height / 2 + 8);
    const end = port(to, 'target', edge.id, side, to.height / 2 - 8);
    return { ...edge, points: [start, { x, y: start.y }, { x, y: end.y }, end] };
  });
  return { ...graph, nodes, edges };
}
