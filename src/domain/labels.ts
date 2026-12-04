import type { GraphLayout, GraphNode } from './graph';

// Compact labels: about 10px glyphs on a 1.25em line pitch, kept 8px apart.
export const LABEL_CHARACTER_WIDTH = 11;
export const LABEL_LINE_HEIGHT = 13;
const LABEL_GAP = 8;
// The largest compact scale. A map of one or two items would otherwise be drawn
// up to twice as large as a typical map, with its names left far below the dots.
export const COMPACT_MAX_FIT = 0.6;

export type CompactLabel = {
  lines: string[];
  /** Horizontal shift of the label centre from its node, in screen pixels. */
  shift: number;
};

export type CompactLabelPlan = {
  /** Drawing-to-screen scale of the compact map under the initial camera. */
  fit: number;
  labels: Map<string, CompactLabel>;
  /** A name could break onto a second line if the drawing left room below it. */
  needsRoomBelow: boolean;
};

/**
 * Breaks a name at the space that best balances two lines, if both fit. On a tie
 * the later space wins, keeping a leading phrase such as "채아무 블로그" together.
 */
export function splitTitle(
  title: string,
  maxCharacters: number,
): [string, string] | null {
  const characters = Array.from(title);
  let best: [string, string] | null = null;
  let bestLength = Number.POSITIVE_INFINITY;
  for (let index = 1; index < characters.length - 1; index++) {
    if (characters[index] !== ' ') continue;
    const first = characters.slice(0, index).join('').trim();
    const second = characters.slice(index + 1).join('').trim();
    const longest = Math.max(
      Array.from(first).length,
      Array.from(second).length,
    );
    if (first && second && longest <= maxCharacters && longest <= bestLength) {
      best = [first, second];
      bestLength = longest;
    }
  }
  return best;
}

/** The compact drawing scale; each extra label line reserves room below the lowest node. */
export function compactFit(
  layout: GraphLayout,
  width: number,
  drawingHeight: number,
  extraLines = 0,
): number {
  const nodeSpanHeight = Math.max(80, layout.height - 160);
  return Math.max(
    0.02,
    Math.min(
      Math.max(20, width - 72) / Math.max(100, layout.width - 220),
      // Below ~0.5x the label offset stops shrinking at 18px; the lowest
      // label then needs 18px + 4px descent + 4px clearance (and any second
      // line) under the lowest node, in each centred margin.
      Math.max(20, drawingHeight - 52 - 2 * LABEL_LINE_HEIGHT * extraLines) /
        nodeSpanHeight,
      // Above ~0.5x a label sits 35 drawing units below its node, so its
      // offset grows with the scale. Each centred margin must hold that
      // offset plus ~8px of text descent and halo (and any second line),
      // keeping the lowest label above the controls.
      Math.max(20, drawingHeight - 16 - 2 * LABEL_LINE_HEIGHT * extraLines) /
        (nodeSpanHeight + 70),
      COMPACT_MAX_FIT,
    ),
  );
}

/**
 * Places compact map labels in screen pixels under the initial camera, so names
 * do not change while panning. A name that does not fit moves inward from the
 * frame edge, then breaks at a space onto a second line, and only then is
 * shortened (tight spots keep 8 characters). Labels sharing a band split the
 * space between their nodes, and no label covers another node.
 */
