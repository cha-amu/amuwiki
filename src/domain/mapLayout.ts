import type { GraphLayout, Position, WikiGraph } from './graph';
import {
  MAP_LABEL_FONT,
  MAP_MIN_LABEL_PX,
  mapDotScale,
  mapNameBox,
  mapNodeRadius,
  mapNodeShape,
  placeMapLabels,
} from './labels';
import type { MapLabelItem, MapNodeShape, NamePlace } from './labels';

// Layout of the large map. Connected items are laid out group by group and the
// groups are set apart, so no line runs from one group across another. Every
// step is a fixed number of passes over arrays in a fixed order: the same graph
// and frame always give the same drawing, and nothing runs once it is drawn.

/** Rest length of a connection, in drawing units. */
const LINK_LENGTH = 120;
/** Clear space kept around a dot and around a name. */
const SHAPE_PADDING = 6;
/** Space between two groups. */
export const GROUP_GAP = 110;
/** Space between the connected groups and the items without any connection. */
export const MAP_UNCONNECTED_GAP = 200;
const MARGIN = 20;
/** Larger groups skip the all-pairs distance step, which grows with the square of the size. */
const STRESS_LIMIT = 1200;
/** Groups this large get landmarks, one for every this many items. */
const LANDMARK_GROUP = 20;


export interface MapLayout extends GraphLayout {
  /** The scale whose name sizes the layout made room for. */
  scale: number;
  /** Connected groups, largest first; each lists its node keys. */
  groups: string[][];
  /** Items without any connection, in drawing order. */
  unconnected: string[];
  /** Dot and name of each node at the scale it was given room for. */
  shapes: Map<string, MapNodeShape>;
  /** The most connected items of each large group: the names a far view shows first. */
  landmarks: string[];
  /** Items whose names were given room above their dots instead of below. */
  above: Set<string>;
}

export type MapLayoutOptions = {
  focus?: string;
  /** Width ÷ height of the frame the drawing should fill. */
  aspect?: number;
  /** The scale the drawing is expected to be shown at; names get room for it. */
  scale?: number;
  /** Connection counts for dot sizes, when the graph is part of a larger one. */
  degrees?: ReadonlyMap<string, number>;
};

type Rect = { x: number; y: number; width: number; height: number };

export function connectionCounts(graph: WikiGraph): Map<string, number> {
  const neighbors = new Map(
    graph.nodes.map((node) => [node.key, new Set<string>()]),
  );
  for (const edge of graph.edges) {
    neighbors.get(edge.source)?.add(edge.target);
    neighbors.get(edge.target)?.add(edge.source);
  }
  return new Map([...neighbors].map(([key, set]) => [key, set.size]));
}

