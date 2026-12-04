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

/**
 * Plans compact labels, shrinking the drawing once if a second line needs room
 * below, and then settles the labels that would touch another item's dot (see
 * settleCompactLabels). `focus` is the item drawn with the larger dot.
 */
export function planCompactLabels(
  nodes: readonly GraphNode[],
  layout: GraphLayout,
  width: number,
  drawingHeight: number,
  focus?: string,
): CompactLabelPlan {
  let plan = placeCompactLabels(
    nodes,
    layout,
    width,
    drawingHeight,
    compactFit(layout, width, drawingHeight),
  );
  if (plan.needsRoomBelow)
    plan = placeCompactLabels(
      nodes,
      layout,
      width,
      drawingHeight,
      compactFit(layout, width, drawingHeight, 1),
    );
  // Names that overlap are not drawn this way at all (the whole wiki is then
  // drawn as the large map draws it), so only a plan without overlaps settles.
  if (compactNamesOverlap(nodes, layout, plan, width, drawingHeight)) return plan;
  return settleCompactLabels(nodes, layout, width, drawingHeight, plan, focus);
}

/** Drawn dot radius of the small map in drawing units: its circle or box, and half its outline. */
const compactDotRadius = (node: GraphNode, focus?: string) =>
  (node.kind === 'post' || node.kind === 'asset'
    ? 11
    : node.key === focus
      ? 12
      : 9) + 1.1;

/**
 * A label wider than its room stays centred on its node (see
 * placeCompactLabels) and may then touch another item's dot. Measured as
 * drawn, such a label moves sideways the least it must to clear every other
 * dot and every other label by a pixel, still reaching over its own dot as
 * every label does; where no shift does, it is shortened a character at a
 * time, as names in tight spots are, until one does. Labels clear of the dots
 * stay as they are.
 */
export function settleCompactLabels(
  nodes: readonly GraphNode[],
  layout: GraphLayout,
  width: number,
  drawingHeight: number,
  plan: CompactLabelPlan,
  focus?: string,
): CompactLabelPlan {
  const { fit } = plan;
  const CLEAR = 1;
  const originX = (width - layout.width * fit) / 2;
  const originY = (drawingHeight - layout.height * fit) / 2;
  const baseline = Math.max(35 * fit, 18);
  const points = nodes.map((node) => {
    const point = layout.positions.get(node.key)!;
    return {
      key: node.key,
      title: node.title,
      x: originX + point.x * fit,
      y: originY + point.y * fit,
      dot: compactDotRadius(node, focus) * fit,
    };
  });
  const labels = new Map(plan.labels);
  type Spot = (typeof points)[number];
  const boxOf = (p: Spot, label: CompactLabel) => {
    const half =
      (Math.max(...label.lines.map(textWidthEm)) *
        COMPACT_LABEL_PX *
        MAP_FONT_NARROWER) /
      2;
    const x = p.x + label.shift;
    const y = p.y + baseline;
    return {
      left: x - half,
      right: x + half,
      top: y - LABEL_ASCENT * COMPACT_LABEL_PX,
      bottom:
        y +
        LABEL_DESCENT * COMPACT_LABEL_PX +
        (label.lines.length - 1) * LABEL_LINE_HEIGHT,
    };
  };
  type Box = ReturnType<typeof boxOf>;
  /** Whether the box comes nearer another dot than `clear` (a touch: overlap past half a pixel). */
  const onDot = (p: Spot, box: Box, clear: number) =>
    points.some(
      (q) =>
        q !== p &&
        q.x + q.dot + clear > box.left &&
        q.x - q.dot - clear < box.right &&
        q.y + q.dot + clear > box.top &&
        q.y - q.dot - clear < box.bottom,
    );
  const onLabel = (p: Spot, box: Box) =>
    points.some((q) => {
      if (q === p) return false;
      const other = boxOf(q, labels.get(q.key)!);
      return (
        other.left < box.right + CLEAR &&
        box.left < other.right + CLEAR &&
        other.top < box.bottom + CLEAR &&
        box.top < other.bottom + CLEAR
      );
    });
  for (const p of points) {
    const label = labels.get(p.key)!;
    if (!onDot(p, boxOf(p, label), -0.5)) continue;
    const characters = Array.from(p.title);
    const shown = label.lines.join(' ');
    const kept = shown.endsWith('…')
      ? Array.from(shown).length - 1
      : characters.length - 1;
    const variants: string[][] = [label.lines];
    for (let count = kept; count >= 4; count--) {
      const text = characters.slice(0, count).join('').trimEnd() + '…';
      if (!variants.some((lines) => lines.length === 1 && lines[0] === text))
        variants.push([text]);
    }
    search: for (const lines of variants)
      for (let step = 0; step < width; step++)
        for (const sign of step ? [1, -1] : [1]) {
          const candidate = { lines, shift: label.shift + sign * step };
          const box = boxOf(p, candidate);
          if (box.left < 2 || box.right > width - 2) continue;
          if (box.left > p.x || box.right < p.x) continue;
          if (onDot(p, box, CLEAR) || onLabel(p, box)) continue;
          labels.set(p.key, candidate);
          break search;
        }
  }
  return { ...plan, labels };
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
/** Clear space between a dot and its name, on screen. */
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
  /**
   * Always shown, where least is in its way: the current item, the one pointed
   * at and the one found.
   */
  forced?: boolean;
  /** The layout gave the name room above its dot, clear of the item's links. */
  above?: boolean;
  /** The items a forced item links to: its name keeps off their dots. */
  links?: readonly string[];
};

