import { documentKey, resourceKey, resolveTarget } from './wiki';
import type {
  DocumentKind,
  LinkKind,
  PublicWikiGraphSource,
  ResourceKind,
} from './wiki';

export interface GraphNode {
  key: string;
  id: string;
  title: string;
  kind: DocumentKind | ResourceKind;
  url?: string;
}
export interface GraphEdge {
  key: string;
  source: string;
  target: string;
  type: LinkKind | 'reference';
}
export interface WikiGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}
export interface Position {
  x: number;
  y: number;
}
export interface GraphLayout {
  positions: Map<string, Position>;
  width: number;
  height: number;
}

export function buildGraph(index: PublicWikiGraphSource): WikiGraph {
  const nodes: GraphNode[] = [
    ...index.documents.map((doc) => ({
      key: documentKey(doc.id),
      id: doc.id,
      title: doc.title,
      kind: doc.kind,
    })),
    ...index.resources.map((resource) => ({
      key: resourceKey(resource),
      id: resource.id,
      title: resource.title,
      kind: resource.kind,
      url: resource.url,
    })),
  ];
  const keys = new Set(nodes.map((node) => node.key));
  const edges = new Map<string, GraphEdge>();
  const addEdge = (
    source: string,
    target: string | undefined,
    type: GraphEdge['type'],
  ) => {
    if (!target || source === target || !keys.has(source) || !keys.has(target))
      return;
    const key = JSON.stringify([source, target, type]);
    edges.set(key, { key, source, target, type });
  };
  for (const doc of index.documents) {
    for (const link of doc.links)
      addEdge(documentKey(doc.id), resolveTarget(link.target, keys), link.type);
  }
  for (const resource of index.resources) {
    for (const id of resource.documentIds)
      addEdge(resourceKey(resource), documentKey(id), 'reference');
  }
  return { nodes, edges: [...edges.values()] };
}

export function filterGraphResources(
  graph: WikiGraph,
  allowedKeys?: ReadonlySet<string>,
): WikiGraph {
  if (allowedKeys === undefined) return graph;
  const nodes = graph.nodes.filter(
    (node) =>
      (node.kind !== 'post' && node.kind !== 'asset') ||
      allowedKeys.has(node.key),
  );
  const keys = new Set(nodes.map((node) => node.key));
  return {
    nodes,
    edges: graph.edges.filter(
      (edge) => keys.has(edge.source) && keys.has(edge.target),
    ),
  };
}

export function selectGraph(
  graph: WikiGraph,
  scope: 'local' | 'all',
  focus?: string,
): WikiGraph {
  if (
    focus &&
    /^(post|asset):/u.test(focus) &&
    !graph.nodes.some((node) => node.key === focus)
  )
    return { nodes: [], edges: [] };
  if (scope === 'all') return graph;
  if (!focus || !graph.nodes.some((node) => node.key === focus))
    return { nodes: [], edges: [] };
  const neighbors = new Set([focus]);
  for (const edge of graph.edges) {
    if (edge.source === focus) neighbors.add(edge.target);
    if (edge.target === focus) neighbors.add(edge.source);
  }
  return {
    nodes: graph.nodes.filter((node) => neighbors.has(node.key)),
    edges: graph.edges.filter(
      (edge) => neighbors.has(edge.source) && neighbors.has(edge.target),
    ),
  };
}

/**
 * The focus and every item within `depth` links of it, with the links among
 * them: what the large map shows before the reader asks for the whole wiki.
 */
export function selectNeighborhood(
  graph: WikiGraph,
  focus: string | undefined,
  depth = 2,
): WikiGraph {
  if (!focus || !graph.nodes.some((node) => node.key === focus))
    return { nodes: [], edges: [] };
  const neighbors = new Map<string, string[]>();
  const link = (from: string, to: string) => {
    const list = neighbors.get(from);
    if (list) list.push(to);
    else neighbors.set(from, [to]);
  };
  for (const edge of graph.edges) {
    link(edge.source, edge.target);
    link(edge.target, edge.source);
  }
  const reached = new Set([focus]);
  let frontier = [focus];
  for (let step = 0; step < depth && frontier.length; step++) {
    const next: string[] = [];
    for (const key of frontier)
      for (const other of neighbors.get(key) || [])
        if (!reached.has(other)) {
          reached.add(other);
          next.push(other);
        }
    frontier = next;
  }
  return {
    nodes: graph.nodes.filter((node) => reached.has(node.key)),
    edges: graph.edges.filter(
      (edge) => reached.has(edge.source) && reached.has(edge.target),
    ),
  };
}