export function layoutMap(
  graph: WikiGraph,
  { focus, aspect = 1.5, scale = 1, degrees }: MapLayoutOptions = {},
): MapLayout {
  const positions = new Map<string, Position>();
  const shapes = new Map<string, MapNodeShape>();
  const empty: MapLayout = {
    positions,
    width: 360,
    height: 260,
    scale,
    groups: [],
    unconnected: [],
    shapes,
    landmarks: [],
    above: new Set(),
  };
  const count = graph.nodes.length;
  if (!count) return empty;

  const index = new Map(graph.nodes.map((node, i) => [node.key, i]));
  const adjacency: number[][] = graph.nodes.map(() => []);
  for (const edge of graph.edges) {
    const a = index.get(edge.source);
    const b = index.get(edge.target);
    if (a === undefined || b === undefined || a === b) continue;
    if (!adjacency[a].includes(b)) {
      adjacency[a].push(b);
      adjacency[b].push(a);
    }
  }
  const counts = degrees ?? connectionCounts(graph);
  const shapeOf: MapNodeShape[] = graph.nodes.map((node) =>
    mapNodeShape(
      node.title,
      counts.get(node.key) ?? adjacency[index.get(node.key)!].length,
      node.key === focus,
      scale,
    ),
  );
  const byKey = (a: number, b: number) =>
    graph.nodes[a].key < graph.nodes[b].key ? -1 : 1;
  for (const list of adjacency) list.sort(byKey);

  // Connected groups, each rooted at the focus or at its most connected node.
  const groupOf = new Int32Array(count).fill(-1);
  const groups: number[][] = [];
  const roots = graph.nodes
    .map((_, i) => i)
    .filter((i) => adjacency[i].length)
    .sort(
      (a, b) =>
        Number(graph.nodes[b].key === focus) -
          Number(graph.nodes[a].key === focus) ||
        adjacency[b].length - adjacency[a].length ||
        byKey(a, b),
    );
  for (const root of roots) {
    if (groupOf[root] >= 0) continue;
    const members = [root];
    groupOf[root] = groups.length;
    for (let cursor = 0; cursor < members.length; cursor++)
      for (const next of adjacency[members[cursor]])
        if (groupOf[next] < 0) {
          groupOf[next] = groups.length;
          members.push(next);
        }
    groups.push(members);
  }
  groups.sort((a, b) => b.length - a.length || byKey(a[0], b[0]));
  const lonely = graph.nodes
    .map((_, i) => i)
    .filter((i) => !adjacency[i].length)
    .sort(
      (a, b) =>
        Number(graph.nodes[b].key === focus) -
          Number(graph.nodes[a].key === focus) || byKey(a, b),
    );

  // Landmarks: in a group of twenty or more, one item in twenty, most connected
  // first. A far view names these before anything else.
  const landmarks: number[] = [];
  for (const members of groups)
    if (members.length >= LANDMARK_GROUP)
      landmarks.push(
        ...[...members]
          .sort(
            (a, b) => adjacency[b].length - adjacency[a].length || byKey(a, b),
          )
          .slice(0, Math.floor(members.length / LANDMARK_GROUP)),
      );
  graph.nodes.forEach((node, i) => shapes.set(node.key, shapeOf[i]));

  // A single group is drawn to the shape of the frame. Several groups keep
  // their own shape, and the packing below fills the frame instead.
  const stretch =
    groups.length === 1 && !lonely.length
      ? Math.max(0.6, Math.min(1.7, Math.sqrt(aspect / 1.15)))
      : 1;
  // Names are kept this far apart on screen, whatever the scale.
  const padding = Math.max(SHAPE_PADDING, 5 / scale);
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  const above = new Uint8Array(count);
  const boxes: Rect[] = groups.map((members) =>
    layoutGroup(members, adjacency, shapeOf, xs, ys, above, stretch, padding),
  );

  // Pack the groups, then add the unconnected items beside or below them,
  // choosing the arrangement that is drawn largest in the frame.
  const gap = GROUP_GAP;
  const cell = lonely.length
    ? {
        width:
          2 *
            Math.max(
              ...lonely.map((i) =>
                Math.max(shapeOf[i].halfWidth, shapeOf[i].radius),
              ),
            ) +
          4 * padding,
        height:
          Math.max(...lonely.map((i) => shapeOf[i].radius + shapeOf[i].bottom)) +
          4 * padding,
      }
    : { width: 0, height: 0 };
  const lonelyTop = lonely.length
    ? Math.max(...lonely.map((i) => shapeOf[i].radius)) + padding
    : 0;
  const grid = (columns: number) => ({
    width: columns * cell.width,
    height: Math.ceil(lonely.length / columns) * cell.height,
  });
  type Plan = {
    places: Position[];
    width: number;
    height: number;
    below: boolean;
    columns: number;
    fit: number;
    spread: number;
  };
  const plans: Plan[] = [];
  const consider = (places: Position[], width: number, height: number) => {
    const sides = !lonely.length ? [null] : groups.length ? [false, true] : [false];
    for (const below of sides) {
      for (
        let columns = 1;
        columns <= Math.max(1, lonely.length);
        columns++
      ) {
        const block = lonely.length ? grid(columns) : { width: 0, height: 0 };
        const between = groups.length && lonely.length ? MAP_UNCONNECTED_GAP : 0;
        const totalWidth = below
          ? Math.max(width, block.width)
          : width + between + block.width;
        const totalHeight = below
          ? height + between + block.height
          : Math.max(height, block.height);
        const fit = Math.min(
          aspect / (totalWidth + 2 * MARGIN),
          1 / (totalHeight + 2 * MARGIN),
        );
        plans.push({
          places,
          width,
          height,
          below: !!below,
          columns,
          fit,
          spread: block.width + block.height,
        });
      }
    }
  };
  if (groups.length) {
    const widest = Math.max(...boxes.map((box) => box.width));
    const total = boxes.reduce((sum, box) => sum + box.width + gap, 0);
    const steps = groups.length === 1 ? 1 : 28;
    for (let step = 0; step < steps; step++) {
      const limit =
        widest * Math.pow(Math.max(1, total / widest), step / (steps - 1 || 1));
      const packed = packRects(boxes, limit + gap, gap);
      consider(packed.places, packed.width - gap, packed.height - gap);
    }
  } else consider([], 0, 0);
  // Among arrangements drawn about as large as the largest, the unconnected
  // items take the most compact block: a block reads as a group, a long strip
  // of dots does not.
  const largest = Math.max(...plans.map((plan) => plan.fit));
  let plan = plans[0];
  for (const candidate of plans)
    if (
      candidate.fit >= largest * 0.96 &&
      (plan.fit < largest * 0.96 ||
        candidate.spread < plan.spread - 1e-9 ||
        (Math.abs(candidate.spread - plan.spread) <= 1e-9 &&
          candidate.fit > plan.fit))
    )
      plan = candidate;

  groups.forEach((members, g) => {
    const dx = plan.places[g].x - boxes[g].x;
    const dy = plan.places[g].y - boxes[g].y;
    for (const i of members) {
      xs[i] += dx;
      ys[i] += dy;
    }
  });
  if (lonely.length) {
    const block = grid(plan.columns);
    const left = !groups.length
      ? 0
      : plan.below
        ? (plan.width - block.width) / 2
        : plan.width + MAP_UNCONNECTED_GAP;
    const top = !groups.length
      ? 0
      : plan.below
        ? plan.height + MAP_UNCONNECTED_GAP
        : (plan.height - block.height) / 2;
    lonely.forEach((i, order) => {
      xs[i] = left + ((order % plan.columns) + 0.5) * cell.width;
      ys[i] =
        top + Math.floor(order / plan.columns) * cell.height + lonelyTop +
        SHAPE_PADDING;
    });
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < count; i++) {
    const shape = shapeOf[i];
    const half = Math.max(shape.halfWidth, shape.radius);
    minX = Math.min(minX, xs[i] - half);
    maxX = Math.max(maxX, xs[i] + half);
    minY = Math.min(minY, ys[i] - (above[i] ? shape.bottom : shape.radius));
    maxY = Math.max(maxY, ys[i] + (above[i] ? shape.radius : shape.bottom));
  }
  for (let i = 0; i < count; i++)
    positions.set(graph.nodes[i].key, {
      x: xs[i] - minX + MARGIN,
      y: ys[i] - minY + MARGIN,
    });
  return {
    positions,
    width: maxX - minX + 2 * MARGIN,
    height: maxY - minY + 2 * MARGIN,
    scale,
    groups: groups.map((members) => members.map((i) => graph.nodes[i].key)),
    unconnected: lonely.map((i) => graph.nodes[i].key),
    shapes,
    landmarks: landmarks.map((i) => graph.nodes[i].key),
    above: new Set(
      graph.nodes.filter((_, i) => above[i]).map((node) => node.key),
    ),
  };
}