export function placeCompactLabels(
  nodes: readonly GraphNode[],
  layout: GraphLayout,
  width: number,
  drawingHeight: number,
  fit: number,
): CompactLabelPlan {
  const originX = (width - layout.width * fit) / 2;
  const originY = (drawingHeight - layout.height * fit) / 2;
  const offset = Math.max(35 * fit, 18);
  const labelTop = offset - 10;
  const labelBottom = (lines: number) =>
    offset + 4 + (lines - 1) * LABEL_LINE_HEIGHT;
  const nodeRadius = 12 * fit + 2;
  const points = nodes.map((node) => {
    const point = layout.positions.get(node.key)!;
    return {
      key: node.key,
      title: node.title,
      x: originX + point.x * fit,
      y: originY + point.y * fit,
    };
  });
  const labels = new Map<string, CompactLabel>();
  let needsRoomBelow = false;
  // The second pass sees which neighbouring labels took a second line.
  for (let pass = 0; pass < 2; pass++) {
    needsRoomBelow = false;
    const lineCounts = new Map(
      [...labels].map(([key, label]) => [key, label.lines.length]),
    );
    for (const a of points) {
      const room = (lines: number) => {
        const top = a.y + labelTop;
        const bottom = a.y + labelBottom(lines);
        let lo = 4;
        let hi = width - 4;
        for (const b of points) {
          if (b === a) continue;
          const bTop = b.y + labelTop;
          const bBottom = b.y + labelBottom(lineCounts.get(b.key) ?? 1);
          if (bTop < bottom && bBottom > top) {
            const middle = (a.x + b.x) / 2;
            if (b.x >= a.x) hi = Math.min(hi, middle - LABEL_GAP / 2);
            else lo = Math.max(lo, middle + LABEL_GAP / 2);
          }
          if (b.y + nodeRadius > top && b.y - nodeRadius < bottom) {
            if (b.x >= a.x) hi = Math.min(hi, b.x - nodeRadius - LABEL_GAP / 2);
            else lo = Math.max(lo, b.x + nodeRadius + LABEL_GAP / 2);
          }
        }
        hi = Math.max(lo, hi);
        return {
          lo,
          hi,
          capacity: Math.floor((hi - lo) / LABEL_CHARACTER_WIDTH),
          fitsAbove: bottom <= drawingHeight - 4,
        };
      };
      const place = (
        lines: string[],
        span: { lo: number; hi: number },
      ): CompactLabel => {
        const labelWidth =
          Math.max(...lines.map((line) => Array.from(line).length)) *
          LABEL_CHARACTER_WIDTH;
        // A label wider than its room stays centred on its node.
        if (labelWidth >= span.hi - span.lo) return { lines, shift: 0 };
        const centre = Math.min(
          Math.max(a.x, span.lo + labelWidth / 2),
          span.hi - labelWidth / 2,
        );
        return { lines, shift: Math.round(centre - a.x) };
      };
      const characters = Array.from(a.title);
      const single = room(1);
      let label: CompactLabel;
      if (characters.length <= single.capacity) label = place([a.title], single);
      else {
        const double = room(2);
        const split = splitTitle(a.title, double.capacity);
        if (split && double.fitsAbove) label = place(split, double);
        else {
          if (split) needsRoomBelow = true;
          // One character is reserved for the ellipsis of a shortened name.
          const limit = Math.max(8, Math.min(16, single.capacity - 1));
          label = place(
            [
              characters.length > limit
                ? characters.slice(0, limit).join('') + '…'
                : a.title,
            ],
            single,
          );
        }
      }
      labels.set(a.key, label);
    }
  }
  return { fit, labels, needsRoomBelow };
}

/** Plans compact labels, shrinking the drawing once if a second line needs room below. */
export function planCompactLabels(
  nodes: readonly GraphNode[],
  layout: GraphLayout,
  width: number,
  drawingHeight: number,
): CompactLabelPlan {
  const plan = placeCompactLabels(
    nodes,
    layout,
    width,
    drawingHeight,
    compactFit(layout, width, drawingHeight),
  );
  if (!plan.needsRoomBelow) return plan;
  return placeCompactLabels(
    nodes,
    layout,
    width,
    drawingHeight,
    compactFit(layout, width, drawingHeight, 1),
  );
}


// ---------------------------------------------------------------------------
// The large map (not compact): names keep one screen size while the reader
// zooms, so their boxes are worked out in drawing units for a given scale.

/** Name size in drawing units at 100%, and the smallest size on screen. */
export const MAP_LABEL_FONT = 19;
export const MAP_FOCUS_LABEL_FONT = 21;
export const MAP_MIN_LABEL_PX = 11;
/** Where a name's baseline sits below its dot at 100%. */
export const MAP_LABEL_BASELINE = 35;
/**
 * Below this scale dots shrink with the square root of the scale: a far view
 * keeps them visible, yet small beside the shrinking gaps between them.
 */