/** Where a name sits beside its dot. */
export type NamePlace =
  | 'below'
  | 'above'
  | 'right'
  | 'left'
  | 'below-right'
  | 'below-left'
  | 'above-right'
  | 'above-left';
type Box = { left: number; right: number; top: number; bottom: number };
/** A diagonal name starts where a corner of its box meets the dot's rim at 45°. */
const DIAGONAL = Math.SQRT1_2;

/**
 * The box of a name at a place, around its node's centre, in drawing units.
 * The map puts the text there (see mapNameAnchor).
 */
export function mapNameBox(
  shape: MapNodeShape,
  place: NamePlace,
  scale: number,
): Box {
  const width = 2 * shape.halfWidth;
  const height = shape.bottom - shape.top;
  const reach = shape.radius + MAP_LABEL_GAP_PX / scale;
  if (place === 'below' || place === 'above') {
    const box = {
      left: -shape.halfWidth,
      right: shape.halfWidth,
      top: shape.top,
      bottom: shape.bottom,
    };
    return place === 'below'
      ? box
      : { ...box, top: -shape.bottom, bottom: -shape.top };
  }
  const side = place === 'right' || place === 'left';
  const near = side ? reach : reach * DIAGONAL;
  const [left, right] = place.endsWith('right')
    ? [near, near + width]
    : [-near - width, -near];
  const [top, bottom] = side
    ? [-height / 2, height / 2]
    : place.startsWith('below')
      ? [near, near + height]
      : [-near - height, -near];
  return { left, right, top, bottom };
}

/**
 * Where the text of a name starts, around its node's centre in drawing units:
 * the first baseline, at the middle of the name below or above its dot and at
 * its near end beside the dot.
 */
export function mapNameAnchor(
  shape: MapNodeShape,
  place: NamePlace,
  scale: number,
): { x: number; y: number } {
  const box = mapNameBox(shape, place, scale);
  return {
    x:
      place === 'below' || place === 'above'
        ? 0
        : place.endsWith('right')
          ? box.left
          : box.right,
    y: box.top + LABEL_ASCENT * shape.font,
  };
}

export type MapNames = {
  /** The names shown, and where each sits beside its dot. */
  names: Map<string, NamePlace>;
  /**
   * Forced names that found no place clear of dots and lines. Each is drawn
   * on a plate of the map's paper, which lets what lies under it recede.
   * The value weighs what lies in its way (see placeMapLabels).
   */
  plated: Map<string, number>;
  /** Dots a plated name lies on: they recede behind it with the lines there. */
  under: Set<string>;
  /**
   * Dots of linked items a plated name lies by: they are drawn above its
   * plate, as are the item's own dot and links, and stay in view.
   */
  over: Set<string>;
};

/**
 * Chooses the names to show at one scale. Items come most important first; a
 * name is shown when its box, on screen, touches neither a name already chosen
 * nor any other item's dot, on the side of the dot the layout gave it room on
 * or else on the other. Zooming in spreads the items, so more names fit.
 *
 * A forced name is always shown. It takes the first of eight places around
 * its dot that is clear of the forced names before it, of every other dot and
 * of the other items' lines drawn (`lines`, four coordinates a line in
 * drawing units); where none is, the one with least in the way, on a plate.
 * It never leaves its dot, so that it reads as that dot's name. The dots of
 * the items it links to are kept off its letters above all; beside them they
 * are drawn above the plate.
 *
 * With onlyNamed the items without a name are not drawn at all (see mapView),
 * so only the dots of named items are in the way, and an item is named only
 * if its own dot is clear of the names and dots chosen before it.
 */