/**
 * Lays out one connected group around its first member and returns the box of
 * its dots and names. A tree drawn outward from the root starts the group free
 * of crossings; distances along the links untangle it; springs and repulsion
 * settle it, and box collisions give every name its room.
 */
function layoutGroup(
  members: readonly number[],
  adjacency: readonly number[][],
  shapeOf: readonly MapNodeShape[],
  xs: Float64Array,
  ys: Float64Array,
  above: Uint8Array,
  stretch: number,
  padding: number,
): Rect {
  const n = members.length;
  const local = new Map(members.map((id, i) => [id, i]));
  const px = new Float64Array(n);
  const py = new Float64Array(n);
  // Shapes in the working space: a stretched drawing is worked out unstretched,
  // with every box squeezed the other way.
  const ax = stretch;
  const ay = 1 / stretch;
  const dotX = new Float64Array(n);
  const dotY = new Float64Array(n);
  const half = new Float64Array(n);
  const top = new Float64Array(n);
  const bottom = new Float64Array(n);
  let reach = 0;
  members.forEach((id, i) => {
    const shape = shapeOf[id];
    dotX[i] = (shape.radius + padding / 2) / ax;
    dotY[i] = (shape.radius + padding / 2) / ay;
    half[i] = (shape.halfWidth + padding / 2) / ax;
    top[i] = (shape.top - padding / 2) / ay;
    bottom[i] = (shape.bottom + padding / 2) / ay;
    reach = Math.max(reach, half[i], bottom[i], dotX[i], dotY[i]);
  });

  // Breadth-first tree from the root; each child takes a share of its parent's
  // angle in proportion to the leaves below it.
  const parent = new Int32Array(n).fill(-1);
  const depth = new Int32Array(n);
  const order = [0];
  const children: number[][] = members.map(() => []);
  const seen = new Uint8Array(n);
  seen[0] = 1;
  for (let cursor = 0; cursor < order.length; cursor++) {
    const i = order[cursor];
    for (const id of adjacency[members[i]]) {
      const j = local.get(id)!;
      if (seen[j]) continue;
      seen[j] = 1;
      parent[j] = i;
      depth[j] = depth[i] + 1;
      children[i].push(j);
      order.push(j);
    }
  }
  const leaves = new Float64Array(n);
  for (let k = n - 1; k >= 0; k--) {
    const i = order[k];
    if (!children[i].length) leaves[i] = 1;
    if (parent[i] >= 0) leaves[parent[i]] += leaves[i];
  }
  const from = new Float64Array(n);
  const to = new Float64Array(n);
  to[0] = Math.PI * 2;
  for (const i of order) {
    let angle = from[i];
    for (const j of children[i]) {
      from[j] = angle;
      angle += ((to[i] - from[i]) * leaves[j]) / leaves[i];
      to[j] = angle;
    }
    if (i) {
      // Start at the top so that a pair or a short chain reads downward.
      const middle = (from[i] + to[i]) / 2 - Math.PI / 2;
      px[i] = Math.cos(middle) * depth[i] * LINK_LENGTH;
      py[i] = Math.sin(middle) * depth[i] * LINK_LENGTH;
    }
  }

  const links: number[] = [];
  members.forEach((id, i) => {
    for (const other of adjacency[id]) {
      const j = local.get(other)!;
      if (i < j) links.push(i, j);
    }
  });
  const moveX = new Float64Array(n);
  const moveY = new Float64Array(n);
  const grid = new PairGrid(n);
  const passes = n < 3 ? 0 : Math.round(Math.min(320, 120 + n / 4));
  const cutoff = LINK_LENGTH * 4;
  const repel = 0.12 * LINK_LENGTH * LINK_LENGTH;
  const spring = 0.22;
  const gravity = 0.004;
  const floor = repel / (cutoff * cutoff);

  // Name against name, name against dot (both ways), dot against dot: the
  // deepest overlap of a pair is undone along its shallower axis.
  let pushX = 0;
  let pushY = 0;
  const test = (
    dx: number,
    dy: number,
    widthI: number,
    topI: number,
    bottomI: number,
    widthJ: number,
    topJ: number,
    bottomJ: number,
  ) => {
    const overlapX = widthI + widthJ - Math.abs(dx);
    if (overlapX <= 0) return;
    const overlapDown = bottomI - topJ - dy;
    const overlapUp = dy + bottomJ - topI;
    if (overlapDown <= 0 || overlapUp <= 0) return;
    const overlapY = Math.min(overlapDown, overlapUp);
    const depthNow = Math.max(Math.abs(pushX), Math.abs(pushY));
    if (overlapX < overlapY) {
      if (overlapX > depthNow) {
        pushX = dx >= 0 ? overlapX : -overlapX;
        pushY = 0;
      }
    } else if (overlapY > depthNow) {
      pushY = overlapDown < overlapUp ? overlapY : -overlapY;
      pushX = 0;
    }
  };
  // A name sits below its dot, unless more of the item's own links would run
  // through it there than above. A link runs through a name when it leaves
  // the dot within the angle the name's near edge spans.
  const linksBelow = new Int32Array(n);
  const linksAbove = new Int32Array(n);
  const through = (i: number, dx: number, dy: number) => {
    const shape = shapeOf[members[i]];
    const rise = Math.abs(dy);
    if (rise < shape.top || (Math.abs(dx) * shape.top) / rise >= shape.halfWidth)
      return;
    if (dy > 0) linksBelow[i]++;
    else linksAbove[i]++;
  };
  const chooseSides = () => {
    linksBelow.fill(0);
    linksAbove.fill(0);
    for (let k = 0; k < links.length; k += 2) {
      const i = links[k];
      const j = links[k + 1];
      const dx = (px[j] - px[i]) * ax;
      const dy = (py[j] - py[i]) * ay;
      through(i, dx, dy);
      through(j, -dx, -dy);
    }
    members.forEach((id, i) => {
      const shape = shapeOf[id];
      const up = linksAbove[i] < linksBelow[i];
      above[id] = up ? 1 : 0;
      top[i] = ((up ? -shape.bottom : shape.top) - padding / 2) / ay;
      bottom[i] = ((up ? -shape.top : shape.bottom) + padding / 2) / ay;
    });
  };
  const collide = () => {
    let moved = false;
    const count = grid.collect(px, py, reach * 2 + 1);
    const near = grid.pairs;
    for (let k = 0; k < count; k += 2) {
      const i = near[k];
      const j = near[k + 1];
      const dx = px[j] - px[i];
      const dy = py[j] - py[i];
      pushX = 0;
      pushY = 0;
      test(dx, dy, half[i], top[i], bottom[i], half[j], top[j], bottom[j]);
      test(dx, dy, half[i], top[i], bottom[i], dotX[j], -dotY[j], dotY[j]);
      test(dx, dy, dotX[i], -dotY[i], dotY[i], half[j], top[j], bottom[j]);
      test(dx, dy, dotX[i], -dotY[i], dotY[i], dotX[j], -dotY[j], dotY[j]);
      if (pushX) {
        const shift = pushX / 2 + (pushX > 0 ? 0.01 : -0.01);
        px[i] -= shift;
        px[j] += shift;
        moved = true;
      } else if (pushY) {
        const shift = pushY / 2 + (pushY > 0 ? 0.01 : -0.01);
        py[i] -= shift;
        py[j] += shift;
        moved = true;
      }
    }
    return moved;
  };

  // Distances first: they untangle the group as a whole. The force passes
  // then only have their cooler last third left to do, settling the details.
  const byDistance = n > 2 && n <= STRESS_LIMIT;
  if (byDistance)
    relaxByDistance(
      n,
      members.map((id) => adjacency[id].map((other) => local.get(other)!)),
      px,
      py,
    );
  let pairCount = 0;
  let refreshed = -4;
  let sided = false;
  for (
    let pass = byDistance ? Math.round(passes * 0.7) : 0;
    pass < passes;
    pass++
  ) {
    const cooling = 1 - pass / passes;
    moveX.fill(0);
    moveY.fill(0);
    if (pass - refreshed >= 4) {
      pairCount = grid.collect(px, py, cutoff);
      refreshed = pass;
    }
    const pairs = grid.pairs;
    for (let k = 0; k < pairCount; k += 2) {
      const i = pairs[k];
      const j = pairs[k + 1];
      let dx = px[j] - px[i];
      let dy = py[j] - py[i];
      let squared = dx * dx + dy * dy;
      if (squared < 1) {
        // Coincident points part along a fixed diagonal, never at random.
        dx = 1;
        dy = (i + j) % 2 ? 1 : -1;
        squared = 2;
      }
      const force = repel / squared - floor;
      if (force <= 0) continue;
      moveX[i] -= dx * force;
      moveY[i] -= dy * force;
      moveX[j] += dx * force;
      moveY[j] += dy * force;
    }
    for (let k = 0; k < links.length; k += 2) {
      const i = links[k];
      const j = links[k + 1];
      const dx = px[j] - px[i];
      const dy = py[j] - py[i];
      const distance = Math.sqrt(dx * dx + dy * dy) || 1;
      const force = (spring * (distance - LINK_LENGTH)) / distance;
      moveX[i] += dx * force;
      moveY[i] += dy * force;
      moveX[j] -= dx * force;
      moveY[j] -= dy * force;
    }
    const limit = LINK_LENGTH * 0.6 * cooling + 2;
    for (let i = 0; i < n; i++) {
      // A gentle pull to the root keeps long branches from drifting apart.
      const mx = moveX[i] - px[i] * gravity;
      const my = moveY[i] - py[i] * gravity;
      const length = Math.sqrt(mx * mx + my * my);
      const capped = length > limit ? limit / length : 1;
      px[i] += mx * capped;
      py[i] += my * capped;
    }
    if (pass * 3 > passes * 2) {
      if (!sided) chooseSides();
      sided = true;
      collide();
    }
  }
  // Once more where the items have settled; the names then keep their sides.
  chooseSides();
  for (let pass = 0; pass < 300 && collide(); pass++);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  members.forEach((id, i) => {
    const shape = shapeOf[id];
    const x = px[i] * ax;
    const y = py[i] * ay;
    xs[id] = x;
    ys[id] = y;
    const extent = Math.max(shape.halfWidth, shape.radius);
    minX = Math.min(minX, x - extent);
    maxX = Math.max(maxX, x + extent);
    minY = Math.min(minY, y - (above[id] ? shape.bottom : shape.radius));
    maxY = Math.max(maxY, y + (above[id] ? shape.radius : shape.bottom));
  });
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * Moves the points so that the distance between any two approaches the number
 * of links between them (stress minimisation by gradient steps, after Zheng,
 * Pawar and Goodman, 2018). Pairs are visited in an order shuffled by a fixed
 * generator, so the result never varies.
 */
function relaxByDistance(
  n: number,
  neighbors: readonly number[][],
  px: Float64Array,
  py: Float64Array,
) {
  const hops = new Uint16Array(n * n);
  const queue = new Int32Array(n);
  let farthest = 1;
  for (let source = 0; source < n; source++) {
    const row = source * n;
    queue[0] = source;
    let length = 1;
    for (let cursor = 0; cursor < length; cursor++) {
      const i = queue[cursor];
      for (const j of neighbors[i]) {
        if (j === source || hops[row + j]) continue;
        hops[row + j] = hops[row + i] + 1;
        queue[length++] = j;
      }
    }
    farthest = Math.max(farthest, hops[row + queue[length - 1]]);
  }
  const total = (n * (n - 1)) / 2;
  const first = new Int32Array(total);
  const second = new Int32Array(total);
  let filled = 0;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      first[filled] = i;
      second[filled++] = j;
    }
  let seed = 12345;
  for (let k = total - 1; k > 0; k--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const swap = seed % (k + 1);
    const a = first[k];
    first[k] = first[swap];
    first[swap] = a;
    const b = second[k];
    second[k] = second[swap];
    second[swap] = b;
  }
  const ideal = new Float32Array(total);
  for (let k = 0; k < total; k++)
    ideal[k] = hops[first[k] * n + second[k]] * LINK_LENGTH;
  const epochs = 30;
  const largest = farthest * farthest * LINK_LENGTH * LINK_LENGTH;
  const smallest = 0.1 * LINK_LENGTH * LINK_LENGTH;
  const decay = Math.log(largest / smallest) / (epochs - 1);
  for (let epoch = 0; epoch < epochs; epoch++) {
    const rate = largest * Math.exp(-decay * epoch);
    // Alternate the direction so that no pair is always corrected last.
    const forward = epoch % 2 === 0;
    for (let step = 0; step < total; step++) {
      const k = forward ? step : total - 1 - step;
      const i = first[k];
      const j = second[k];
      const length = ideal[k];
      const weight = Math.min(1, rate / (length * length));
      let dx = px[i] - px[j];
      let dy = py[i] - py[j];
      let distance = Math.sqrt(dx * dx + dy * dy);
      if (distance < 1e-6) {
        dx = 1;
        dy = (i + j) % 2 ? 1 : -1;
        distance = Math.SQRT2;
      }
      const shift = ((distance - length) / 2) * (weight / distance);
      px[i] -= dx * shift;
      py[i] -= dy * shift;
      px[j] += dx * shift;
      py[j] += dy * shift;
    }
  }
}

