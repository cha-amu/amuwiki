import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';
import { config } from '../config';
import {
  selectGraph,
  selectNeighborhood,
  zoomCamera,
  ZOOM_LIMITS,
} from '../domain/graph';
import type {
  Camera,
  GraphEdge,
  GraphNode,
  Position,
  WikiGraph,
} from '../domain/graph';
import { graphMessages } from '../domain/i18n';
import type { Language } from '../domain/i18n';
import type { NamePlace } from '../domain/labels';
import {
  MAP_LABEL_FONT,
  MAP_MIN_LABEL_PX,
  mapDotScale,
  mapLabelLines,
  mapNameAnchor,
  mapNodeRadius,
  mapNodeShape,
} from '../domain/labels';
import { connectionCounts, mapView, planMap } from '../domain/mapLayout';
import { documentUrl, rebaseBlogUrl } from '../domain/navigation';
import { safeUrl } from '../domain/wiki';
import { Finder } from './Finder';
import { Icon } from './Icons';
import { useSpacePan } from '../hooks/useSpacePan';

type Props = {
  graph: WikiGraph;
  focus?: string;
  embed?: boolean;
  /** The small frame beside the blog's list: the whole wiki, without the bar. */
  compact?: boolean;
  lang?: Language;
};
type Drag = {
  id: number;
  start: Position;
  last: Position;
  node?: string;
  moved: boolean;
  /** Pressed with the middle button, which moves the view from anywhere, a node included. */
  middle: boolean;
  /** Begun with Space held: the view moves from anywhere and the press opens nothing. */
  space: boolean;
};
type Pinch = { distance: number; x: number; y: number };
/** The link around a name: an SVG <a>, which JSX types as the HTML one. */
type NameElement = SVGAElement | HTMLAnchorElement;

/** Room the controls take at the top and bottom of the frame, in pixels. */
const FRAME = { top: 60, bottom: 56, side: 12 };
/** How far a name's plate reaches beyond its letters, on screen. */
const PLATE_PAD = 2;
const SMALL_FRAME = { top: 8, bottom: 44, side: 8 };
/** How far from the current item the first view reaches, in links. */
const NEAR_LINKS = 2;
/** The scale a found item is shown at: its neighbours' names fit beside it. */
const FOUND_SCALE = 0.7;
const initialCamera: Camera = { x: 0, y: 0, zoom: 1 };
const isResource = (node: GraphNode) =>
  node.kind === 'post' || node.kind === 'asset';
const nodeHref = (node: GraphNode) => {
  if (!isResource(node)) return documentUrl(node.id, config.wikiUrl);
  const href = safeUrl(node.url || '', config.blogUrl);
  return href ? rebaseBlogUrl(href, config.blogUrl) : undefined;
};
const hasArrow = (edge: GraphEdge) =>
  edge.type !== 'reference' && edge.type !== 'related';
/**
 * Moves a pointer's capture to the map itself. A browser that takes the
 * captured element out of the page sends the loss to the document and the
 * end of the touch nowhere the map can see it.
 */
const holdPointer = (element: Element, id: number) => {
  try {
    element.setPointerCapture(id);
  } catch {
    // The pointer has already ended.
  }
};

/**
 * The large map of the blog's dialog. With a current item it opens on that
 * item's surroundings, every name shown, and the whole wiki is one switch
 * away; without one it opens on the whole wiki. The whole wiki is drawn group
 * by group; names appear as far as they fit and more with every zoom step.
 */