// Items without any connection gather in a grid this far from the connected
// ones, so the empty space itself shows that nothing links them.
export const UNCONNECTED_GAP = 160;
const UNCONNECTED_COLUMN_STEP = 200;
const UNCONNECTED_ROW_STEP = 130;
const MARGIN_X = 220;
const MARGIN_Y = 160;

// Deterministic, finite layout. No animation loop, timers, physics subscriptions or workers.
// Breadth-first ordering is O(V + E); collision relaxation is capped at 120 connected nodes / 60 passes.
// `aspect` is the frame's width ÷ height: unconnected items go beside or below
// the connected ones, whichever keeps the whole drawing larger in that frame.
export function layoutGraph(
  graph: WikiGraph,
  focus?: string,
  aspect = 1.5,
): GraphLayout {
  const positions = new Map<string, Position>();
  if (!graph.nodes.length) return { positions, width: 360, height: 260 };
  const neighbors = new Map(
    graph.nodes.map((node) => [node.key, new Set<string>()]),
  );
  for (const edge of graph.edges) {
    neighbors.get(edge.source)?.add(edge.target);
    neighbors.get(edge.target)?.add(edge.source);
  }
  const connected = graph.nodes.filter(
    (node) => (neighbors.get(node.key)?.size || 0) > 0,
  );
  const unconnected = graph.nodes
    .filter((node) => !neighbors.get(node.key)?.size)
    .sort(
      (a, b) =>
        Number(b.key === focus) - Number(a.key === focus) ||
        a.key.localeCompare(b.key),
    );
  // Only a connected focus anchors the drawing; an unconnected one stays in its group.
  const pinned = connected.some((node) => node.key === focus)
    ? focus
    : undefined;
  layoutConnected(connected, graph.edges, neighbors, pinned, positions);
  placeUnconnected(unconnected, positions, aspect);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const position of positions.values()) {
    minX = Math.min(minX, position.x);
    minY = Math.min(minY, position.y);
    maxX = Math.max(maxX, position.x);
    maxY = Math.max(maxY, position.y);
  }
  const width = Math.max(320, maxX - minX + MARGIN_X);
  const height = Math.max(240, maxY - minY + MARGIN_Y);
  for (const position of positions.values()) {
    position.x += (width - maxX - minX) / 2;
    position.y += (height - maxY - minY) / 2;
  }
  return { positions, width, height };
}

function layoutConnected(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  neighbors: ReadonlyMap<string, ReadonlySet<string>>,
  focus: string | undefined,
  positions: Map<string, Position>,
) {
  if (!nodes.length) return;
  const roots = [...nodes].sort(
    (a, b) =>
      Number(b.key === focus) - Number(a.key === focus) ||
      (neighbors.get(b.key)?.size || 0) - (neighbors.get(a.key)?.size || 0) ||
      a.key.localeCompare(b.key),
  );
  const seen = new Set<string>();
  const order: string[] = [];
  for (const root of roots) {
    if (seen.has(root.key)) continue;
    const queue = [root.key];
    seen.add(root.key);
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const key = queue[cursor];
      order.push(key);
      for (const neighbor of neighbors.get(key) || []) {
        if (!seen.has(neighbor)) {
          seen.add(neighbor);
          queue.push(neighbor);
        }
      }
    }
  }
  order.forEach((key, i) => {
    const angle = i * 2.399963229728653;
    const radius = i ? 105 * Math.sqrt(i) : 0;
    positions.set(key, {
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
    });
  });
  if (nodes.length <= 120) {
    for (let step = 0; step < 60; step++) {
      const cooling = 1 - step / 70;
      for (const edge of edges) {
        const a = positions.get(edge.source)!;
        const b = positions.get(edge.target)!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const distance = Math.hypot(dx, dy) || 1;
        const force = (distance - 180) * 0.014 * cooling;
        const fx = (dx / distance) * force;
        const fy = (dy / distance) * force;
        if (edge.source !== focus) {
          a.x += fx;
          a.y += fy;
        }
        if (edge.target !== focus) {
          b.x -= fx;
          b.y -= fy;
        }
      }
      for (let i = 0; i < order.length; i++) {
        for (let j = i + 1; j < order.length; j++) {
          const a = positions.get(order[i])!;
          const b = positions.get(order[j])!;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const distance = Math.hypot(dx, dy) || 1;
          if (distance >= 150) continue;
          const force = (150 - distance) * 0.08 * cooling;
          const fx = (dx / distance) * force;
          const fy = (dy / distance) * force;
          if (order[i] !== focus) {
            a.x -= fx;
            a.y -= fy;
          }
          if (order[j] !== focus) {
            b.x += fx;
            b.y += fy;
          }
        }
      }
    }
  }
}