/** Finds index pairs (i < j) of points within a reach on both axes, with a grid. */
class PairGrid {
  pairs: number[] = [];
  private n: number;
  private next: Int32Array;
  private head: Int32Array = new Int32Array(0);
  private cellOf: Int32Array;
  constructor(n: number) {
    this.n = n;
    this.next = new Int32Array(n);
    this.cellOf = new Int32Array(n);
  }
  /** Fills pairs and returns how many numbers it holds (two per pair). */
  collect(px: Float64Array, py: Float64Array, reach: number): number {
    const { n, pairs, next, cellOf } = this;
    let count = 0;
    if (n <= 40) {
      for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++)
          if (Math.abs(px[j] - px[i]) < reach && Math.abs(py[j] - py[i]) < reach) {
            pairs[count++] = i;
            pairs[count++] = j;
          }
      return count;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      if (px[i] < minX) minX = px[i];
      if (px[i] > maxX) maxX = px[i];
      if (py[i] < minY) minY = py[i];
      if (py[i] > maxY) maxY = py[i];
    }
    // Never more cells than a few per point, however far one point strays.
    let size = reach;
    while (((maxX - minX) / size + 1) * ((maxY - minY) / size + 1) > 4 * n + 16)
      size *= 2;
    const columns = Math.floor((maxX - minX) / size) + 1;
    const rows = Math.floor((maxY - minY) / size) + 1;
    if (this.head.length < columns * rows)
      this.head = new Int32Array(columns * rows);
    const head = this.head;
    head.fill(-1, 0, columns * rows);
    // Linked lists per cell; inserting from the last point keeps each list ascending.
    for (let i = n - 1; i >= 0; i--) {
      const cell =
        Math.floor((px[i] - minX) / size) +
        Math.floor((py[i] - minY) / size) * columns;
      cellOf[i] = cell;
      next[i] = head[cell];
      head[cell] = i;
    }
    for (let i = 0; i < n; i++) {
      const column = cellOf[i] % columns;
      const row = (cellOf[i] - column) / columns;
      for (let dy = -1; dy <= 1; dy++) {
        if (row + dy < 0 || row + dy >= rows) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (column + dx < 0 || column + dx >= columns) continue;
          for (let j = head[cellOf[i] + dx + dy * columns]; j >= 0; j = next[j])
            if (
              j > i &&
              Math.abs(px[j] - px[i]) < reach &&
              Math.abs(py[j] - py[i]) < reach
            ) {
              pairs[count++] = i;
              pairs[count++] = j;
            }
        }
      }
    }
    return count;
  }
}

