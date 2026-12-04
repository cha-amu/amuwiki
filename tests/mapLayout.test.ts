import { describe, expect, it } from 'vitest';
import { selectNeighborhood } from '../src/domain/graph';
import type { WikiGraph } from '../src/domain/graph';
import { mapNameBox, mapNodeShape, visibleMapLabels } from '../src/domain/labels';
import {
  connectionCounts,
  layoutMap,
  MAP_UNCONNECTED_GAP,
  mapLabelItems,
  mapView,
  packRects,
  planMap,
} from '../src/domain/mapLayout';
import type { MapLayout } from '../src/domain/mapLayout';

const node = (id: string, title = id) => ({
  key: 'doc:' + id,
  id,
  title,
  kind: 'concept' as const,
});
const edge = (a: string, b: string) => ({
  key: a + '>' + b,
  source: 'doc:' + a,
  target: 'doc:' + b,
  type: 'related' as const,
});
/** A wiki of term documents: trees of a few sizes, pairs, and unlinked terms. */
function wiki(groupSizes: number[], unlinked: number): WikiGraph {
  const nodes: WikiGraph['nodes'] = [];
  const edges: WikiGraph['edges'] = [];
  groupSizes.forEach((size, g) => {
    for (let i = 0; i < size; i++) {
      const id = 'g' + g + '-' + i;
      nodes.push(node(id, '용어 ' + g + '-' + i));
      // Each term links to an earlier one of its group; every seventh also
      // closes a cycle, as terms mistaken for one another do.
      if (i) edges.push(edge(id, 'g' + g + '-' + Math.floor((i - 1) / 2)));
      if (i > 3 && i % 7 === 0) edges.push(edge(id, 'g' + g + '-' + (i - 3)));
    }
  });
  for (let i = 0; i < unlinked; i++) nodes.push(node('u' + i, '혼자 ' + i));
  return { nodes, edges };
}
const boxOf = (layout: MapLayout, keys: readonly string[]) => {
  const points = keys.map((key) => layout.positions.get(key)!);
  return {
    left: Math.min(...points.map((p) => p.x)),
    right: Math.max(...points.map((p) => p.x)),
    top: Math.min(...points.map((p) => p.y)),
    bottom: Math.max(...points.map((p) => p.y)),
  };
};
const apart = (
  a: ReturnType<typeof boxOf>,
  b: ReturnType<typeof boxOf>,
  by = 0,
) =>
  a.right + by <= b.left ||
  b.right + by <= a.left ||
  a.bottom + by <= b.top ||
  b.bottom + by <= a.top;
/** Dot and name boxes of every node, in drawing units. */
const shapesOf = (graph: WikiGraph, layout: MapLayout) =>
  graph.nodes.map((item) => {
    const point = layout.positions.get(item.key)!;
    const shape = layout.shapes.get(item.key)!;
    return {
      key: item.key,
      dot: {
        left: point.x - shape.radius,
        right: point.x + shape.radius,
        top: point.y - shape.radius,
        bottom: point.y + shape.radius,
      },
      // A name sits below its dot, or above where the layout chose that side.
      name: {
        left: point.x - shape.halfWidth,
        right: point.x + shape.halfWidth,
        top: point.y + (layout.above.has(item.key) ? -shape.bottom : shape.top),
        bottom:
          point.y + (layout.above.has(item.key) ? -shape.top : shape.bottom),
      },
    };
  });