export const MAP_DOT_FULL_SCALE = 0.5;
/** However far the view, a dot keeps this share of its size at 100%. */
const MAP_DOT_SMALLEST = 0.2;
/** How much larger than the drawing a dot is shown at a scale. */
export const mapDotScale = (scale: number) =>
  scale >= MAP_DOT_FULL_SCALE
    ? 1
    : Math.max(
        Math.sqrt(MAP_DOT_FULL_SCALE / scale),
        MAP_DOT_SMALLEST / scale,
      );
const MAP_LABEL_GAP_PX = 3;
const LABEL_ASCENT = 0.85;
const LABEL_DESCENT = 0.3;
const LABEL_LINE_PITCH = 1.25;

/**
 * Width of a name in em. The map font (OmuDaye) and its fallbacks were measured
 * in the browser; each class takes the widest of them, so a box is never
 * narrower than the drawn text.
 */
export function textWidthEm(text: string): number {
  let width = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    if (
      (code >= 0x1100 && code <= 0x11ff) ||
      (code >= 0x2e80 && code <= 0xd7ff) ||
      (code >= 0xf900 && code <= 0xffef) ||
      code > 0xffff
    )
      width += 0.88;
    else if (character === ' ') width += 0.27;
    else if (/[mwMW@%]/u.test(character)) width += 0.88;
    else if (/[A-Z]/u.test(character)) width += 0.72;
    else if (/[iljtfrI1]/u.test(character)) width += 0.4;
    else if (/[a-z0-9]/u.test(character)) width += 0.58;
    else width += 0.5;
  }
  return width;
}

/**
 * A name longer than twelve characters breaks onto two lines at the space that
 * balances them best, never inside brackets; one without such a space stays on
 * one line and is cut after twenty characters.
 */
export function mapLabelLines(title: string): string[] {
  const characters = Array.from(title);
  if (characters.length <= 12) return [title];
  let best: string[] | null = null;
  let bestLength = Infinity;
  let depth = 0;
  characters.forEach((character, index) => {
    if ('([{'.includes(character)) depth++;
    else if (')]}'.includes(character)) depth = Math.max(0, depth - 1);
    if (character !== ' ' || depth) return;
    const first = characters.slice(0, index).join('').trim();
    const second = characters.slice(index + 1).join('').trim();
    const longest = Math.max(
      Array.from(first).length,
      Array.from(second).length,
    );
    if (first && second && longest <= bestLength) {
      best = [first, second];
      bestLength = longest;
    }
  });
  if (best) return best;
  return characters.length > 20
    ? [characters.slice(0, 19).join('') + '…']
    : [title];
}

// A name is measured once; every zoom step asks for the measure of every name.
const measured = new Map<string, { lines: string[]; widthEm: number }>();
function measureMapLabel(title: string) {
  let measure = measured.get(title);
  if (!measure) {
    const lines = mapLabelLines(title);
    measure = { lines, widthEm: Math.max(...lines.map(textWidthEm)) };
    if (measured.size > 20_000) measured.clear();
    measured.set(title, measure);
  }
  return measure;
}

/** Dot radius at 100%: more connections, a larger dot (Quartz: 2 + √links). */
export function mapNodeRadius(degree: number, isFocus = false): number {
  return 4.5 + 2.5 * Math.sqrt(Math.min(degree, 36)) + (isFocus ? 2 : 0);
}

export type MapNodeShape = {
  /** Drawn dot radius, in drawing units. */
  radius: number;
  font: number;
  baseline: number;
  lines: string[];
  /** The name's box around the node centre, in drawing units. */
  halfWidth: number;
  top: number;
  bottom: number;
};

/** The dot and name of one node as drawn when the drawing is shown at `scale`. */
export function mapNodeShape(
  title: string,
  degree: number,
  isFocus: boolean,
  scale: number,
): MapNodeShape {
  const radius = mapNodeRadius(degree, isFocus) * mapDotScale(scale);
  const font = Math.max(
    isFocus ? MAP_FOCUS_LABEL_FONT : MAP_LABEL_FONT,
    MAP_MIN_LABEL_PX / scale,
  );
  const baseline = Math.max(
    MAP_LABEL_BASELINE,
    radius + MAP_LABEL_GAP_PX / scale + LABEL_ASCENT * font,
  );
  const { lines, widthEm } = measureMapLabel(title);
  return {
    radius,
    font,
    baseline,
    lines,
    halfWidth: (widthEm * font) / 2,
    top: baseline - LABEL_ASCENT * font,
    bottom:
      baseline +
      LABEL_DESCENT * font +
      (lines.length - 1) * LABEL_LINE_PITCH * font,
  };
}