/**
 * Bottom-left skyline packing: each box, in the given order, takes the lowest
 * place it fits, leftmost on a tie. Boxes are spaced `gap` apart.
 */
export function packRects(
  boxes: readonly { width: number; height: number }[],
  limit: number,
  gap: number,
): { places: Position[]; width: number; height: number } {
  type Segment = { x: number; y: number; width: number };
  let skyline: Segment[] = [{ x: 0, y: 0, width: Infinity }];
  const places: Position[] = [];
  let width = 0;
  let height = 0;
  for (const box of boxes) {
    const w = box.width + gap;
    const h = box.height + gap;
    let bestX = 0;
    let bestY = Infinity;
    for (let s = 0; s < skyline.length; s++) {
      const x = skyline[s].x;
      if (x > 0 && x + w > limit) break;
      let y = 0;
      for (let t = s; t < skyline.length && skyline[t].x < x + w; t++)
        y = Math.max(y, skyline[t].y);
      if (y < bestY - 1e-9) {
        bestY = y;
        bestX = x;
      }
    }
    places.push({ x: bestX, y: bestY });
    width = Math.max(width, bestX + w);
    height = Math.max(height, bestY + h);
    const next: Segment[] = [];
    for (const segment of skyline) {
      const end = segment.x + segment.width;
      if (end <= bestX || segment.x >= bestX + w) {
        next.push(segment);
        continue;
      }
      if (segment.x < bestX)
        next.push({ x: segment.x, y: segment.y, width: bestX - segment.x });
      if (end > bestX + w)
        next.push({ x: bestX + w, y: segment.y, width: end - bestX - w });
    }
    next.push({ x: bestX, y: bestY + h, width: w });
    next.sort((a, b) => a.x - b.x);
    skyline = next;
  }
  return { places, width, height };
}

