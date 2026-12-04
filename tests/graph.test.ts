import { describe, expect, it } from 'vitest';
import fixture from './fixtures/public-wiki.json';
import {
  buildGraph,
  filterGraphResources,
  layoutGraph,
  selectGraph,
  selectNeighborhood,
  UNCONNECTED_GAP,
  zoomCamera,
} from '../src/domain/graph';
import { validateIndex } from '../src/domain/validation';
import { documentKey, resourceKey } from '../src/domain/wiki';

const index = validateIndex(fixture);
const graph = buildGraph(index);
const focus = documentKey(index.documents[0].id);

describe('only explicit public relationships become edges', () => {
  it('creates document and resource keys without corrupting reserved characters', () => {
    expect(graph.nodes).toHaveLength(7);
    expect(graph.nodes.map((node) => node.key)).toContain(
      'asset:자료:a/b?x&y',
    );
    expect(graph.nodes.map((node) => node.key)).toContain(
      'doc:읽기/기록?#%한글',
    );
  });
  it('does not connect documents that only share a tag', () => {
    expect(
      graph.edges.some(
        (edge) =>
          edge.source === 'doc:fixture-only-amu-test' ||
          edge.target === 'doc:fixture-only-amu-test',
      ),
    ).toBe(false);
    expect(graph.edges).toHaveLength(6);
  });
  it('deduplicates explicit links and rejects phantom/self edges defensively', () => {
    const value = structuredClone(index);
    value.documents[0].links.push(
      value.documents[0].links[0],
      { target: focus, type: 'related' },
      { target: 'does-not-exist', type: 'uses' },
    );
    expect(buildGraph(value).edges).toEqual(graph.edges);
  });
  it('supports both explicit doc keys and raw document IDs', () => {
    const value = structuredClone(index);
    value.documents[0].links[0].target = index.documents[1].id;
    expect(buildGraph(value).edges).toEqual(graph.edges);
  });
  it('takes only one hop in either direction and includes linked resources', () => {
    const local = selectGraph(graph, 'local', focus);
    expect(new Set(local.nodes.map((node) => node.key))).toEqual(
      new Set([focus, 'doc:프로젝트:a&b', 'doc:질문', 'post:글/한글?#%']),
    );
    expect(local.nodes.map((node) => node.key)).not.toContain('doc:결정');
    expect(local.nodes.map((node) => node.key)).not.toContain(
      'asset:자료:a/b?x&y',
    );
    expect(
      local.edges.every(
        (edge) =>
          local.nodes.some((node) => node.key === edge.source) &&
          local.nodes.some((node) => node.key === edge.target),
      ),
    ).toBe(true);
  });
  it('supports post and asset focus with their document neighbors', () => {
    expect(
      selectGraph(graph, 'local', 'post:글/한글?#%').nodes.map(
        (node) => node.key,
      ),
    ).toEqual([focus, 'post:글/한글?#%']);
    expect(
      selectGraph(graph, 'local', 'asset:자료:a/b?x&y').nodes.map(
        (node) => node.key,
      ),
    ).toEqual(['doc:프로젝트:a&b', 'asset:자료:a/b?x&y']);
  });
  it('returns no placeholder nodes or hidden counts for unknown focus', () => {
    expect(selectGraph(graph, 'local', 'doc:unknown')).toEqual({
      nodes: [],
      edges: [],
    });
    expect(selectGraph(graph, 'local')).toEqual({ nodes: [], edges: [] });
  });
  it('keeps every public node in the all view, including isolated nodes', () => {
    expect(selectGraph(graph, 'all')).toBe(graph);
  });
});

describe('the surroundings of an item, for the large map', () => {
  const keys = (value: ReturnType<typeof selectNeighborhood>) =>
    new Set(value.nodes.map((node) => node.key));
  it('reaches two links from the item, in either direction, and no further', () => {
    // 질문 → 읽기 → 프로젝트 → 결정: three links from 질문 to 결정.
    expect(keys(selectNeighborhood(graph, 'doc:질문'))).toEqual(
      new Set(['doc:질문', focus, 'doc:프로젝트:a&b', 'post:글/한글?#%']),
    );
    expect(keys(selectNeighborhood(graph, focus))).toEqual(
      new Set([
        focus,
        'doc:프로젝트:a&b',
        'doc:질문',
        'post:글/한글?#%',
        'doc:결정',
        'asset:자료:a/b?x&y',
      ]),
    );
    expect(keys(selectNeighborhood(graph, focus, 1))).toEqual(
      keys(selectGraph(graph, 'local', focus)),
    );
  });
  it('keeps the links among the items it shows, and only those', () => {
    const near = selectNeighborhood(graph, 'doc:질문');
    const shown = keys(near);
    expect(near.edges).toEqual(
      graph.edges.filter(
        (edge) => shown.has(edge.source) && shown.has(edge.target),
      ),
    );
    expect(near.edges.length).toBeGreaterThan(0);
  });
  it('is the item alone when nothing links to it', () => {
    const alone = selectNeighborhood(graph, 'doc:fixture-only-amu-test');
    expect(alone.nodes.map((node) => node.key)).toEqual([
      'doc:fixture-only-amu-test',
    ]);
    expect(alone.edges).toEqual([]);
  });
  it('is empty for an unknown or missing item', () => {
    expect(selectNeighborhood(graph, 'doc:unknown').nodes).toEqual([]);
    expect(selectNeighborhood(graph, undefined).nodes).toEqual([]);
  });
});