export function placeMapLabels(
  items: readonly MapLabelItem[],
  scale: number,
  onlyNamed = false,
  lines?: ArrayLike<number>,
): MapNames {
  const CELL = 96;
  const GAP = 2;
  const cellKey = (column: number, row: number) => column * 100003 + row;
  const count = items.length;
  const dotX = new Float64Array(count);
  const dotY = new Float64Array(count);
  const dot = new Float64Array(count);
  const dots = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    dotX[i] = items[i].x * scale;
    dotY[i] = items[i].y * scale;
    dot[i] = items[i].shape.radius * scale + 1;
  }
  const addDot = (i: number) => {
    const key = cellKey(Math.floor(dotX[i] / CELL), Math.floor(dotY[i] / CELL));
    const list = dots.get(key);
    if (list) list.push(i);
    else dots.set(key, [i]);
  };
  if (!onlyNamed) for (let i = 0; i < count; i++) addDot(i);
  /** The box on screen, with the clear space names keep around them. */
  const boxAt = (i: number, place: NamePlace): Box => {
    const box = mapNameBox(items[i].shape, place, scale);
    return {
      left: dotX[i] + box.left * scale - GAP,
      right: dotX[i] + box.right * scale + GAP,
      top: dotY[i] + box.top * scale - GAP,
      bottom: dotY[i] + box.bottom * scale + GAP,
    };
  };
  /** When unnamed items are not drawn, a new item needs room for its dot too. */
  const withDot = (i: number, box: Box): Box =>
    onlyNamed
      ? {
          left: Math.min(box.left, dotX[i] - dot[i]),
          right: Math.max(box.right, dotX[i] + dot[i]),
          top: Math.min(box.top, dotY[i] - dot[i]),
          bottom: Math.max(box.bottom, dotY[i] + dot[i]),
        }
      : box;
  const placed = new Map<number, Box[]>();
  /** Calls back for every dot the box touches; a true return stops the search. */
  const dotsIn = (i: number, box: Box, each: (j: number) => boolean | void) => {
    // Dots reach at most one cell beyond the one holding their centre.
    const lastColumn = Math.floor(box.right / CELL) + 1;
    const lastRow = Math.floor(box.bottom / CELL) + 1;
    for (let column = Math.floor(box.left / CELL) - 1; column <= lastColumn; column++)
      for (let row = Math.floor(box.top / CELL) - 1; row <= lastRow; row++) {
        const list = dots.get(cellKey(column, row));
        if (!list) continue;
        for (const j of list)
          if (
            j !== i &&
            dotX[j] + dot[j] > box.left &&
            dotX[j] - dot[j] < box.right &&
            dotY[j] + dot[j] > box.top &&
            dotY[j] - dot[j] < box.bottom &&
            each(j)
          )
            return;
      }
  };
  const onName = (box: Box) => {
    const lastColumn = Math.floor(box.right / CELL);
    const lastRow = Math.floor(box.bottom / CELL);
    for (let column = Math.floor(box.left / CELL); column <= lastColumn; column++)
      for (let row = Math.floor(box.top / CELL); row <= lastRow; row++) {
        const list = placed.get(cellKey(column, row));
        if (!list) continue;
        for (const other of list)
          if (
            other.right > box.left &&
            other.left < box.right &&
            other.bottom > box.top &&
            other.top < box.bottom
          )
            return true;
      }
    return false;
  };
  const isFree = (i: number, box: Box) => {
    if (onName(box)) return false;
    let free = true;
    dotsIn(i, box, () => {
      free = false;
      return true;
    });
    return free;
  };
  let indexOf: Map<string, number> | undefined;
  /**
   * How many lines pass through the box: other items' lines, and the item's
   * own links apart. Those leave its dot in every direction, and a name next
   * to its dot has them run under it, as every name does.
   */
  const linesIn = (i: number, box: Box) => {
    let other = 0;
    let own = 0;
    if (!lines) return { other, own };
    const fromDot = (x: number, y: number) =>
      Math.abs(x - dotX[i]) < 0.01 && Math.abs(y - dotY[i]) < 0.01;
    for (let k = 0; k < lines.length; k += 4) {
      const x0 = lines[k] * scale;
      const y0 = lines[k + 1] * scale;
      const x1 = lines[k + 2] * scale;
      const y1 = lines[k + 3] * scale;
      if (
        (x0 < box.left && x1 < box.left) ||
        (x0 > box.right && x1 > box.right) ||
        (y0 < box.top && y1 < box.top) ||
        (y0 > box.bottom && y1 > box.bottom) ||
        !segmentMeetsBox(x0, y0, x1, y1, box)
      )
        continue;
      if (fromDot(x0, y0) || fromDot(x1, y1)) own++;
      else other++;
    }
    return { other, own };
  };
  /**
   * What lies in the way of a forced name: another name most, then the dots of
   * the items it links to by how much of them lies on its letters (the ones a
   * reader is looking for, drawn above the name), then other dots, then other
   * items' lines. Other dots and lines recede behind a plate; a linked dot
   * merely beside the letters weighs little.
   */
  const inTheWay = (i: number, box: Box) => {
    indexOf ??= new Map(items.map((item, j) => [item.key, j]));
    const linked = new Set<number>();
    let cost = onName(box) ? 1_000_000 : 0;
    for (const key of items[i].links || []) {
      const j = indexOf.get(key);
      if (j !== undefined) linked.add(j);
    }
    // The box without the clear space names keep: where the letters are.
    const letters = {
      left: box.left + GAP,
      right: box.right - GAP,
      top: box.top + GAP,
      bottom: box.bottom - GAP,
    };
    dotsIn(i, box, (j) => {
      if (!linked.has(j)) cost += 1_000;
      else {
        const across =
          Math.min(dotX[j] + dot[j], letters.right) -
          Math.max(dotX[j] - dot[j], letters.left);
        const down =
          Math.min(dotY[j] + dot[j], letters.bottom) -
          Math.max(dotY[j] - dot[j], letters.top);
        cost +=
          across > 0 && down > 0
            ? 100 + (100_000 * across * down) / (4 * dot[j] * dot[j])
            : 100;
      }
    });
    const { other, own } = linesIn(i, box);
    cost += other;
    // Where the name needs a plate all the same, its own links weigh half a
    // line: the plate then covers as little of them as it can.
    return cost ? cost + own / 2 : 0;
  };

  const names = new Map<string, NamePlace>();
  const plated = new Map<string, number>();
  const under = new Set<string>();
  const over = new Set<string>();
  const order: number[] = [];
  for (let i = 0; i < count; i++) if (items[i].forced) order.push(i);
  for (let i = 0; i < count; i++) if (!items[i].forced) order.push(i);
  for (const i of order) {
    const item = items[i];
    // With only named items drawn, a name sits below its dot: nothing but the
    // place tells which name goes with which dot.
    const first: NamePlace = !onlyNamed && item.above ? 'above' : 'below';
    let place: NamePlace | undefined;
    if (item.forced) {
      // A forced name stays beside its dot, in the place with least in its way.
      let least = Infinity;
      for (const candidate of FORCED_PLACES[first]) {
        const cost = inTheWay(i, withDot(i, boxAt(i, candidate)));
        if (cost < least) {
          least = cost;
          place = candidate;
          if (!least) break;
        }
      }
      // Anything in the way, a plate: what recedes lies under it, linked dots
      // are drawn above it.
      if (least) {
        plated.set(item.key, least);
        const links = new Set(item.links || []);
        dotsIn(i, boxAt(i, place!), (j) => {
          (links.has(items[j].key) ? over : under).add(items[j].key);
        });
      }
    } else {
      const second: NamePlace = first === 'below' ? 'above' : 'below';
      for (const candidate of onlyNamed ? [first] : [first, second])
        if (isFree(i, withDot(i, boxAt(i, candidate)))) {
          place = candidate;
          break;
        }
    }
    if (!place) continue;
    names.set(item.key, place);
    if (onlyNamed) addDot(i);
    const box = withDot(i, boxAt(i, place));
    const lastColumn = Math.floor(box.right / CELL);
    const lastRow = Math.floor(box.bottom / CELL);
    for (let column = Math.floor(box.left / CELL); column <= lastColumn; column++)
      for (let row = Math.floor(box.top / CELL); row <= lastRow; row++) {
        const key = cellKey(column, row);
        const list = placed.get(key);
        if (list) list.push(box);
        else placed.set(key, [box]);
      }
  }
  return { names, plated, under, over };
}

/** The places a forced name tries, by the side the layout gave it room on. */
const FORCED_PLACES: Record<'below' | 'above', NamePlace[]> = {
  below: [
    'below',
    'above',
    'right',
    'left',
    'below-right',
    'below-left',
    'above-right',
    'above-left',
  ],
  above: [
    'above',
    'below',
    'right',
    'left',
    'above-right',
    'above-left',
    'below-right',
    'below-left',
  ],
};

/** Whether the segment from (x0, y0) to (x1, y1) passes through the box (Liang–Barsky). */
function segmentMeetsBox(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  box: Box,
): boolean {
  let from = 0;
  let to = 1;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const edges = [
    [-dx, x0 - box.left],
    [dx, box.right - x0],
    [-dy, y0 - box.top],
    [dy, box.bottom - y0],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > to) return false;
      if (t > from) from = t;
    } else {
      if (t < from) return false;
      if (t < to) to = t;
    }
  }
  return from < to;
}

/** The names placeMapLabels shows. */
export function visibleMapLabels(
  items: readonly MapLabelItem[],
  scale: number,
  onlyNamed = false,
): Map<string, NamePlace> {
  return placeMapLabels(items, scale, onlyNamed).names;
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