// ---------------------------------------------------------------------------
// Fitting a layout to a frame.

/** The frame the map is shown in, with the room its controls take. */
export type MapFrame = {
  width: number;
  height: number;
  top: number;
  bottom: number;
  side: number;
};

export interface MapPlan {
  layout: MapLayout;
  /** Drawing-to-screen scale of the first view. */
  fit: number;
  /** Where the drawing's origin sits on screen in the first view. */
  origin: Position;
  /** How many names the first view shows. */
  named: number;
  /** Node keys, most important first: the order names are given room in. */
  order: string[];
  degrees: ReadonlyMap<string, number>;
  /** Each item's title, and the items it links to. */
  titles: ReadonlyMap<string, string>;
  neighbors: ReadonlyMap<string, readonly string[]>;
}
type Labelling = Pick<
  MapPlan,
  'order' | 'degrees' | 'layout' | 'titles' | 'neighbors'
>;

/** The first view is never drawn larger than this, however few the items. */
export const MAP_MAX_FIT = 1.1;
/** Scales tried, largest first, at which every name could be shown at once. */
const NAME_SCALES = [0.5, 0.42, 0.35, 0.3, 0.25, 0.2];
/** Above this many items, showing every name at once is not attempted. */
const NAME_ALL_LIMIT = 300;