describe('the large map is drawn group by group', () => {
  const graph = wiki([40, 12, 5, 3, 2, 2], 9);
  const layout = layoutMap(graph, { aspect: 1.75 });

  it('finds the connected groups, largest first, and the items without links', () => {
    expect(layout.groups.map((group) => group.length)).toEqual([40, 12, 5, 3, 2, 2]);
    expect(layout.unconnected).toHaveLength(9);
    expect(new Set(layout.groups.flat()).size).toBe(64);
  });
  it('keeps every group clear of every other, so no line crosses another group', () => {
    const boxes = layout.groups.map((group) => boxOf(layout, group));
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++)
        expect(apart(boxes[i], boxes[j]), i + ' and ' + j).toBe(true);
  });
  it('sets the items without links apart from all groups, beside or below', () => {
    for (const aspect of [1.75, 0.5]) {
      const drawn = layoutMap(graph, { aspect });
      const connected = boxOf(drawn, drawn.groups.flat());
      const lonely = boxOf(drawn, drawn.unconnected);
      expect(apart(connected, lonely, MAP_UNCONNECTED_GAP - 1)).toBe(true);
    }
    const wide = layoutMap(graph, { aspect: 3 });
    expect(wide.width).toBeGreaterThan(wide.height);
    const tall = layoutMap(graph, { aspect: 0.4 });
    expect(tall.height).toBeGreaterThan(tall.width);
  });
  it('gives every name room: no name touches another name or another dot', () => {
    const shapes = shapesOf(graph, layout);
    for (const a of shapes)
      for (const b of shapes) {
        if (a === b) continue;
        expect(apart(a.name, b.dot), a.key + ' name on ' + b.key).toBe(true);
        if (a.key < b.key)
          expect(apart(a.name, b.name), a.key + ' on ' + b.key).toBe(true);
      }
  });
  it('puts a name on the side of its dot with fewer of its own links', () => {
    // A pair is drawn one above the other: the upper name would lie on the link.
    const pair = layoutMap({ nodes: [node('a', '위'), node('b', '아래')], edges: [edge('a', 'b')] });
    const [upper, lower] = ['doc:a', 'doc:b'].sort(
      (a, b) => pair.positions.get(a)!.y - pair.positions.get(b)!.y,
    );
    expect(pair.above.has(upper)).toBe(true);
    expect(pair.above.has(lower)).toBe(false);
    // Three items hanging from one: its name goes above, clear of all three links.
    const fan: WikiGraph = {
      nodes: [node('top', '꼭대기'), node('l'), node('m'), node('r')],
      edges: [edge('top', 'l'), edge('top', 'm'), edge('top', 'r')],
    };
    const drawn = layoutMap(fan);
    const hub = drawn.positions.get('doc:top')!;
    const shape = drawn.shapes.get('doc:top')!;
    const side = drawn.above.has('doc:top') ? -1 : 1;
    let through = 0;
    for (const key of ['doc:l', 'doc:m', 'doc:r']) {
      const other = drawn.positions.get(key)!;
      const dx = other.x - hub.x;
      const dy = (other.y - hub.y) * side;
      if (dy >= shape.top && (Math.abs(dx) * shape.top) / dy < shape.halfWidth)
        through++;
    }
    expect(through).toBeLessThanOrEqual(1);
  });
  it('is the same every time and stays inside its own bounds', () => {
    expect(layoutMap(graph, { aspect: 1.75 })).toEqual(layout);
    expect(layout.positions.size).toBe(graph.nodes.length);
    for (const point of layout.positions.values()) {
      expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(layout.width);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeLessThanOrEqual(layout.height);
    }
  });
  it('keeps linked items near each other in a large group', () => {
    // The old spiral left links running across the whole drawing.
    const big = wiki([400], 0);
    const drawn = layoutMap(big);
    const lengths = big.edges.map((item) => {
      const a = drawn.positions.get(item.source)!;
      const b = drawn.positions.get(item.target)!;
      return Math.hypot(a.x - b.x, a.y - b.y);
    });
    expect(Math.max(...lengths)).toBeLessThan(Math.max(drawn.width, drawn.height) / 4);
  });
  it('names the most connected items of a large group as landmarks', () => {
    const counts = connectionCounts(graph);
    const most = [...layout.groups[0]].sort(
      (a, b) => counts.get(b)! - counts.get(a)! || (a < b ? -1 : 1),
    );
    expect(layout.landmarks).toEqual(most.slice(0, 2));
  });
  it('lays out thousands of items, in one group or many, with finite results', () => {
    for (const graphOf of [wiki([1500], 0), wiki(Array(600).fill(3), 1200)]) {
      const drawn = layoutMap(graphOf);
      expect(drawn.positions.size).toBe(graphOf.nodes.length);
      expect(Number.isFinite(drawn.width) && Number.isFinite(drawn.height)).toBe(true);
      for (const point of drawn.positions.values())
        expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
    }
  });
  it('handles an empty graph, a single item and items without any link', () => {
    expect(layoutMap({ nodes: [], edges: [] }).positions.size).toBe(0);
    const one = layoutMap({ nodes: [node('a', '하나')], edges: [] });
    expect(one.unconnected).toEqual(['doc:a']);
    expect(one.width).toBeGreaterThan(0);
  });
});

describe('packing groups', () => {
  it('places boxes without overlap, within the width, the gap apart', () => {
    const boxes = [
      { width: 300, height: 200 },
      { width: 100, height: 100 },
      { width: 100, height: 60 },
      { width: 250, height: 40 },
      { width: 80, height: 80 },
    ];
    const packed = packRects(boxes, 450, 20);
    expect(packed.width).toBeLessThanOrEqual(450 + 1e-9);
    packed.places.forEach((a, i) =>
      packed.places.forEach((b, j) => {
        if (i >= j) return;
        expect(
          a.x + boxes[i].width + 20 <= b.x + 1e-9 ||
            b.x + boxes[j].width + 20 <= a.x + 1e-9 ||
            a.y + boxes[i].height + 20 <= b.y + 1e-9 ||
            b.y + boxes[j].height + 20 <= a.y + 1e-9,
        ).toBe(true);
      }),
    );
  });
});

