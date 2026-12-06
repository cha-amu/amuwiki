import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { config } from '../config';
import { layoutGraph, selectGraph, zoomCamera } from '../domain/graph';
import type { Camera, GraphNode, Position, WikiGraph } from '../domain/graph';
import { documentUrl, rebaseBlogUrl } from '../domain/navigation';
import { graphMessages } from '../domain/i18n';
import {
  compactLabelAnchor,
  compactNamesOverlap,
  planCompactLabels,
  splitTitle,
} from '../domain/labels';
import type { Language } from '../domain/i18n';
import { safeUrl } from '../domain/wiki';
import { Icon } from './Icons';
import { useSpacePan } from '../hooks/useSpacePan';
import { MapGraph } from './MapGraph';

type Props = {
  graph: WikiGraph;
  focus?: string;
  scope: 'local' | 'all';
  embed?: boolean;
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
const initialCamera: Camera = { x: 0, y: 0, zoom: 1 };
const isResource = (node: GraphNode) =>
  node.kind === 'post' || node.kind === 'asset';
const resourceHref = (node: GraphNode) => {
  const href = safeUrl(node.url || '', config.blogUrl);
  return href ? rebaseBlogUrl(href, config.blogUrl) : undefined;
};
const nodeHref = (node: GraphNode) =>
  isResource(node) ? resourceHref(node) : documentUrl(node.id, config.wikiUrl);

/**
 * The blog's small map beside a document, the small map of the whole wiki
 * beside its list, and the large map of its dialog.
 */
export function Graph(props: Props) {
  if (props.scope === 'local') return <SmallGraph {...props} />;
  if (props.compact) return <SmallWholeGraph {...props} />;
  return (
    <MapGraph
      graph={props.graph}
      focus={props.focus}
      embed={props.embed}
      lang={props.lang}
    />
  );
}

const frameOf = (size: { width: number; height: number }) => {
  // Small embeds reserve screen-space margins for readable labels and controls;
  // merely scaling the entire desktop drawing can clip a label at 190px wide.
  const drawingHeight = Math.max(40, size.height - 42);
  // Unconnected items sit beside or below the rest, whichever suits this frame;
  // a quarter step keeps small resizes from rearranging the map.
  const aspect = Math.max(
    0.25,
    Math.round((size.width / drawingHeight) * 4) / 4,
  );
  return { drawingHeight, aspect };
};

/**
 * The whole wiki in the small frame. While every name fits, it is the small
 * map as ever; a wiki too large for that is drawn as the large map draws it,
 * naming what there is room for.
 */
function SmallWholeGraph(props: Props) {
  const { graph, focus } = props;
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(() =>
    typeof window === 'undefined' || !window.innerWidth || !window.innerHeight
      ? { width: 500, height: 320 }
      : { width: window.innerWidth, height: window.innerHeight },
  );
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect;
      if (width && height)
        setSize((current) =>
          current.width === width && current.height === height
            ? current
            : { width, height },
        );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const fits = useMemo(() => {
    const selected = selectGraph(graph, 'all', focus);
    if (!selected.nodes.length) return true;
    const { drawingHeight, aspect } = frameOf(size);
    const layout = layoutGraph(selected, focus, aspect);
    return !compactNamesOverlap(
      selected.nodes,
      layout,
      planCompactLabels(
        selected.nodes,
        layout,
        size.width,
        drawingHeight,
        focus,
        selected.edges,
      ),
      size.width,
      drawingHeight,
    );
  }, [graph, focus, size]);
  return (
    <div className="graph-frame" ref={frame}>
      {fits ? (
        <SmallGraph {...props} />
      ) : (
        <MapGraph
          graph={graph}
          focus={focus}
          embed={props.embed}
          lang={props.lang}
          compact
        />
      )}
    </div>
  );
}

function SmallGraph({
  graph,
  focus,
  scope,
  embed = false,
  compact = false,
  lang = 'ko',
}: Props) {
  const messages = graphMessages[lang];
  const selected = useMemo(
    () => selectGraph(graph, scope, focus),
    [graph, scope, focus],
  );
  const hand = useSpacePan(embed);
  const container = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 500, height: 320 });
  const [camera, setCamera] = useState<Camera>(initialCamera);
  const [movedPositions, setMovedPositions] = useState<Map<string, Position>>(
    new Map(),
  );
  const [active, setActive] = useState<string | undefined>(focus);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const suppressAux = useRef(false);
  const helpId = useId();
  const instanceId = useId().replace(/:/gu, '');
  const small = frameOf(size);
  const drawingHeight = compact ? small.drawingHeight : size.height;
  const aspect = compact
    ? small.aspect
    : Math.max(0.25, Math.round((size.width / size.height) * 4) / 4);
  const layout = useMemo(
    () => layoutGraph(selected, focus, aspect),
    [selected, focus, aspect],
  );
  // Compact labels and the compact drawing scale are planned together, in
  // screen pixels under the initial camera (see domain/labels.ts).
  const compactPlan = useMemo(
    () =>
      compact
        ? planCompactLabels(
            selected.nodes,
            layout,
            size.width,
            drawingHeight,
            focus,
            selected.edges,
          )
        : null,
    [compact, drawingHeight, layout, selected, size.width, focus],
  );
  const fit = compactPlan
    ? compactPlan.fit
    : Math.min(
        Math.min(size.width / layout.width, size.height / layout.height) * 0.9,
        1.1,
      );
  const screenScale = fit * camera.zoom;
  const origin = {
    x: (size.width - layout.width * fit) / 2,
    y: (drawingHeight - layout.height * fit) / 2,
  };
  const transform = `translate(${camera.x} ${camera.y}) scale(${camera.zoom}) translate(${origin.x} ${origin.y}) scale(${fit})`;
  const position = (key: string) =>
    movedPositions.get(key) || layout.positions.get(key)!;
  const reset = () => {
    setCamera(initialCamera);
    setMovedPositions(new Map());
  };
  const zoom = (factor: number) =>
    setCamera((current) =>
      zoomCamera(current, factor, { x: size.width / 2, y: size.height / 2 }),
    );

  useEffect(() => {
    reset();
    setActive(focus);
  }, [layout, focus]);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect;
      if (width && height)
        setSize((current) =>
          current.width === width && current.height === height
            ? current
            : { width, height },
        );
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      drag.current = null;
    };
  }, []);
  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      // A small map never steals the document's ordinary vertical scroll.
      if (compact && !event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      setCamera((current) =>
        zoomCamera(
          current,
          Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.004),
          { x: event.clientX - rect.left, y: event.clientY - rect.top },
        ),
      );
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [compact, selected.nodes.length]);

  const startDrag = (event: PointerEvent<SVGSVGElement>) => {
    const middle = event.button === 1 && event.pointerType === 'mouse';
    if ((event.button !== 0 && !middle) || drag.current) return;
    const space =
      !middle && hand.heldRef.current && event.pointerType !== 'touch';
    const target = event.target as Element;
    const node =
      middle || space
        ? undefined
        : target.closest('[data-node-key]')?.getAttribute('data-node-key') ||
          undefined;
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
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    if (
      !current.moved &&
      Math.hypot(
        event.clientX - current.start.x,
        event.clientY - current.start.y,
      ) < 5
    )
      return;
    current.moved = true;
    const dx = event.clientX - current.last.x;
    const dy = event.clientY - current.last.y;
    current.last = { x: event.clientX, y: event.clientY };
    if (current.node) {
      const key = current.node;
      setMovedPositions((previous) => {
        const next = new Map(previous);
        const point = previous.get(key) || layout.positions.get(key)!;
        next.set(key, {
          x: point.x + dx / (fit * camera.zoom),
          y: point.y + dy / (fit * camera.zoom),
        });
        return next;
      });
    } else
      setCamera((previous) => ({
        ...previous,
        x: previous.x + dx,
        y: previous.y + dy,
      }));
  };
  const endDrag = (event: PointerEvent<SVGSVGElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    if (drag.current.middle) suppressAux.current = drag.current.moved;
    else suppressClick.current = drag.current.moved || drag.current.space;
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
        const point = position(key);
        setMovedPositions((previous) =>
          new Map(previous).set(key, {
            x: point.x + offset[0] / fit,
            y: point.y + offset[1] / fit,
          }),
        );
      } else
        setCamera((current) => ({
          ...current,
          x: current.x + offset[0],
          y: current.y + offset[1],
        }));
    } else if (['+', '=', '-', '0', 'Home'].includes(event.key)) {
      event.preventDefault();
      if (event.key === '0' || event.key === 'Home') reset();
      else zoom(event.key === '-' ? 1 / 1.25 : 1.25);
    }
  };
  const missingFocus =
    !!focus &&
    !graph.nodes.some((node) => node.key === focus);

  return (
    <div className={`graph ${compact ? 'graph--compact' : ''}`} ref={container}>
      {!selected.nodes.length ? (
        <div className="graph-empty" role="status">
          <Icon name="map" size={28} />
          <span>
            {missingFocus
              ? messages.missingFocus
              : scope === 'local' && !focus && graph.nodes.length
                ? messages.selectDocument
                : messages.empty}
          </span>
        </div>
      ) : (
        <>
          <p className="sr-only" id={helpId}>
            {messages.help}
          </p>
          <svg
            ref={svg}
            className={'graph-canvas' + (hand.held ? ' is-hand' : '')}
            viewBox={`0 0 ${size.width} ${size.height}`}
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
            onLostPointerCapture={() => {
              drag.current = null;
            }}
            onKeyDown={keyDown}
            onClickCapture={(event) => {
              if (suppressClick.current) {
                event.preventDefault();
                event.stopPropagation();
                suppressClick.current = false;
              }
            }}
          >
            <defs>
              {/* Arrowheads follow their line: grey, or ink when the line is active. */}
              {[
                ['arrow', '#848484'],
                ['arrow-active', '#1f1f1f'],
              ].map(([name, color]) => (
                <marker
                  key={name}
                  id={`${instanceId}-${name}`}
                  viewBox="0 0 8 8"
                  refX="17"
                  refY="4"
                  markerWidth="5"
                  markerHeight="5"
                  orient="auto-start-reverse"
                >
                  <path d="M1 1 7 4 1 7" fill="none" stroke={color} />
                </marker>
              ))}
            </defs>
            <g data-camera="true" transform={transform}>
              <g className="graph-edges" aria-hidden="true">
                {selected.edges.map((edge) => {
                  const a = position(edge.source);
                  const b = position(edge.target);
                  const isActive =
                    edge.source === active || edge.target === active;
                  return (
                    <line
                      key={edge.key}
                      x1={a.x}
                      y1={a.y}
                      x2={b.x}
                      y2={b.y}
                      className={isActive ? 'is-active' : ''}
                      markerEnd={
                        edge.type === 'reference' || edge.type === 'related'
                          ? undefined
                          : `url(#${instanceId}-${isActive ? 'arrow-active' : 'arrow'})`
                      }
                    />
                  );
                })}
              </g>
              {selected.nodes.map((node, index) => {
                const point = position(node.key);
                const isFocus = node.key === focus;
                const selectedNode = node.key === active;
                const narrow = size.width < 560;
                const compactLabel = compactPlan?.labels.get(node.key);
                const titleCharacters = Array.from(node.title);
                const titleLimit = narrow ? 18 : 20;
                const visibleTitle =
                  titleCharacters.length > titleLimit
                    ? `${titleCharacters.slice(0, titleLimit - 1).join('')}…`
                    : node.title;
                // Two-line names break at a space; a name without one keeps the 9-character cut.
                const labelLines = compactLabel
                  ? compactLabel.lines
                  : narrow && Array.from(visibleTitle).length > 9
                    ? (splitTitle(visibleTitle, 12) ?? [
                        visibleTitle.slice(0, 9),
                        visibleTitle.slice(9),
                      ])
                    : [visibleTitle];
                const fontSize = compact
                  ? (isFocus ? 11 : 10) / screenScale
                  : Math.max(isFocus ? 21 : 19, 11 / screenScale);
                // A small map's name sits below its dot, or where no line runs
                // through it (see settleCompactLabels).
                const labelAt = compactLabel
                  ? compactLabelAnchor(compactLabel, screenScale, isFocus ? 11 : 10)
                  : { x: 0, y: 35, anchor: 'middle' as const };
                const labelVisible =
                  selected.nodes.length <= 30 ||
                  fit * camera.zoom >= 0.65 ||
                  isFocus ||
                  selectedNode;
                return (
                  <g
                    key={node.key}
                    transform={`translate(${point.x} ${point.y})`}
                  >
                    <a
                      href={nodeHref(node)}
                      target={embed ? '_top' : undefined}
                      rel={isResource(node) ? 'noopener noreferrer' : undefined}
                      data-node-key={node.key}
                      data-node-index={index}
                      data-kind={node.kind}
                      className={`graph-node ${isFocus ? 'is-focus' : ''} ${selectedNode ? 'is-selected' : ''}`}
                      aria-label={`${node.title} · ${messages.kindLabels[node.kind]}`}
                      tabIndex={0}
                      onFocus={() => setActive(node.key)}
                      onMouseEnter={() => setActive(node.key)}
                    >
                      <title>{`${node.title} · ${messages.kindLabels[node.kind]}`}</title>
                      <circle
                        className="graph-node-hit"
                        r={Math.max(24, 14 / screenScale)}
                      />
                      {isResource(node) ? (
                        <rect
                          className="graph-node-shape"
                          x="-11"
                          y="-11"
                          width="22"
                          height="22"
                          rx={node.kind === 'post' ? 7 : 3}
                        />
                      ) : (
                        <circle
                          className="graph-node-shape"
                          r={isFocus ? 12 : 9}
                        />
                      )}
                      {labelVisible && (
                        <text
                          y={labelAt.y}
                          textAnchor={labelAt.anchor}
                          data-place={compactLabel?.place}
                          style={{
                            fontSize,
                            ...(compact ? { strokeWidth: 2 / screenScale } : {}),
                          }}
                          className={
                            isFocus ? 'graph-label is-focus' : 'graph-label'
                          }
                        >
                          {labelLines.map((line, lineIndex) => (
                            <tspan
                              x={labelAt.x}
                              dy={lineIndex ? '1.25em' : '0'}
                              key={lineIndex}
                            >
                              {line}
                            </tspan>
                          ))}
                        </text>
                      )}
                    </a>
                  </g>
                );
              })}
            </g>
          </svg>
          <div className="graph-controls" aria-label={messages.controls}>
            <button
              type="button"
              aria-label={messages.zoomOut}
              title={messages.zoomOutTitle}
              onClick={() => zoom(1 / 1.25)}
              disabled={camera.zoom <= 0.2}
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
              disabled={camera.zoom >= 6}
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
