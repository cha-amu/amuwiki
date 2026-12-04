import {
  memo,
  useCallback,
  useEffect,
  useId,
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
  MAP_FOCUS_LABEL_FONT,
  MAP_LABEL_FONT,
  MAP_MIN_LABEL_PX,
  mapDotScale,
  mapLabelLines,
  mapNodeRadius,
} from '../domain/labels';
import { connectionCounts, mapView, planMap } from '../domain/mapLayout';
import { documentUrl, rebaseBlogUrl } from '../domain/navigation';
import { safeUrl } from '../domain/wiki';
import { Finder } from './Finder';
import { Icon } from './Icons';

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
};
type Pinch = { distance: number; x: number; y: number };

/** Room the controls take at the top and bottom of the frame, in pixels. */
const FRAME = { top: 60, bottom: 56, side: 12 };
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
  const [reveal, setReveal] = useState<string>();
  const [toFocus, setToFocus] = useState<string>();
  const drag = useRef<Drag | null>(null);
  const pointers = useRef(new Map<number, Position>());
  const pinch = useRef<Pinch | null>(null);
  const suppressClick = useRef(false);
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
        shown,
        positions,
        plan,
        scale,
        current,
        active ? new Set([active]) : undefined,
        beside,
      ),
    [shown, positions, plan, scale, current, active, beside],
  );
  const visible = view.named;
  // In a view too far to tell the dots apart only the named items are drawn.
  const drawn = view.drawn;
  const drawnNodes = useMemo(
    () =>
      drawn ? shown.nodes.filter((node) => drawn.has(node.key)) : shown.nodes,
    [shown, drawn],
  );
  // Lines between the few items of such a view would say that the others are
  // not linked, so it draws none but those of the item pointed at.
  const drawnEdges = useMemo(() => (drawn ? [] : shown.edges), [shown, drawn]);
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
    if (event.button !== 0) return;
    const target = event.target as Element;
    const node =
      target.closest('[data-node-key]')?.getAttribute('data-node-key') ||
      undefined;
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
      return;
    }
    if (drag.current) return;
    suppressClick.current = false;
    drag.current = {
      id: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      last: { x: event.clientX, y: event.clientY },
      node,
      moved: false,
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
    suppressClick.current = drag.current.moved;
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
  const focusNode = useCallback((key: string) => {
    setFocused(key);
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
  const far = dotScale > 1;
  // Sizes that follow the zoom, as variables on the layer that uses them: a
  // zoom step restyles that layer only, and never the lines of a far view.
  const lineStyle = {
    '--edge': Math.max(1.4 * scale, 0.7),
    '--edge-lit': Math.max(2 * scale, 1.3),
  } as CSSProperties;
  const dotStyle = {
    '--dot': dotScale,
    '--ring': Math.max(1.7, 0.6 / (scale * dotScale)),
    '--ring-focus': Math.max(2.2, 1 / (scale * dotScale)),
    '--hit': Math.max(24, 14 / scale),
    '--focus-ring': Math.max(6, 4 / scale),
  } as CSSProperties;
  const nameStyle = {
    '--dot': dotScale,
    '--font': Math.max(MAP_LABEL_FONT, MAP_MIN_LABEL_PX / scale),
    '--font-focus': Math.max(MAP_FOCUS_LABEL_FONT, MAP_MIN_LABEL_PX / scale),
    '--gap': 3 / scale,
    '--halo': Math.max(5, 3.5 / scale),
  } as CSSProperties;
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
            className="graph-canvas"
            viewBox={'0 0 ' + size.width + ' ' + size.height}
            role="group"
            aria-label={messages.map}
            aria-describedby={helpId}
            tabIndex={0}
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onLostPointerCapture={(event) => {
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
            <g
              data-camera="true"
              className={far ? 'is-far' : undefined}
              transform={transform}
            >
              <g className="graph-lines" style={lineStyle}>
                <Edges
                  edges={drawnEdges}
                  positions={positions}
                  radii={radii}
                  marker={instanceId + '-arrow'}
                />
                <Edges
                  edges={litEdges}
                  positions={positions}
                  radii={radii}
                  marker={instanceId + '-arrow-lit'}
                  lit
                />
              </g>
              <g className="graph-nodes" style={dotStyle}>
                <Dots
                  nodes={drawnNodes}
                  positions={positions}
                  radii={radii}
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
              <g className="graph-names" aria-hidden="true" style={nameStyle}>
                <Names
                  nodes={drawnNodes}
                  positions={positions}
                  radii={radii}
                  visible={visible}
                  current={current}
                  active={active}
                  beside={beside}
                  embed={embed}
                  onEnter={enter}
                  onLeave={leave}
                />
              </g>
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

/** Lines never change while the reader pans or zooms: sizes come from CSS. */
const Edges = memo(function Edges({
  edges,
  positions,
  radii,
  marker,
  lit = false,
}: {
  edges: readonly GraphEdge[];
  positions: ReadonlyMap<string, Position>;
  radii: ReadonlyMap<string, number>;
  marker: string;
  lit?: boolean;
}) {
  return (
    <g
      className={lit ? 'graph-edges graph-edges--lit' : 'graph-edges'}
      aria-hidden="true"
    >
      {edges.map((edge) => {
        const a = positions.get(edge.source)!;
        const b = positions.get(edge.target)!;
        let { x, y } = b;
        const arrow = hasArrow(edge);
        if (arrow) {
          // The arrowhead stops at the rim of the dot it points to.
          const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
          const back = Math.min(length / 2, radii.get(edge.target)! + 3);
          x -= ((b.x - a.x) / length) * back;
          y -= ((b.y - a.y) / length) * back;
        }
        return (
          <line
            key={edge.key}
            x1={a.x}
            y1={a.y}
            x2={x}
            y2={y}
            markerEnd={arrow ? 'url(#' + marker + ')' : undefined}
          />
        );
      })}
    </g>
  );
});

type LayerProps = {
  nodes: readonly GraphNode[];
  positions: ReadonlyMap<string, Position>;
  radii: ReadonlyMap<string, number>;
  current?: string;
  active?: string;
  beside?: ReadonlySet<string>;
  embed: boolean;
  onEnter: (key: string) => void;
  onLeave: (key: string) => void;
};
/** All dots. Panning and zooming leave this layer as it is. */
const Dots = memo(function Dots({
  nodes,
  positions,
  radii,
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
}: LayerProps & {
  reach: ReadonlyMap<string, number>;
  kinds: Record<GraphNode['kind'], string>;
  onFocus: (key: string) => void;
  onBlur: (key: string) => void;
}) {
  return nodes.map((node, index) => {
    const point = positions.get(node.key)!;
    return (
      <Dot
        key={node.key}
        node={node}
        index={index}
        x={point.x}
        y={point.y}
        radius={radii.get(node.key)!}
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

type DotProps = {
  node: GraphNode;
  index: number;
  x: number;
  y: number;
  radius: number;
  reach: number;
  isFocus: boolean;
  lit: boolean;
  embed: boolean;
  kind: string;
  onEnter: (key: string) => void;
  onLeave: (key: string) => void;
  onFocus: (key: string) => void;
  onBlur: (key: string) => void;
};
const Dot = memo(function Dot({
  node,
  index,
  x,
  y,
  radius,
  reach,
  isFocus,
  lit,
  embed,
  kind,
  onEnter,
  onLeave,
  onFocus,
  onBlur,
}: DotProps) {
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
      style={{ '--r': radius, '--reach': reach } as CSSProperties}
      onFocus={() => onFocus(node.key)}
      onBlur={() => onBlur(node.key)}
      onMouseEnter={() => onEnter(node.key)}
      onMouseLeave={() => onLeave(node.key)}
    >
      <title>{name}</title>
      <circle className="graph-node-hit" r="1" />
      {isResource(node) ? (
        <rect
          className="graph-node-shape"
          x={-radius}
          y={-radius}
          width={2 * radius}
          height={2 * radius}
          rx={radius * (node.kind === 'post' ? 0.64 : 0.27)}
        />
      ) : (
        <circle className="graph-node-shape" r={radius} />
      )}
    </a>
  );
});

/** The names shown at this zoom, above every dot and line. */
const Names = memo(function Names({
  nodes,
  positions,
  radii,
  visible,
  current,
  active,
  beside,
  embed,
  onEnter,
  onLeave,
}: LayerProps & { visible: ReadonlyMap<string, NamePlace> }) {
  return nodes.map((node) => {
    const place = visible.get(node.key);
    if (!place) return null;
    const point = positions.get(node.key)!;
    return (
      <Name
        key={node.key}
        node={node}
        x={point.x}
        y={point.y}
        radius={radii.get(node.key)!}
        above={place === 'above'}
        isFocus={node.key === current}
        lit={node.key === active || !!beside?.has(node.key)}
        embed={embed}
        onEnter={onEnter}
        onLeave={onLeave}
      />
    );
  });
});

type NameProps = {
  above: boolean;
  node: GraphNode;
  x: number;
  y: number;
  radius: number;
  isFocus: boolean;
  lit: boolean;
  embed: boolean;
  onEnter: (key: string) => void;
  onLeave: (key: string) => void;
};
/** A name is a second link to its item. */
const Name = memo(function Name({
  node,
  x,
  y,
  radius,
  above,
  isFocus,
  lit,
  embed,
  onEnter,
  onLeave,
}: NameProps) {
  const lines = mapLabelLines(node.title);
  return (
    <a
      {...{ transform: 'translate(' + x + ' ' + y + ')' }}
      href={nodeHref(node)}
      target={embed ? '_top' : undefined}
      rel={isResource(node) ? 'noopener noreferrer' : undefined}
      className={
        'graph-name' +
        (isFocus ? ' is-focus' : '') +
        (lit ? ' is-lit' : '')
      }
      data-name-of={node.key}
      tabIndex={-1}
      onMouseEnter={() => onEnter(node.key)}
      onMouseLeave={() => onLeave(node.key)}
    >
      <text
        className={
          'graph-label' + (isFocus ? ' is-focus' : '') + (above ? ' is-above' : '')
        }
        textAnchor="middle"
        style={{ '--r': radius, '--more-lines': lines.length - 1 } as CSSProperties}
      >
        {lines.map((line, i) => (
          <tspan x="0" dy={i ? '1.25em' : '0'} key={i}>
            {line}
          </tspan>
        ))}
      </text>
    </a>
  );
});