describe('the first view of the large map', () => {
  const frames = {
    desktop: { width: 1096, height: 729, top: 60, bottom: 56, side: 12 },
    phone: { width: 354, height: 735, top: 60, bottom: 56, side: 12 },
  };
  // A term with eight neighbours, each with two more: 25 items two links deep.
  const hub: WikiGraph = { nodes: [node('hub', '드롭다운')], edges: [] };
  for (let i = 0; i < 8; i++) {
    hub.nodes.push(node('n' + i, '컨텍스트 메뉴 ' + i));
    hub.edges.push(edge('hub', 'n' + i));
    for (let j = 0; j < 2; j++) {
      hub.nodes.push(node('n' + i + '-' + j, '스플릿 버튼 ' + i + j));
      hub.edges.push(edge('n' + i, 'n' + i + '-' + j));
    }
  }
  /** Each item's dot and shown name on screen in the first view. */
  const screenBoxes = (plan: ReturnType<typeof planMap>, focus?: string) => {
    const named = mapView(plan.layout.positions, plan, plan.fit, focus).named;
    return mapLabelItems(plan.layout.positions, plan, plan.fit, focus).map((item) => {
      const x = plan.origin.x + item.x * plan.fit;
      const y = plan.origin.y + item.y * plan.fit;
      const place = named.get(item.key);
      const name = place ? mapNameBox(item.shape, place, plan.fit) : undefined;
      const dot = item.shape.radius;
      return {
        key: item.key,
        left: x + Math.min(-dot, name?.left ?? 0) * plan.fit,
        right: x + Math.max(dot, name?.right ?? 0) * plan.fit,
        top: y + Math.min(-dot, name?.top ?? 0) * plan.fit,
        bottom: y + Math.max(dot, name?.bottom ?? 0) * plan.fit,
        font: item.shape.font * plan.fit,
      };
    });
  };

  for (const [name, frame] of Object.entries(frames))
    it('shows every name around a document, inside the ' + name + ' frame and readable', () => {
      const near = selectNeighborhood(hub, 'doc:hub');
      expect(near.nodes).toHaveLength(25);
      const plan = planMap(near, frame, 'doc:hub');
      expect(plan.named).toBe(25);
      for (const box of screenBoxes(plan, 'doc:hub')) {
        expect(box.font).toBeGreaterThanOrEqual(10.99);
        expect(box.left).toBeGreaterThanOrEqual(frame.side - 0.5);
        expect(box.right).toBeLessThanOrEqual(frame.width - frame.side + 0.5);
        expect(box.top).toBeGreaterThanOrEqual(frame.top - 0.5);
        expect(box.bottom).toBeLessThanOrEqual(frame.height - frame.bottom + 0.5);
      }
    });
  it('fits the whole of a large wiki in the frame and names only what has room', () => {
    const graph = wiki([300, 20, 9, 4, 3, 3, 2, 2, 2], 60);
    for (const frame of Object.values(frames)) {
      const plan = planMap(graph, frame);
      expect(plan.named).toBeGreaterThan(0);
      expect(plan.named).toBeLessThan(graph.nodes.length);
      for (const point of plan.layout.positions.values()) {
        const x = plan.origin.x + point.x * plan.fit;
        const y = plan.origin.y + point.y * plan.fit;
        expect(x).toBeGreaterThanOrEqual(frame.side - 0.5);
        expect(x).toBeLessThanOrEqual(frame.width - frame.side + 0.5);
        expect(y).toBeGreaterThanOrEqual(frame.top - 0.5);
        expect(y).toBeLessThanOrEqual(frame.height - frame.bottom + 0.5);
      }
      // Zooming in brings out more names, until every one is shown.
      const count = (scale: number) =>
        visibleMapLabels(
          mapLabelItems(plan.layout.positions, plan, scale),
          scale,
        ).size;
      expect(count(plan.fit * 3)).toBeGreaterThan(plan.named);
      expect(count(0.6)).toBe(graph.nodes.length);
    }
  });
  it('draws a document without links as its own dot, no larger than usual', () => {
    const alone = { nodes: [node('alone', '도메인 등록')], edges: [] };
    const plan = planMap(alone, frames.desktop, 'doc:alone');
    expect(plan.named).toBe(1);
    expect(plan.fit).toBeLessThanOrEqual(1.1);
    const shape = mapNodeShape('도메인 등록', 0, true, plan.fit);
    expect(shape.radius * plan.fit).toBeLessThanOrEqual(16);
  });
});