export type MapLabelItem = {
  key: string;
  /** Node centre in drawing units. */
  x: number;
  y: number;
  shape: MapNodeShape;
  /** Shown whatever it covers: the current item and the one being pointed at. */
  forced?: boolean;
  /** The layout gave the name room above its dot, clear of the item's links. */
  above?: boolean;
};

/**
 * Chooses the names to show at one scale. Items come most important first; a
 * name is shown when its box, on screen, touches neither a name already chosen
 * nor any other item's dot, on the side of the dot the layout gave it room on
 * or else on the other. Zooming in spreads the items, so more names fit.
 *
 * With `onlyNamed` the items without a name are not drawn at all (see
 * mapView), so only the dots of named items are in the way, and an item is
 * named only if its own dot is clear of the names and dots chosen before it.
 */
export type NamePlace = 'below' | 'above';

export function visibleMapLabels(
  items: readonly MapLabelItem[],
  scale: number,
  onlyNamed = false,
): Map<string, NamePlace> {
  const CELL = 96;
  const GAP = 2;
  const cellKey = (column: number, row: number) => column * 100003 + row;
  type Box = { left: number; right: number; top: number; bottom: number };
  const dots = new Map<number, number[]>();
  const spots = items.map((item) => {
    const x = item.x * scale;
    const y = item.y * scale;
    const half = item.shape.halfWidth * scale + GAP;
    const top = item.shape.top * scale - GAP;
    const bottom = item.shape.bottom * scale + GAP;
    return {
      half,
      dotX: x,
      dotY: y,
      dot: item.shape.radius * scale + 1,
      below: { left: x - half, right: x + half, top: y + top, bottom: y + bottom },
      // The same box mirrored to the other side of the dot.
      above: { left: x - half, right: x + half, top: y - bottom, bottom: y - top },
    };
  });
  const addDot = (i: number) => {
    const spot = spots[i];
    const key = cellKey(
      Math.floor(spot.dotX / CELL),
      Math.floor(spot.dotY / CELL),
    );
    const list = dots.get(key);
    if (list) list.push(i);
    else dots.set(key, [i]);
  };
  if (!onlyNamed) spots.forEach((_, i) => addDot(i));
  const placed = new Map<number, Box[]>();
  const visible = new Map<string, NamePlace>();
  /** How many dots and placed names the box touches; stops at the first unless asked to count. */
  const covered = (i: number, box: Box, countAll = false) => {
    const firstColumn = Math.floor(box.left / CELL);
    const lastColumn = Math.floor(box.right / CELL);
    const firstRow = Math.floor(box.top / CELL);
    const lastRow = Math.floor(box.bottom / CELL);
    let count = 0;
    // Dots reach at most one cell beyond the one holding their centre.
    for (let column = firstColumn - 1; column <= lastColumn + 1; column++)
      for (let row = firstRow - 1; row <= lastRow + 1; row++) {
        for (const j of dots.get(cellKey(column, row)) || []) {
          const other = spots[j];
          if (
            j !== i &&
            other.dotX + other.dot > box.left &&
            other.dotX - other.dot < box.right &&
            other.dotY + other.dot > box.top &&
            other.dotY - other.dot < box.bottom
          ) {
            count++;
            if (!countAll) return count;
          }
        }
        // A name spanning several cells is listed in each: this may count it
        // more than once, which only weighs it more.
        for (const other of placed.get(cellKey(column, row)) || [])
          if (
            other.right > box.left &&
            other.left < box.right &&
            other.bottom > box.top &&
            other.top < box.bottom
          ) {
            count++;
            if (!countAll) return count;
          }
      }
    return count;
  };
  const isFree = (i: number, box: Box) => !covered(i, box);
  const order = items
    .map((_, i) => i)
    .sort((a, b) => Number(!!items[b].forced) - Number(!!items[a].forced) || a - b);
  for (const i of order) {
    const spot = spots[i];
    let place: NamePlace | undefined;
    // With only named items drawn, every name sits below its dot: nothing but
    // the place tells which name goes with which dot. Otherwise a name takes
    // the side the layout gave it room on, and the other if only that is free.
    const sides: NamePlace[] = onlyNamed
      ? ['below']
      : items[i].above
        ? ['above', 'below']
        : ['below', 'above'];
    // A forced name takes the side where it covers less.
    if (items[i].forced)
      place =
        sides.length > 1 &&
        covered(i, spot[sides[1]], true) < covered(i, spot[sides[0]], true)
          ? sides[1]
          : sides[0];
    else
      for (const side of sides) {
        const name = spot[side];
        // When unnamed items are not drawn, a new item needs room for its dot too.
        const box = onlyNamed
          ? {
              left: Math.min(name.left, spot.dotX - spot.dot),
              right: Math.max(name.right, spot.dotX + spot.dot),
              top: Math.min(name.top, spot.dotY - spot.dot),
              bottom: Math.max(name.bottom, spot.dotY + spot.dot),
            }
          : name;
        if (isFree(i, box)) {
          place = side;
          break;
        }
      }
    if (!place) continue;
    visible.set(items[i].key, place);
    if (onlyNamed) addDot(i);
    const name = spot[place];
    const box = onlyNamed
      ? {
          left: Math.min(name.left, spot.dotX - spot.dot),
          right: Math.max(name.right, spot.dotX + spot.dot),
          top: Math.min(name.top, spot.dotY - spot.dot),
          bottom: Math.max(name.bottom, spot.dotY + spot.dot),
        }
      : name;
    for (
      let column = Math.floor(box.left / CELL);
      column <= Math.floor(box.right / CELL);
      column++
    )
      for (
        let row = Math.floor(box.top / CELL);
        row <= Math.floor(box.bottom / CELL);
        row++
      ) {
        const key = cellKey(column, row);
        const list = placed.get(key);
        if (list) list.push(box);
        else placed.set(key, [box]);
      }
  }
  return visible;
}