function placeUnconnected(
  nodes: readonly GraphNode[],
  positions: Map<string, Position>,
  aspect: number,
) {
  if (!nodes.length) return;
  const points = [...positions.values()];
  const cluster = points.length
    ? {
        minX: Math.min(...points.map((point) => point.x)),
        maxX: Math.max(...points.map((point) => point.x)),
        minY: Math.min(...points.map((point) => point.y)),
        maxY: Math.max(...points.map((point) => point.y)),
      }
    : null;
  const clusterWidth = cluster ? cluster.maxX - cluster.minX : 0;
  const clusterHeight = cluster ? cluster.maxY - cluster.minY : 0;
  const grid = (columns: number) => ({
    width: (columns - 1) * UNCONNECTED_COLUMN_STEP,
    height: (Math.ceil(nodes.length / columns) - 1) * UNCONNECTED_ROW_STEP,
  });
  let best = { below: false, columns: 1, scale: -1 };
  for (const below of cluster ? [false, true] : [false]) {
    for (let columns = 1; columns <= nodes.length; columns++) {
      const { width, height } = grid(columns);
      const spanWidth = !cluster
        ? width
        : below
          ? Math.max(clusterWidth, width)
          : clusterWidth + UNCONNECTED_GAP + width;
      const spanHeight = !cluster
        ? height
        : below
          ? clusterHeight + UNCONNECTED_GAP + height
          : Math.max(clusterHeight, height);
      // The scale at which the whole drawing fits a frame of this aspect.
      const scale = Math.min(
        aspect / Math.max(320, spanWidth + MARGIN_X),
        1 / Math.max(240, spanHeight + MARGIN_Y),
      );
      if (scale > best.scale + 1e-12) best = { below, columns, scale };
    }
  }
  const { below, columns } = best;
  const { width, height } = grid(columns);
  const left = !cluster
    ? -width / 2
    : below
      ? (cluster.minX + cluster.maxX - width) / 2
      : cluster.maxX + UNCONNECTED_GAP;
  const top = !cluster
    ? -height / 2
    : below
      ? cluster.maxY + UNCONNECTED_GAP
      : (cluster.minY + cluster.maxY - height) / 2;
  nodes.forEach((node, index) => {
    positions.set(node.key, {
      x: left + (index % columns) * UNCONNECTED_COLUMN_STEP,
      y: top + Math.floor(index / columns) * UNCONNECTED_ROW_STEP,
    });
  });
}

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}
export const ZOOM_LIMITS = { min: 0.2, max: 6 };
export function zoomCamera(
  camera: Camera,
  factor: number,
  anchor: Position,
  limits: { min: number; max: number } = ZOOM_LIMITS,
): Camera {
  const zoom = Math.max(limits.min, Math.min(limits.max, camera.zoom * factor));
  const ratio = zoom / camera.zoom;
  return {
    zoom,
    x: anchor.x - (anchor.x - camera.x) * ratio,
    y: anchor.y - (anchor.y - camera.y) * ratio,
  };
}