/** Importance order: the current item, landmarks, its neighbours, then by connections. */
export function mapLabelOrder(
  graph: WikiGraph,
  layout: MapLayout,
  degrees: ReadonlyMap<string, number>,
  focus?: string,
): string[] {
  const landmark = new Set(layout.landmarks);
  const beside = new Set<string>();
  if (focus)
    for (const edge of graph.edges) {
      if (edge.source === focus) beside.add(edge.target);
      if (edge.target === focus) beside.add(edge.source);
    }
  return graph.nodes
    .map((node) => node.key)
    .sort(
      (a, b) =>
        Number(b === focus) - Number(a === focus) ||
        Number(landmark.has(b)) - Number(landmark.has(a)) ||
        Number(beside.has(b)) - Number(beside.has(a)) ||
        (degrees.get(b) ?? 0) - (degrees.get(a) ?? 0) ||
        (a < b ? -1 : a > b ? 1 : 0),
    );
}

/** The names to weigh at a scale, in importance order. */
export function mapLabelItems(
  positions: ReadonlyMap<string, Position>,
  plan: Labelling,
  scale: number,
  focus?: string,
  forced?: ReadonlySet<string>,
): MapLabelItem[] {
  return plan.order.map((key) => {
    const point = positions.get(key)!;
    const isForced = key === focus || !!forced?.has(key);
    return {
      key,
      x: point.x,
      y: point.y,
      shape: mapNodeShape(
        plan.titles.get(key)!,
        plan.degrees.get(key) ?? 0,
        key === focus,
        scale,
      ),
      forced: isForced,
      above: plan.layout.above.has(key),
      links: isForced ? plan.neighbors.get(key) : undefined,
    };
  });
}

/**
 * Whether the view is too far to draw every dot: a link then shows less line
 * between its two dots than the dots are wide together, and dots and lines
 * would run into one blot.
 */
export function mapIsCrowded(scale: number): boolean {
  const dot = 2 * mapNodeRadius(2) * mapDotScale(scale) * scale;
  return LINK_LENGTH * scale - dot < 2 * dot;
}

export interface MapView {
  /** The items whose names are shown, and where each name sits beside its dot. */
  named: Map<string, NamePlace>;
  /** The items drawn at all, when the view is too far to draw every one. */
  drawn: ReadonlyMap<string, unknown> | null;
  /** Forced names drawn on a plate, having found no clear place (see placeMapLabels). */
  plated: ReadonlyMap<string, number>;
  /** Dots under those names, drawn receding behind them. */
  under: ReadonlySet<string>;
  /** Dots of linked items beside those names, drawn above their plates. */
  over: ReadonlySet<string>;
}

const linesOf = new WeakMap<ReadonlyMap<string, Position>, Float64Array>();
/** Every link as a line between its dots, four coordinates a line. */
function mapLines(
  positions: ReadonlyMap<string, Position>,
  plan: Pick<MapPlan, 'neighbors'>,
): Float64Array {
  let lines = linesOf.get(positions);
  if (lines) return lines;
  const values: number[] = [];
  for (const [key, list] of plan.neighbors) {
    const a = positions.get(key);
    if (!a) continue;
    for (const other of list) {
      const b = other > key ? positions.get(other) : undefined;
      if (b) values.push(a.x, a.y, b.x, b.y);
    }
  }
  lines = Float64Array.from(values);
  linesOf.set(positions, lines);
  return lines;
}

/** The links of the given items, as mapLines draws them. */
function linesFrom(
  positions: ReadonlyMap<string, Position>,
  plan: Pick<MapPlan, 'neighbors'>,
  keys: Iterable<string>,
): Float64Array {
  const values: number[] = [];
  for (const key of keys) {
    const a = positions.get(key);
    if (!a) continue;
    for (const other of plan.neighbors.get(key) ?? []) {
      const b = positions.get(other);
      if (b) values.push(a.x, a.y, b.x, b.y);
    }
  }
  return Float64Array.from(values);
}

/**
 * What a view at one scale shows. Names go to the most important items first,
 * as far as they fit. While dots keep apart, every item is drawn; in a view
 * too far for that only the named items are, like a map that shows the large
 * cities until the reader zooms in.
 */
export function mapView(
  positions: ReadonlyMap<string, Position>,
  plan: Labelling,
  scale: number,
  focus?: string,
  forced?: ReadonlySet<string>,
  first?: ReadonlySet<string>,
): MapView {
  const items = mapLabelItems(positions, plan, scale, focus, forced);
  // Names beside the item being pointed at come before the rest.
  if (first)
    items.sort((a, b) => Number(first.has(b.key)) - Number(first.has(a.key)));
  const crowded = mapIsCrowded(scale);
  // Names keep off the lines drawn: all of them, or in a far view only those
  // of the item lit, the one pointed at or else the current one.
  const lit = forced?.size ? forced : focus ? [focus] : [];
  const lines = crowded
    ? linesFrom(positions, plan, lit)
    : mapLines(positions, plan);
  const { names, plated, under, over } = placeMapLabels(
    items,
    scale,
    crowded,
    lines,
  );
  return { named: names, drawn: crowded ? names : null, plated, under, over };
}