describe('parent resources filter every graph surface before selection', () => {
  it('keeps all resources when the parent contract is absent', () => {
    expect(filterGraphResources(graph)).toBe(graph);
  });
  it('keeps documents and only the allowed resources and their edges', () => {
    const value = structuredClone(index);
    value.documents[0].links.push({
      target: resourceKey(value.resources[1]),
      type: 'uses',
    });
    const original = buildGraph(value);
    const filtered = filterGraphResources(
      original,
      new Set([resourceKey(value.resources[0]), 'post:unknown']),
    );
    expect(filtered.nodes.map((node) => node.key)).toEqual([
      ...index.documents.map((doc) => documentKey(doc.id)),
      resourceKey(index.resources[0]),
    ]);
    const hiddenKey = resourceKey(index.resources[1]);
    expect(filtered.edges).toEqual(
      original.edges.filter(
        (edge) => edge.source !== hiddenKey && edge.target !== hiddenKey,
      ),
    );
    expect(original.nodes).toHaveLength(7);
  });
  it('keeps no resource placeholders or dangling links after an empty replacement', () => {
    const filtered = filterGraphResources(graph, new Set());
    expect(filtered.nodes).toHaveLength(index.documents.length);
    expect(
      filtered.edges.every(
        (edge) =>
          edge.source.startsWith('doc:') && edge.target.startsWith('doc:'),
      ),
    ).toBe(true);
    for (const resource of index.resources) {
      for (const scope of ['all', 'local'] as const) {
        expect(selectGraph(filtered, scope, resourceKey(resource))).toEqual({
          nodes: [],
          edges: [],
        });
      }
    }
  });
});

describe('bounded, deterministic graph layout and camera', () => {
  it('lays out every selected node within finite bounds, deterministically', () => {
    const local = selectGraph(graph, 'local', focus);
    const layout = layoutGraph(local, focus);
    expect(layout).toEqual(layoutGraph(local, focus));
    expect(layout.positions.size).toBe(local.nodes.length);
    for (const point of layout.positions.values()) {
      expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(layout.width);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeLessThanOrEqual(layout.height);
    }
  });
  it('handles thousands of nodes without pairwise relaxation or animation', () => {
    const large = {
      nodes: Array.from({ length: 5000 }, (_, i) => ({
        key: `doc:${i}`,
        id: String(i),
        title: `Node ${i}`,
        kind: 'concept' as const,
      })),
      edges: [],
    };
    const layout = layoutGraph(large);
    expect(layout.positions.size).toBe(5000);
    expect(
      Number.isFinite(layout.width) && Number.isFinite(layout.height),
    ).toBe(true);
  });
  it('preserves the zoom anchor and enforces zoom limits', () => {
    const camera = { x: 10, y: 20, zoom: 1 };
    const point = { x: 100, y: 150 };
    const zoomed = zoomCamera(camera, 2, point);
    expect((point.x - zoomed.x) / zoomed.zoom).toBe(
      (point.x - camera.x) / camera.zoom,
    );
    expect((point.y - zoomed.y) / zoomed.zoom).toBe(
      (point.y - camera.y) / camera.zoom,
    );
    expect(zoomCamera(camera, 1000, point).zoom).toBe(6);
    expect(zoomCamera(camera, 0.0001, point).zoom).toBe(0.2);
    // A map drawn small may be zoomed further, up to the limit it is given.
    expect(
      zoomCamera(camera, 1000, point, { min: 0.2, max: 24 }).zoom,
    ).toBe(24);
  });
});

describe('items without any connection', () => {
  const all = selectGraph(graph, 'all');
  const lonely = documentKey('fixture-only-amu-test');
  const apart = (layout: ReturnType<typeof layoutGraph>) => {
    const others = all.nodes
      .filter((node) => node.key !== lonely)
      .map((node) => layout.positions.get(node.key)!);
    const point = layout.positions.get(lonely)!;
    return {
      right: point.x - Math.max(...others.map((other) => other.x)),
      below: point.y - Math.max(...others.map((other) => other.y)),
    };
  };
  it('gather beside the connected ones in a wide frame and below them in a tall one', () => {
    const wide = layoutGraph(all, undefined, 4);
    expect(apart(wide).right).toBeGreaterThanOrEqual(UNCONNECTED_GAP - 1e-9);
    const tall = layoutGraph(all, undefined, 0.5);
    expect(apart(tall).below).toBeGreaterThanOrEqual(UNCONNECTED_GAP - 1e-9);
    expect(tall).toEqual(layoutGraph(all, undefined, 0.5));
  });
  it('keep an unconnected focus in their group instead of anchoring the connected ones', () => {
    expect(layoutGraph(all, lonely, 1.5)).toEqual(
      layoutGraph(all, undefined, 1.5),
    );
  });
  it('line up in a row or a column to suit the frame', () => {
    const nodes = ['가', '나', '다'].map((id) => ({
      key: documentKey(id),
      id,
      title: id,
      kind: 'concept' as const,
    }));
    const row = layoutGraph({ nodes, edges: [] }, undefined, 4);
    expect(new Set([...row.positions.values()].map((p) => p.y)).size).toBe(1);
    const column = layoutGraph({ nodes, edges: [] }, undefined, 0.3);
    expect(new Set([...column.positions.values()].map((p) => p.x)).size).toBe(
      1,
    );
  });
});