export function MapGraph({
  graph,
  focus,
  embed = false,
  compact = false,
  lang = 'ko',
}: Props) {
  const messages = graphMessages[lang];
  const frame = compact ? SMALL_FRAME : FRAME;
  const hand = useSpacePan(embed);
  const container = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const helpId = useId();
  const instanceId = useId().replace(/:/gu, '');
  // The map fills its iframe, so the window is the frame until it is measured.
  const [size, setSize] = useState(() =>
    typeof window === 'undefined' || !window.innerWidth || !window.innerHeight
      ? { width: 500, height: 320 }
      : { width: window.innerWidth, height: window.innerHeight },
  );
  const [range, setRange] = useState<'near' | 'all'>('near');
  const [camera, setCamera] = useState<Camera>(initialCamera);
  const [moved, setMoved] = useState<ReadonlyMap<string, Position>>(new Map());
  const [hovered, setHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();
  // Whether the focused item was reached with the keyboard (:focus-visible).
  const [ringed, setRinged] = useState(false);
  const [reveal, setReveal] = useState<string>();
  const [toFocus, setToFocus] = useState<string>();
  const drag = useRef<Drag | null>(null);
  const pointers = useRef(new Map<number, Position>());
  const pinch = useRef<Pinch | null>(null);
  const suppressClick = useRef(false);
  const suppressAux = useRef(false);
  const tap = useRef<{ key?: string; touch: boolean; known: boolean }>({
    touch: false,
    known: true,
  });

  const hasFocus = !!focus && graph.nodes.some((node) => node.key === focus);
  const near = hasFocus && range === 'near' && !compact;
  const shown = useMemo(
    () =>
      near
        ? selectNeighborhood(graph, focus, NEAR_LINKS)
        : selectGraph(graph, 'all', focus),
    [graph, focus, near],
  );
  const current = hasFocus ? focus : undefined;
  // Dot sizes follow the connections in the whole wiki, also in a part of it.
  const degrees = useMemo(() => connectionCounts(graph), [graph]);
  const plan = useMemo(
    () =>
      planMap(
        shown,
        { width: size.width, height: size.height, ...frame },
        current,
        degrees,
      ),
    [shown, size.width, size.height, frame, current, degrees],
  );
  const { layout, fit, origin } = plan;
  const limits = useMemo(
    () => ({ min: ZOOM_LIMITS.min, max: Math.max(ZOOM_LIMITS.max, 2 / fit) }),
    [fit],
  );
  const positions = useMemo(
    () =>
      moved.size ? new Map([...layout.positions, ...moved]) : layout.positions,
    [layout, moved],
  );
  const scale = fit * camera.zoom;
  const transform =
    'translate(' + camera.x + ' ' + camera.y + ') scale(' + camera.zoom +
    ') translate(' + origin.x + ' ' + origin.y + ') scale(' + fit + ')';

  const index = useMemo(
    () => new Map(shown.nodes.map((node, i) => [node.key, i])),
    [shown],
  );
  const neighbors = useMemo(() => {
    const map = new Map<string, Set<string>>();
    const link = (from: string, to: string) => {
      const set = map.get(from);
      if (set) set.add(to);
      else map.set(from, new Set([to]));
    };
    for (const edge of shown.edges) {
      link(edge.source, edge.target);
      link(edge.target, edge.source);
    }
    return map;
  }, [shown]);
  const active =
    hovered && index.has(hovered)
      ? hovered
      : focused && index.has(focused)
        ? focused
        : undefined;
  const beside = active ? neighbors.get(active) : undefined;
  const view = useMemo(
    () =>
      mapView(
        positions,
        plan,
        scale,
        current,
        active ? new Set([active]) : undefined,
        beside,
      ),
    [positions, plan, scale, current, active, beside],
  );
  const visible = view.named;
  // In a view too far to tell the dots apart only the named items are drawn.
  const drawn = view.drawn;
  // The same items as in the last frame are the same list: layers that only
  // depend on which items are drawn then have nothing to do while zooming.
  const lastDrawn = useRef<readonly GraphNode[]>(shown.nodes);
  const drawnNodes = useMemo(() => {
    const next = drawn
      ? shown.nodes.filter((node) => drawn.has(node.key))
      : shown.nodes;
    const last = lastDrawn.current;
    if (
      next.length === last.length &&
      next.every((node, i) => node === last[i])
    )
      return last;
    lastDrawn.current = next;
    return next;
  }, [shown, drawn]);
  // Lines between the few items of such a view would say that the others are
  // not linked, so it draws none but those of the item pointed at.
  const crowded = !!drawn;
  const drawnEdges = useMemo(
    () => (crowded ? [] : shown.edges),
    [shown, crowded],
  );
  // Names of the current or pointed-at item that found no clear place around
  // their dot: they are drawn on a plate (see placeMapLabels).
  const lastPlated = useRef<ReadonlySet<string>>(new Set());
  const plated = useMemo(() => {
    const last = lastPlated.current;
    if (
      view.plated.size === last.size &&
      [...view.plated.keys()].every((key) => last.has(key))
    )
      return last;
    lastPlated.current = new Set(view.plated.keys());
    return lastPlated.current;
  }, [view]);
  // The dots under those names recede behind them; the dots of the items they
  // link to are drawn above their plates (over).
  const lastUnder = useRef<ReadonlySet<string>>(new Set());
  const under = useMemo(() => {
    const last = lastUnder.current;
    if (
      view.under.size === last.size &&
      [...view.under].every((key) => last.has(key))
    )
      return last;
    lastUnder.current = view.under;
    return view.under;
  }, [view]);
  const lastOver = useRef<ReadonlySet<string>>(new Set());
  const over = useMemo(() => {
    const last = lastOver.current;
    if (
      view.over.size === last.size &&
      [...view.over].every((key) => last.has(key))
    )
      return last;
    lastOver.current = view.over;
    return view.over;
  }, [view]);
  // Names are only drawn in and around the frame: far fewer than the map has
  // once the reader has zoomed in. The window reaches an eighth to a quarter
  // of the frame beyond it and moves in steps of an eighth, so panning
  // redraws the names only now and then.
  const stepX = size.width / 8;
  const stepY = size.height / 8;
  const windowX = Math.floor(camera.x / stepX);
  const windowY = Math.floor(camera.y / stepY);
  const namedNodes = useMemo(() => {
    const left = (-(windowX + 2) * stepX) / camera.zoom;
    const right = (size.width - (windowX - 1) * stepX) / camera.zoom;
    const top = (-(windowY + 2) * stepY) / camera.zoom;
    const bottom = (size.height - (windowY - 1) * stepY) / camera.zoom;
    return drawnNodes.filter((node) => {
      if (!visible.has(node.key)) return false;
      const point = positions.get(node.key)!;
      const x = origin.x + point.x * fit;
      const y = origin.y + point.y * fit;
      return x > left && x < right && y > top && y < bottom;
    });
  }, [
    drawnNodes,
    visible,
    positions,
    origin,
    fit,
    camera.zoom,
    windowX,
    windowY,
    stepX,
    stepY,
    size,
  ]);
  // Half the distance to the nearest item: hit areas never reach past it, so
  // a press always lands on the nearest dot however close the dots are.
  const reach = useMemo(() => {
    const CELL = 240;
    const cells = new Map<string, string[]>();
    for (const node of drawnNodes) {
      const point = layout.positions.get(node.key)!;
      const cell = Math.floor(point.x / CELL) + ':' + Math.floor(point.y / CELL);
      const list = cells.get(cell);
      if (list) list.push(node.key);
      else cells.set(cell, [node.key]);
    }
    const result = new Map<string, number>();
    for (const node of drawnNodes) {
      const point = layout.positions.get(node.key)!;
      // Farther than a cell away nothing limits the hit area.
      let nearest = Infinity;
      const column = Math.floor(point.x / CELL);
      const row = Math.floor(point.y / CELL);
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (const other of cells.get(column + dx + ':' + (row + dy)) || []) {
            if (other === node.key) continue;
            const o = layout.positions.get(other)!;
            const distance = Math.hypot(o.x - point.x, o.y - point.y);
            if (distance <= CELL) nearest = Math.min(nearest, distance);
          }
      result.set(node.key, Number.isFinite(nearest) ? nearest / 2 : 1e6);
    }
    return result;
  }, [layout, drawnNodes]);

  const visibleNow = useRef(visible);
  visibleNow.current = visible;
  const activeNow = useRef(active);
  activeNow.current = active;

  const cameraNow = useRef({ camera, fit, origin, size, positions });
  cameraNow.current = { camera, fit, origin, size, positions };
  const reset = useCallback(() => {
    setCamera(initialCamera);
    setMoved(new Map());
  }, []);
  const zoom = (factor: number) =>
    setCamera((value) =>
      zoomCamera(
        value,
        factor,
        { x: size.width / 2, y: size.height / 2 },
        limits,
      ),
    );
  useEffect(() => {
    reset();
    setHovered(undefined);
  }, [plan, reset]);
  // Going to a found item: after the range has switched, when it had to.
  useEffect(() => {
    if (!reveal || !index.has(reveal)) return;
    const point = layout.positions.get(reveal)!;
    // Near enough to read the names around it, and never farther than now.
    const zoomTo = Math.min(
      limits.max,
      Math.max(1, cameraNow.current.camera.zoom, FOUND_SCALE / fit),
    );
    setCamera({
      zoom: zoomTo,
      x: size.width / 2 - (origin.x + point.x * fit) * zoomTo,
      y:
        (frame.top + size.height - frame.bottom) / 2 -
        (origin.y + point.y * fit) * zoomTo,
    });
    setToFocus(reveal);
    setReveal(undefined);
  }, [reveal, index, layout, fit, origin, limits, size, frame]);
  useEffect(() => {
    if (!toFocus) return;
    for (const element of svg.current?.querySelectorAll<SVGAElement>(
      '[data-node-key]',
    ) || [])
      if (element.getAttribute('data-node-key') === toFocus) {
        element.focus({ preventScroll: true });
        setToFocus(undefined);
        return;
      }
  }, [toFocus, drawnNodes]);
  const choose = useCallback(
    (key: string) => {
      // An item outside the surroundings is shown in the whole wiki.
      if (
        hasFocus &&
        range === 'near' &&
        !selectNeighborhood(graph, focus, NEAR_LINKS).nodes.some(
          (node) => node.key === key,
        )
      )
        setRange('all');
      setReveal(key);
    },
    [graph, focus, hasFocus, range],
  );

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect;
      if (width && height)
        setSize((value) =>
          value.width === width && value.height === height
            ? value
            : { width, height },
        );
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      drag.current = null;
    };
  }, []);
  const hasNodes = shown.nodes.length > 0;
  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      // A small map never steals the page's ordinary vertical scroll.
      if (compact && !event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      setCamera((value) =>
        zoomCamera(
          value,
          Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.004),
          { x: event.clientX - rect.left, y: event.clientY - rect.top },
          limits,
        ),
      );
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [hasNodes, limits, compact]);

  const local = (event: { clientX: number; clientY: number }) => {
    const rect = svg.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const startDrag = (event: PointerEvent<SVGSVGElement>) => {
    const middle = event.button === 1 && event.pointerType === 'mouse';
    if (event.button !== 0 && !middle) return;
    const space =
      !middle && hand.heldRef.current && event.pointerType !== 'touch';
    const target = event.target as Element;
    const node =
      middle || space
        ? undefined
        : target.closest('[data-node-key]')?.getAttribute('data-node-key') ||
          undefined;
    // A primary pointer is pressed while no other touch is down (Pointer
    // Events), so a touch still counted here ended without reaching the map.
    if (event.isPrimary) {
      pointers.current.clear();
      pinch.current = null;
      drag.current = null;
    }
    pointers.current.set(event.pointerId, local(event));
    tap.current = {
      key: node,
      touch: event.pointerType !== 'mouse',
      known: !node || node === activeNow.current || visibleNow.current.has(node),
    };
    if (pointers.current.size === 2) {
      // A second finger turns the gesture into a pinch.
      const [a, b] = [...pointers.current.values()];
      pinch.current = {
        distance: Math.hypot(b.x - a.x, b.y - a.y) || 1,
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
      };
      drag.current = null;
      suppressClick.current = true;
      // A pinch redraws the map, which may take away the dots the fingers
      // came down on: the map holds both fingers from now on.
      for (const id of pointers.current.keys())
        holdPointer(event.currentTarget, id);
      return;
    }
    if (drag.current) return;
    suppressClick.current = false;
    suppressAux.current = false;
    drag.current = {
      id: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      last: { x: event.clientX, y: event.clientY },
      node,
      moved: false,
      middle,
      space,
    };
    // Keep an ordinary click on its anchor. Capturing immediately on the SVG
    // would retarget pointerup/click to the canvas and prevent navigation.
    (target.closest('a') || event.currentTarget).setPointerCapture(
      event.pointerId,
    );
  };
  const moveDrag = (event: PointerEvent<SVGSVGElement>) => {
    if (pointers.current.has(event.pointerId))
      pointers.current.set(event.pointerId, local(event));
    const pinching = pinch.current;
    if (pinching && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const next = {
        distance: Math.hypot(b.x - a.x, b.y - a.y) || 1,
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
      };
      setCamera((value) => {
        const zoomed = zoomCamera(
          value,
          next.distance / pinching.distance,
          { x: pinching.x, y: pinching.y },
          limits,
        );
        return {
          ...zoomed,
          x: zoomed.x + next.x - pinching.x,
          y: zoomed.y + next.y - pinching.y,
        };
      });
      pinch.current = next;
      return;
    }
    const value = drag.current;
    if (!value || value.id !== event.pointerId) return;
    if (
      !value.moved &&
      Math.hypot(event.clientX - value.start.x, event.clientY - value.start.y) <
        5
    )
      return;
    if (!value.moved) {
      // Now a drag, no longer a click on a link: the map holds the pointer,
      // since moving the view or a dot may take the pressed dot off the map
      // and with it the end of the gesture.
      holdPointer(event.currentTarget, event.pointerId);
      // The dot being moved is the one pointed at, as under a mouse, so it
      // stays drawn with its name while it moves.
      if (value.node) setHovered(value.node);
    }
    value.moved = true;
    const dx = event.clientX - value.last.x;
    const dy = event.clientY - value.last.y;
    value.last = { x: event.clientX, y: event.clientY };
    if (value.node) {
      const key = value.node;
      setMoved((previous) => {
        const point = previous.get(key) || layout.positions.get(key)!;
        return new Map(previous).set(key, {
          x: point.x + dx / scale,
          y: point.y + dy / scale,
        });
      });
    } else
      setCamera((previous) => ({
        ...previous,
        x: previous.x + dx,
        y: previous.y + dy,
      }));
  };
  const endDrag = (event: PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(event.pointerId);
    if (pinch.current) {
      if (pointers.current.size < 2) pinch.current = null;
      return;
    }
    if (drag.current?.id !== event.pointerId) return;
    if (drag.current.middle) suppressAux.current = drag.current.moved;
    else suppressClick.current = drag.current.moved || drag.current.space;
    // A touch on the empty map lets go of the item that was picked.
    if (!drag.current.moved && !drag.current.node && tap.current.touch)
      setHovered(undefined);
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const keyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const step = event.shiftKey ? 12 : 36;
    const offsets: Record<string, number[]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const offset = offsets[event.key];
    if (offset) {
      event.preventDefault();
      const key = (event.target as Element)
        .closest('[data-node-key]')
        ?.getAttribute('data-node-key');
      if (event.shiftKey && key) {
        const point = positions.get(key)!;
        setMoved((previous) =>
          new Map(previous).set(key, {
            x: point.x + offset[0] / fit,
            y: point.y + offset[1] / fit,
          }),
        );
      } else
        setCamera((value) => ({
          ...value,
          x: value.x + offset[0],
          y: value.y + offset[1],
        }));
    } else if (['+', '=', '-', '0', 'Home'].includes(event.key)) {
      event.preventDefault();
      if (event.key === '0' || event.key === 'Home') reset();
      else zoom(event.key === '-' ? 1 / 1.25 : 1.25);
    }
  };

  const enter = useCallback((key: string) => setHovered(key), []);
  const leave = useCallback(
    (key: string) => setHovered((value) => (value === key ? undefined : value)),
    [],
  );
  const focusNode = useCallback((key: string, element: Element) => {
    setFocused(key);
    setRinged(element.matches(':focus-visible'));
    // An item reached with Tab is brought into view when it lies outside it.
    const now = cameraNow.current;
    const point = now.positions.get(key);
    if (!point) return;
    const x =
      now.camera.x + (now.origin.x + point.x * now.fit) * now.camera.zoom;
    const y =
      now.camera.y + (now.origin.y + point.y * now.fit) * now.camera.zoom;
    if (
      x < 24 ||
      x > now.size.width - 24 ||
      y < frame.top ||
      y > now.size.height - frame.bottom
    )
      setCamera((value) => ({
        ...value,
        x: value.x + now.size.width / 2 - x,
        y: value.y + (frame.top + now.size.height - frame.bottom) / 2 - y,
      }));
  }, [frame]);
  const blurNode = useCallback(
    (key: string) => setFocused((value) => (value === key ? undefined : value)),
    [],
  );

  const missingFocus = !!focus && !hasFocus;
  const dotScale = mapDotScale(scale);
  // Sizes that follow the zoom are variables on the one layer that uses them,
  // and only where a size is not simply drawn in drawing units: a zoom step
  // restyles the dots of a far view and the names in the frame, nothing else.
  const far = dotScale > 1;
  // Outlines of dots: 1.7 units (2.2 for the current and the lit ones), and
  // never thinner on screen than 0.6px (1px).
  const outline = Math.max(1.7 * dotScale, 0.6 / scale);
  const outlineLit = Math.max(2.2 * dotScale, 1 / scale);
  // A hit area is at least 28px wide on screen and less than twice that. Its
  // size changes in steps of two, so zooming only now and then restyles every
  // hit area (a step costs about 5ms on a laptop, three steps from the first
  // view to the closest).
  const hitStyle = {
    '--hit': 24 * 2 ** Math.ceil(Math.log2(Math.max(1, 14 / scale / 24))),
  } as CSSProperties;
  // Names are placed in screen pixels, outside the scaled drawing: a browser
  // lays text out again whenever the scale around it changes, and in a far
  // view, where names keep their size, there is then nothing to lay out. Each
  // name is moved to its place directly, which restyles that one element;
  // a size passed down through the layer would restyle every name and line.
  const nameFont = Math.max(MAP_LABEL_FONT * scale, MAP_MIN_LABEL_PX);
  const nameHalo = Math.max(5 * scale, 3.5);
  const nameElements = useRef(new Map<string, NameElement>());
  const registerName = useCallback((key: string, element: NameElement | null) => {
    if (element) nameElements.current.set(key, element);
    else nameElements.current.delete(key);
  }, []);
  // A plate is measured on its name as drawn, so once more when the map's
  // font has come.
  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => {
    let live = true;
    document.fonts?.ready.then(() => {
      if (live) setFontsReady(true);
    });
    return () => {
      live = false;
    };
  }, []);
  const plateElements = useRef(new Map<string, SVGRectElement>());
  const registerPlate = useCallback(
    (key: string, element: SVGRectElement | null) => {
      if (element) plateElements.current.set(key, element);
      else plateElements.current.delete(key);
    },
    [],
  );
  useLayoutEffect(() => {
    for (const node of namedNodes) {
      const element = nameElements.current.get(node.key);
      const place = visible.get(node.key);
      if (!element || !place) continue;
      const point = positions.get(node.key)!;
      const shape = mapNodeShape(
        node.title,
        degrees.get(node.key) ?? 0,
        node.key === current,
        scale,
      );
      const at = mapNameAnchor(shape, place);
      const x = Math.round((point.x + at.x) * scale * 100) / 100;
      const y = Math.round((point.y + at.y) * scale * 100) / 100;
      element.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
      if (node.key === current)
        element.style.fontSize = shape.font * scale + 'px';
      // A plate lies under the letters of its name, as drawn.
      const plate = plateElements.current.get(node.key);
      if (plate) {
        const box = element.querySelector('text')!.getBBox();
        plate.setAttribute('x', String(x + box.x - PLATE_PAD));
        plate.setAttribute('y', String(y + box.y - PLATE_PAD));
        plate.setAttribute('width', String(box.width + 2 * PLATE_PAD));
        plate.setAttribute('height', String(box.height + 2 * PLATE_PAD));
      }
    }
  }, [
    namedNodes,
    visible,
    plated,
    positions,
    degrees,
    current,
    scale,
    fontsReady,
  ]);
  const ringAt =
    ringed && focused && index.has(focused) ? positions.get(focused) : undefined;
  const lit = active ?? current;
  const litEdges = useMemo(
    () =>
      lit
        ? shown.edges.filter(
            (edge) =>
              (edge.source === lit || edge.target === lit) &&
              (!drawn || (drawn.has(edge.source) && drawn.has(edge.target))),
          )
        : [],
    [shown, drawn, lit],
  );
  const radii = useMemo(
    () =>
      new Map(
        shown.nodes.map((node) => [
          node.key,
          mapNodeRadius(degrees.get(node.key) ?? 0, node.key === current),
        ]),
      ),
    [shown, degrees, current],
  );
  // Dots of one size are one path: a zoom step then changes the width of a few
  // paths instead of restyling every dot. Posts and assets, whose boxes a path
  // cannot draw, and the dots receding under a plate are drawn one by one.
  // The current item, the ones lit while pointing and the linked dots beside a
  // plate are drawn once more above the plates (single).
  const dots = useMemo(() => {
    const bySize = new Map<number, string[]>();
    const boxes: GraphNode[] = [];
    const single: GraphNode[] = [];
    const faded: GraphNode[] = [];
    const place = (value: number) => Math.round(value * 100) / 100;
    for (const node of drawnNodes) {
      const lit = node.key === active || !!beside?.has(node.key);
      if (node.key === current || lit || over.has(node.key)) single.push(node);
      if (node.key === current) continue;
      if (under.has(node.key) && !lit) {
        faded.push(node);
        continue;
      }
      if (isResource(node)) {
        boxes.push(node);
        continue;
      }
      const point = positions.get(node.key)!;
      const radius = radii.get(node.key)!;
      // A subpath without length is drawn as a dot as wide as its round stroke.
      const dot = 'M' + place(point.x) + ' ' + place(point.y) + 'h0';
      const list = bySize.get(radius);
      if (list) list.push(dot);
      else bySize.set(radius, [dot]);
    }
    return {
      sizes: [...bySize]
        .sort((a, b) => a[0] - b[0])
        .map(([radius, list]) => ({ radius, d: list.join('') })),
      boxes,
      single,
      faded,
    };
  }, [drawnNodes, positions, radii, current, active, beside, under, over]);
  const namesAt =
    'translate(' +
    (camera.x + origin.x * camera.zoom) +
    ' ' +
    (camera.y + origin.y * camera.zoom) +
    ')';

  return (
    <div
      className={
        'graph graph--map' +
        (compact ? ' graph--compact' : '') +
        (active ? ' is-pointing' : '')
      }
      ref={container}
      data-range={near ? 'near' : 'all'}
    >
      {!hasNodes ? (
        <div className="graph-empty" role="status">
          <Icon name="map" size={28} />
          <span>{missingFocus ? messages.missingFocus : messages.empty}</span>
        </div>
      ) : (
        <>
          <p className="sr-only" id={helpId}>
            {messages.help}
          </p>
          <svg
            ref={svg}
            className={'graph-canvas' + (hand.held ? ' is-hand' : '')}
            viewBox={'0 0 ' + size.width + ' ' + size.height}
            role="group"
            aria-label={messages.map}
            aria-describedby={helpId}
            tabIndex={0}
            onPointerDown={startDrag}
            onPointerOver={() => hand.pointer(true)}
            onPointerLeave={() => hand.pointer(false)}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onMouseDown={(event) => {
              // A middle press would start the page's autoscroll on Windows and Linux.
              if (event.button === 1) event.preventDefault();
            }}
            onAuxClickCapture={(event) => {
              // A middle drag that moved the view does not open the node it began on;
              // a middle click that did not move still opens it in a new tab.
              if (suppressAux.current) {
                event.preventDefault();
                event.stopPropagation();
                suppressAux.current = false;
              }
            }}
            onLostPointerCapture={(event) => {
              // A link lets go of a pointer when the map takes it over, or
              // after the pointer's end, which endDrag has already handled.
              if (event.target !== event.currentTarget) return;
              pointers.current.delete(event.pointerId);
              if (pointers.current.size < 2) pinch.current = null;
              drag.current = null;
            }}
            onKeyDown={keyDown}
            onClickCapture={(event) => {
              const key = (event.target as Element)
                .closest('[data-node-key]')
                ?.getAttribute('data-node-key');
              // On a touch screen a dot whose name is not shown is picked by
              // the first press, which shows its name, and opened by the next.
              const pick =
                tap.current.touch && !tap.current.known && key === tap.current.key;
              if (pick && key) setHovered(key);
              if (suppressClick.current || pick) {
                event.preventDefault();
                event.stopPropagation();
                suppressClick.current = false;
                tap.current.known = true;
              }
            }}
          >
            <defs>
              {/* Arrowheads follow their line: grey, or ink when the line is lit. */}
              {[
                ['arrow', '#848484'],
                ['arrow-lit', '#1f1f1f'],
              ].map(([name, color]) => (
                <marker
                  key={name}
                  id={instanceId + '-' + name}
                  viewBox="0 0 8 8"
                  refX="7"
                  refY="4"
                  markerUnits="userSpaceOnUse"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
                >
                  <path d="M1 1 7 4 1 7" fill="none" stroke={color} />
                </marker>
              ))}
            </defs>
            <g data-camera="true" transform={transform}>
              {/* Lines are 1.4 units wide (2 when lit) and never thinner on
                  screen than 0.7px (1.3px). The width is set on the layer:
                  all plain lines of a layer are one path. */}
              <g
                className={'graph-lines' + (far ? ' is-far' : '')}
                aria-hidden="true"
              >
                <g
                  className="graph-edges"
                  strokeWidth={Math.max(1.4, 0.7 / scale)}
                >
                  <Edges
                    edges={drawnEdges}
                    positions={positions}
                    radii={radii}
                    marker={instanceId + '-arrow'}
                  />
                </g>
              </g>
              {/* The links: what is pressed, focused and read out. Their dots
                  are drawn above them, and let the pointer through. */}
              <g className="graph-nodes" style={hitStyle}>
                <Anchors
                  nodes={drawnNodes}
                  positions={positions}
                  reach={reach}
                  current={current}
                  active={active}
                  beside={beside}
                  embed={embed}
                  kinds={messages.kindLabels}
                  onEnter={enter}
                  onLeave={leave}
                  onFocus={focusNode}
                  onBlur={blurNode}
                />
              </g>
              <g className="graph-shapes" aria-hidden="true">
                <g className="graph-dots">
                  {dots.sizes.map(({ radius, d }) => (
                    <path
                      key={radius}
                      className="graph-dot-rim"
                      data-dot={radius}
                      d={d}
                      strokeWidth={2 * radius * dotScale + outline}
                    />
                  ))}
                  {dots.sizes.map(({ radius, d }) => (
                    <path
                      key={radius}
                      className="graph-dot-face"
                      d={d}
                      strokeWidth={Math.max(0, 2 * radius * dotScale - outline)}
                    />
                  ))}
                  {dots.boxes.map((node) => (
                    <Shape
                      key={node.key}
                      node={node}
                      at={positions.get(node.key)!}
                      radius={radii.get(node.key)! * dotScale}
                      outline={outline}
                    />
                  ))}
                  {dots.faded.map((node) => (
                    <Shape
                      key={node.key}
                      node={node}
                      at={positions.get(node.key)!}
                      radius={radii.get(node.key)! * dotScale}
                      outline={outline}
                      under
                    />
                  ))}
                </g>
              </g>
            </g>
            {/* Plates under the names that found no clear place (see
                placeMapLabels); above them the lines drawn in ink, then the
                names, and above everything the dots drawn in ink: the current
                item, the one pointed at and the items they link to, which a
                name never hides. */}
            <g
              className="graph-plates"
              aria-hidden="true"
              transform={namesAt}
            >
              {namedNodes.map((node) =>
                plated.has(node.key) ? (
                  <rect
                    key={node.key}
                    ref={(element) => registerPlate(node.key, element)}
                    className="graph-name-plate"
                    data-plate-of={node.key}
                    rx="4"
                  />
                ) : null,
              )}
            </g>
            <g className="graph-inked" transform={transform} aria-hidden="true">
              <g
                className={
                  'graph-lines graph-edges graph-edges--lit' +
                  (far ? ' is-far' : '')
                }
                strokeWidth={Math.max(2, 1.3 / scale)}
              >
                <Edges
                  edges={litEdges}
                  positions={positions}
                  radii={radii}
                  marker={instanceId + '-arrow-lit'}
                />
              </g>
              {ringAt && (
                <circle
                  className="graph-focus-ring"
                  cx={ringAt.x}
                  cy={ringAt.y}
                  r={radii.get(focused!)! * dotScale + Math.max(6, 4 / scale)}
                />
              )}
            </g>
            <g
              className="graph-names"
              aria-hidden="true"
              transform={namesAt}
              fontSize={nameFont}
              strokeWidth={nameHalo}
            >
              <Names
                nodes={namedNodes}
                visible={visible}
                plated={plated}
                current={current}
                active={active}
                beside={beside}
                embed={embed}
                register={registerName}
                onEnter={enter}
                onLeave={leave}
              />
            </g>
            <g
              className="graph-inked graph-shapes"
              transform={transform}
              aria-hidden="true"
            >
              {dots.single.map((node) => (
                <Shape
                  key={node.key}
                  node={node}
                  at={positions.get(node.key)!}
                  radius={radii.get(node.key)! * dotScale}
                  outline={
                    node.key === current ||
                    node.key === active ||
                    !!beside?.has(node.key)
                      ? outlineLit
                      : outline
                  }
                  isFocus={node.key === current}
                  lit={node.key === active || !!beside?.has(node.key)}
                  over={over.has(node.key)}
                />
              ))}
            </g>
          </svg>
          {!compact && (
            <div className="graph-bar">
              {hasFocus && (
                <fieldset className="graph-range">
                  <legend className="sr-only">{messages.range}</legend>
                  {(['near', 'all'] as const).map((value) => (
                    <label key={value}>
                      <input
                        type="radio"
                        name={instanceId + '-range'}
                        value={value}
                        checked={range === value}
                        onChange={() => setRange(value)}
                      />
                      <span>
                        {value === 'near' ? messages.rangeNear : messages.rangeAll}
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}
              <Finder nodes={graph.nodes} onChoose={choose} messages={messages} />
            </div>
          )}
          <div className="graph-controls" aria-label={messages.controls}>
            <button
              type="button"
              aria-label={messages.zoomOut}
              title={messages.zoomOutTitle}
              onClick={() => zoom(1 / 1.25)}
              disabled={camera.zoom <= limits.min}
            >
              −
            </button>
            <output aria-label={messages.scale}>
              {Math.round(camera.zoom * 100)}%
            </output>
            <button
              type="button"
              aria-label={messages.zoomIn}
              title={messages.zoomInTitle}
              onClick={() => zoom(1.25)}
              disabled={camera.zoom >= limits.max}
            >
              +
            </button>
            <button
              type="button"
              aria-label={messages.reset}
              title={messages.resetTitle}
              onClick={reset}
            >
              <Icon name="reset" size={16} />
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The lines of one layer. Lines without an arrowhead are one path, however
 * many they are; panning and zooming leave the layer as it is.
 */
const Edges = memo(function Edges({
  edges,
  positions,
  radii,
  marker,
}: {
  edges: readonly GraphEdge[];
  positions: ReadonlyMap<string, Position>;
  radii: ReadonlyMap<string, number>;
  marker: string;
}) {
  const place = (value: number) => Math.round(value * 100) / 100;
  const plain: string[] = [];
  const arrows: GraphEdge[] = [];
  for (const edge of edges) {
    if (hasArrow(edge)) {
      arrows.push(edge);
      continue;
    }
    const a = positions.get(edge.source)!;
    const b = positions.get(edge.target)!;
    plain.push(
      'M' + place(a.x) + ' ' + place(a.y) + 'L' + place(b.x) + ' ' + place(b.y),
    );
  }
  return (
    <>
      {plain.length > 0 && <path className="graph-links" d={plain.join('')} />}
      {arrows.map((edge) => {
        const a = positions.get(edge.source)!;
        const b = positions.get(edge.target)!;
        // The arrowhead stops at the rim of the dot it points to.
        const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const back = Math.min(length / 2, radii.get(edge.target)! + 3);
        return (
          <line
            key={edge.key}
            x1={a.x}
            y1={a.y}
            x2={b.x - ((b.x - a.x) / length) * back}
            y2={b.y - ((b.y - a.y) / length) * back}
            markerEnd={'url(#' + marker + ')'}
          />
        );
      })}
    </>
  );
});

type LayerProps = {
  nodes: readonly GraphNode[];
  positions: ReadonlyMap<string, Position>;
  current?: string;
  active?: string;
  beside?: ReadonlySet<string>;
};
type LinkProps = {
  embed: boolean;
  onEnter: (key: string) => void;
  onLeave: (key: string) => void;
};

/** The link of every item. Panning and zooming leave this layer as it is. */
const Anchors = memo(function Anchors({
  nodes,
  positions,
  reach,
  current,
  active,
  beside,
  embed,
  kinds,
  onEnter,
  onLeave,
  onFocus,
  onBlur,
}: LayerProps &
  LinkProps & {
    reach: ReadonlyMap<string, number>;
    kinds: Record<GraphNode['kind'], string>;
    onFocus: (key: string, element: Element) => void;
    onBlur: (key: string) => void;
  }) {
  return nodes.map((node, index) => {
    const point = positions.get(node.key)!;
    return (
      <Anchor
        key={node.key}
        node={node}
        index={index}
        x={point.x}
        y={point.y}
        reach={reach.get(node.key)!}
        isFocus={node.key === current}
        lit={node.key === active || !!beside?.has(node.key)}
        embed={embed}
        kind={kinds[node.kind]}
        onEnter={onEnter}
        onLeave={onLeave}
        onFocus={onFocus}
        onBlur={onBlur}
      />
    );
  });
});

type AnchorProps = LinkProps & {
  node: GraphNode;
  index: number;
  x: number;
  y: number;
  reach: number;
  isFocus: boolean;
  lit: boolean;
  kind: string;
  onFocus: (key: string, element: Element) => void;
  onBlur: (key: string) => void;
};
const Anchor = memo(function Anchor({
  node,
  index,
  x,
  y,
  reach,
  isFocus,
  lit,
  embed,
  kind,
  onEnter,
  onLeave,
  onFocus,
  onBlur,
}: AnchorProps) {
  const name = node.title + ' · ' + kind;
  return (
    <a
      // An SVG link is placed like any other shape.
      {...{ transform: 'translate(' + x + ' ' + y + ')' }}
      href={nodeHref(node)}
      target={embed ? '_top' : undefined}
      rel={isResource(node) ? 'noopener noreferrer' : undefined}
      data-node-key={node.key}
      data-node-index={index}
      data-kind={node.kind}
      className={
        'graph-node' + (isFocus ? ' is-focus' : '') + (lit ? ' is-lit' : '')
      }
      aria-label={name}
      tabIndex={0}
      style={{ '--reach': reach } as CSSProperties}
      onFocus={(event) => onFocus(node.key, event.currentTarget)}
      onBlur={() => onBlur(node.key)}
      onMouseEnter={() => onEnter(node.key)}
      onMouseLeave={() => onLeave(node.key)}
    >
      <title>{name}</title>
      <circle className="graph-node-hit" r="1" />
    </a>
  );
});

/**
 * A dot drawn on its own: the current item, a lit one, a post or an asset,
 * one under a plated name, which recedes behind it, and one of an item that
 * name links to, drawn above the plate (over).
 */
const Shape = memo(function Shape({
  node,
  at,
  radius,
  outline,
  isFocus = false,
  lit = false,
  under = false,
  over = false,
}: {
  node: GraphNode;
  at: Position;
  /** As drawn, in drawing units. */
  radius: number;
  outline: number;
  isFocus?: boolean;
  lit?: boolean;
  under?: boolean;
  over?: boolean;
}) {
  const shared = {
    className:
      'graph-node-shape' +
      (isFocus ? ' is-focus' : '') +
      (lit ? ' is-lit' : '') +
      (under ? ' is-under' : '') +
      (over ? ' is-over' : ''),
    'data-shape-of': node.key,
    style: { strokeWidth: outline },
  };
  return isResource(node) ? (
    <rect
      {...shared}
      x={at.x - radius}
      y={at.y - radius}
      width={2 * radius}
      height={2 * radius}
      rx={radius * (node.kind === 'post' ? 0.64 : 0.27)}
    />
  ) : (
    <circle {...shared} cx={at.x} cy={at.y} r={radius} />
  );
});

/** The names shown at this zoom in and around the frame, above every dot and line. */
const Names = memo(function Names({
  nodes,
  visible,
  plated,
  current,
  active,
  beside,
  embed,
  register,
  onEnter,
  onLeave,
}: Omit<LayerProps, 'positions'> &
  LinkProps & {
    visible: ReadonlyMap<string, NamePlace>;
    plated: ReadonlySet<string>;
    register: (key: string, element: NameElement | null) => void;
  }) {
  return nodes.map((node) => {
    const place = visible.get(node.key);
    if (!place) return null;
    return (
      <Name
        key={node.key}
        node={node}
        place={place}
        plated={plated.has(node.key)}
        isFocus={node.key === current}
        lit={node.key === active || !!beside?.has(node.key)}
        embed={embed}
        register={register}
        onEnter={onEnter}
        onLeave={onLeave}
      />
    );
  });
});

type NameProps = LinkProps & {
  node: GraphNode;
  place: NamePlace;
  plated: boolean;
  isFocus: boolean;
  lit: boolean;
  register: (key: string, element: NameElement | null) => void;
};
/** A name is a second link to its item. The map moves it to its place (see nameElements). */
const Name = memo(function Name({
  node,
  place,
  plated,
  isFocus,
  lit,
  embed,
  register,
  onEnter,
  onLeave,
}: NameProps) {
  const anchor =
    place === 'below' || place === 'above'
      ? 'middle'
      : place.endsWith('right')
        ? 'start'
        : 'end';
  return (
    <a
      ref={(element) => register(node.key, element)}
      href={nodeHref(node)}
      target={embed ? '_top' : undefined}
      rel={isResource(node) ? 'noopener noreferrer' : undefined}
      className={
        'graph-name' +
        (isFocus ? ' is-focus' : '') +
        (lit ? ' is-lit' : '') +
        (plated ? ' is-plated' : '')
      }
      data-name-of={node.key}
      data-place={place}
      tabIndex={-1}
      onMouseEnter={() => onEnter(node.key)}
      onMouseLeave={() => onLeave(node.key)}
    >
      <text className="graph-label" textAnchor={anchor}>
        {mapLabelLines(node.title).map((line, i) => (
          <tspan x="0" dy={i ? '1.25em' : '0'} key={i}>
            {line}
          </tspan>
        ))}
      </text>
    </a>
  );
});