/**
 * Lays the graph out for a frame and finds the first view: the largest scale
 * at which every dot and every shown name is inside the frame, clear of the
 * controls. Names all get room when the frame can hold them; otherwise only
 * landmarks do, and the rest appear as the reader zooms in.
 */
export function planMap(
  graph: WikiGraph,
  frame: MapFrame,
  focus?: string,
  degrees: ReadonlyMap<string, number> = connectionCounts(graph),
): MapPlan {
  const usable = {
    width: Math.max(40, frame.width - 2 * frame.side),
    height: Math.max(40, frame.height - frame.top - frame.bottom),
  };
  // An eighth step keeps a small resize from rearranging the map.
  const aspect = Math.max(0.25, Math.round((usable.width / usable.height) * 8) / 8);
  const titles = new Map(graph.nodes.map((node) => [node.key, node.title]));
  const neighbors = new Map<string, string[]>();
  const link = (from: string, to: string) => {
    const list = neighbors.get(from);
    if (!list) neighbors.set(from, [to]);
    else if (!list.includes(to)) list.push(to);
  };
  for (const edge of graph.edges) {
    if (!titles.has(edge.source) || !titles.has(edge.target)) continue;
    link(edge.source, edge.target);
    link(edge.target, edge.source);
  }
  const view = (layout: MapLayout) => {
    const labelling = {
      layout,
      order: mapLabelOrder(graph, layout, degrees, focus),
      degrees,
      titles,
      neighbors,
    };
    return { ...labelling, ...fitToFrame(labelling, frame, usable, focus) };
  };
  const plain = view(layoutMap(graph, { focus, aspect, degrees }));
  if (
    plain.fit * MAP_LABEL_FONT >= MAP_MIN_LABEL_PX ||
    !graph.nodes.length ||
    graph.nodes.length > NAME_ALL_LIMIT
  )
    return plain;
  // Names would be drawn at their smallest size. Give them room for a smaller
  // scale; if no scale holds them all, keep the one that shows the most.
  let best = plain;
  for (const scale of NAME_SCALES) {
    const roomy = view(layoutMap(graph, { focus, aspect, degrees, scale }));
    if (roomy.fit >= scale) return roomy;
    if (roomy.named > best.named) best = roomy;
  }
  return best;
}

function fitToFrame(
  plan: Labelling,
  frame: MapFrame,
  usable: { width: number; height: number },
  focus?: string,
): { fit: number; origin: Position; named: number } {
  const { layout } = plan;
  if (!plan.order.length) return { fit: 1, origin: { x: 0, y: 0 }, named: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of layout.positions.values()) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  let fit = Math.min(
    usable.width / layout.width,
    usable.height / layout.height,
    MAP_MAX_FIT,
  );
  let box = { left: 0, right: 0, top: 0, bottom: 0 };
  let named = 0;
  // Names keep their size on screen, so each round measures what dots and
  // shown names overhang the outermost centres by, and refits around that.
  for (let round = 0; round < 6; round++) {
    const items = mapLabelItems(layout.positions, plan, fit, focus);
    const visible = mapView(layout.positions, plan, fit, focus).named;
    named = visible.size;
    box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
    for (const item of items) {
      const x = item.x * fit;
      const y = item.y * fit;
      const place = visible.get(item.key);
      const name = place ? mapNameBox(item.shape, place, fit) : null;
      const dot = item.shape.radius;
      box.left = Math.min(box.left, x + Math.min(-dot, name?.left ?? 0) * fit);
      box.right = Math.max(box.right, x + Math.max(dot, name?.right ?? 0) * fit);
      box.top = Math.min(box.top, y + Math.min(-dot, name?.top ?? 0) * fit);
      box.bottom = Math.max(
        box.bottom,
        y + Math.max(dot, name?.bottom ?? 0) * fit,
      );
    }
    if (
      box.right - box.left <= usable.width + 0.5 &&
      box.bottom - box.top <= usable.height + 0.5
    )
      break;
    const overhangX = box.right - box.left - (maxX - minX) * fit;
    const overhangY = box.bottom - box.top - (maxY - minY) * fit;
    fit = Math.min(
      fit,
      maxX > minX ? (usable.width - overhangX) / (maxX - minX) : fit,
      maxY > minY ? (usable.height - overhangY) / (maxY - minY) : fit,
    );
    fit = Math.max(fit, 0.01);
  }
  return {
    fit,
    named,
    origin: {
      x: frame.side + (usable.width - (box.right - box.left)) / 2 - box.left,
      y: frame.top + (usable.height - (box.bottom - box.top)) / 2 - box.top,
    },
  };
}