/** The size compact names are drawn at. */
const COMPACT_LABEL_PX = 10;
/** The map font is this much narrower than textWidthEm, which allows for its fallbacks. */
const MAP_FONT_NARROWER = 0.92;

/**
 * Whether two names of the small map run into each other as drawn. The small
 * map names every item, shortening names where it is tight; once names overlap
 * all the same, the frame is too small for that, and the whole wiki is drawn
 * the way the large map draws it: names for as many items as there is room for.
 */
export function compactNamesOverlap(
  nodes: readonly GraphNode[],
  layout: GraphLayout,
  plan: CompactLabelPlan,
  width: number,
  drawingHeight: number,
): boolean {
  const { fit } = plan;
  const originX = (width - layout.width * fit) / 2;
  const originY = (drawingHeight - layout.height * fit) / 2;
  const offset = Math.max(35 * fit, 18);
  const boxes = nodes.map((node) => {
    const point = layout.positions.get(node.key)!;
    const label = plan.labels.get(node.key)!;
    const x = originX + point.x * fit + label.shift;
    const y = originY + point.y * fit + offset;
    const half =
      (Math.max(...label.lines.map(textWidthEm)) *
        COMPACT_LABEL_PX *
        MAP_FONT_NARROWER) /
      2;
    return {
      left: x - half,
      right: x + half,
      top: y - LABEL_ASCENT * COMPACT_LABEL_PX,
      bottom:
        y +
        LABEL_DESCENT * COMPACT_LABEL_PX +
        (label.lines.length - 1) * LABEL_LINE_HEIGHT,
    };
  });
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      if (
        a.left < b.right - 0.5 &&
        b.left < a.right - 0.5 &&
        a.top < b.bottom - 0.5 &&
        b.top < a.bottom - 0.5
      )
        return true;
    }
  return false;
}
