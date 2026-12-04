import { describe, expect, it } from 'vitest';
import fixture from './fixtures/public-wiki.json' with { type: 'json' };
import { buildGraph, layoutGraph, selectGraph } from '../src/domain/graph';
import {
  compactLabelBox,
  LABEL_LINE_HEIGHT,
  MAP_MIN_LABEL_PX,
  mapLabelLines,
  mapNameBox,
  mapNodeShape,
  planCompactLabels,
  placeMapLabels,
  settleCompactLabels,
  splitTitle,
  textWidthEm,
  visibleMapLabels,
} from '../src/domain/labels';
import type { MapLabelItem, NamePlace } from '../src/domain/labels';
import type { PublicWikiIndex } from '../src/domain/wiki';

// The published wiki: long titles that share words, two of them on the bottom row.
const published = (): PublicWikiIndex => {
  const value = structuredClone(fixture) as unknown as PublicWikiIndex;
  const template = value.documents[0];
  const docs: Array<[string, string, string, Array<[string, string]>]> = [
    ['amuwiki', '아무위키', 'project', [['amuwiki-connection-map', 'uses'], ['cha-amu-github-io', 'related'], ['channel-visual-system', 'uses']]],
    ['amuwiki-connection-map', '아무위키 연결 지도', 'concept', [['amuwiki', 'related'], ['channel-visual-system', 'uses']]],
    ['cha-amu-github-io', '채아무 블로그', 'project', [['amuwiki', 'uses'], ['channel-visual-system', 'uses']]],
    ['channel-visual-system', '채아무 블로그 디자인', 'concept', [['cha-amu-github-io', 'supports']]],
  ];
  value.documents = docs.map(([id, title, kind, links]) => ({
    ...structuredClone(template),
    id,
    title,
    kind: kind as typeof template.kind,
    links: links.map(([target, type]) => ({
      target,
      type: type as (typeof template.links)[number]['type'],
    })),
  }));
  value.resources = [];
  return value;
};

describe('splitTitle', () => {
  it('breaks at the space that balances the lines, preferring the later one on a tie', () => {
    expect(splitTitle('아무위키 연결 지도', 8)).toEqual(['아무위키', '연결 지도']);
    expect(splitTitle('채아무 블로그 디자인', 8)).toEqual(['채아무 블로그', '디자인']);
  });
  it('declines names without a space or with a line that is still too long', () => {
    expect(splitTitle('물건쌓는겜물리구현', 8)).toBeNull();
    expect(splitTitle('아무위키 연결 지도', 4)).toBeNull();
  });
});

describe('planCompactLabels', () => {
  // The blog sidebar map is 198×240; the bottom 42px hold the zoom controls.
  for (const [scope, focus, unconnected] of [
    ['local', 'doc:amuwiki', false],
    ['all', undefined, false],
    ['all', undefined, true],
  ] as const) {
    it(`keeps every published ${scope} name whole within the 198px sidebar frame${unconnected ? ', with a document that has no links' : ''}`, () => {
      const value = published();
      if (unconnected)
        value.documents.push({
          ...structuredClone(value.documents[0]),
          id: 'proof-and-confirmation',
          title: '증명과 입증',
          kind: 'concept',
          links: [],
        });
      const selected = selectGraph(buildGraph(value), scope, focus);
      const layout = layoutGraph(selected, focus, 1);
      const plan = planCompactLabels(selected.nodes, layout, 198, 198);
      const originY = (198 - layout.height * plan.fit) / 2;
      const offset = Math.max(35 * plan.fit, 18);
      for (const node of selected.nodes) {
        const label = plan.labels.get(node.key)!;
        expect(label.lines.join(' ')).toBe(node.title);
        expect(label.lines.length).toBeLessThanOrEqual(2);
        const y = originY + layout.positions.get(node.key)!.y * plan.fit;
        const bottom =
          y + offset + 4 + (label.lines.length - 1) * LABEL_LINE_HEIGHT;
        expect(bottom).toBeLessThanOrEqual(198 - 4);
      }
    });
  }
});

describe('settleCompactLabels', () => {
  // Drawing units are a quarter of a pixel and the drawing starts at the frame's
  // corner: an item at (x, y) in pixels is at (4x, 4y) in the layout.
  const fit = 0.25;
  const doc = (id: string, title: string) => ({
    key: 'doc:' + id,
    id,
    title,
    kind: 'concept' as const,
  });
  const frame = (places: Record<string, [number, number]>) => ({
    positions: new Map(
      Object.entries(places).map(([id, [x, y]]) => ['doc:' + id, { x: x / fit, y: y / fit }]),
    ),
    width: 196 / fit,
    height: 200 / fit,
  });
  const nodes = [
    doc('design', '채아무 블로그 디자인'),
    doc('tunnel', '터널링'),
    doc('proof', '증명과 입증'),
  ];
  const planned = () => ({
    fit,
    needsRoomBelow: false,
    labels: new Map([
      ['doc:design', { lines: ['채아무 블로그 …'], shift: 0 }],
      ['doc:tunnel', { lines: ['터널링'], shift: 0 }],
      ['doc:proof', { lines: ['증명과', '입증'], shift: 0 }],
    ]),
  });
  // The name below a dot, as drawn: 10px glyphs on a baseline 18px below it.
  const nameBox = (x: number, y: number, text: string, shift: number) => {
    const half = (textWidthEm(text) * 10 * 0.92) / 2;
    return { left: x + shift - half, right: x + shift + half, top: y + 9.5, bottom: y + 21 };
  };
  it('moves a name off the dot it touches, and leaves the other names', () => {
    // The tunnel dot sits under the left end of the design name.
    const layout = frame({ design: [100, 100], tunnel: [73, 120], proof: [170, 95] });
    const settled = settleCompactLabels(nodes, layout, 196, 200, planned());
    const label = settled.labels.get('doc:design')!;
    expect(label.lines).toEqual(['채아무 블로그 …']);
    expect(label.shift).toBeGreaterThan(0);
    const box = nameBox(100, 100, label.lines[0], label.shift);
    expect(box.left).toBeGreaterThan(73 + 2.5);
    expect(settled.labels.get('doc:tunnel')).toEqual(planned().labels.get('doc:tunnel'));
    expect(settled.labels.get('doc:proof')).toEqual(planned().labels.get('doc:proof'));
  });
  it('shortens a name that no shift can clear, as names in tight spots are', () => {
    // The proof name leaves too little room beside the tunnel dot.
    const layout = frame({ design: [100, 100], tunnel: [73, 120], proof: [140, 95] });
    const label = settleCompactLabels(nodes, layout, 196, 200, planned()).labels.get(
      'doc:design',
    )!;
    expect(label.lines).toHaveLength(1);
    expect(label.lines[0].endsWith('…')).toBe(true);
    expect(Array.from(label.lines[0]).length).toBeLessThan(
      Array.from('채아무 블로그 …').length,
    );
    const box = nameBox(100, 100, label.lines[0], label.shift);
    expect(box.left).toBeGreaterThan(73 + 2.5);
    // Clear of the proof name, two lines wide as its first line.
    expect(box.right).toBeLessThan(140 - (textWidthEm('증명과') * 10 * 0.92) / 2);
  });
  it('moves a name a line runs through to the first place by its dot clear of lines', () => {
    // Three items in a column, linked top to middle to bottom.
    const column = [doc('top', '터널링'), doc('middle', '공든탑'), doc('bottom', '물건쌓는겜')];
    const layout = frame({ top: [100, 40], middle: [100, 100], bottom: [100, 160] });
    const plan = {
      fit,
      needsRoomBelow: false,
      labels: new Map(column.map((node) => [node.key, { lines: [node.title], shift: 0 }])),
    };
    const edges = [
      { source: 'doc:top', target: 'doc:middle' },
      { source: 'doc:middle', target: 'doc:bottom' },
    ];
    const labels = settleCompactLabels(column, layout, 196, 200, plan, undefined, edges).labels;
    // The top name goes above its dot, where no line is; the middle one has
    // lines above and below and goes beside it; the bottom one stays below.
    expect(labels.get('doc:top')).toEqual({ lines: ['터널링'], shift: 0, place: 'above' });
    expect(['right', 'left']).toContain(labels.get('doc:middle')!.place);
    expect(labels.get('doc:bottom')).toEqual({ lines: ['물건쌓는겜'], shift: 0 });
    for (const node of column) {
      const [x, y] = [100, { top: 40, middle: 100, bottom: 160 }[node.id]!];
      const box = compactLabelBox(x, y, labels.get(node.key)!, fit);
      // Clear of the column of lines, and beside its own dot.
      expect(box.left > 100 || box.right < 100 || box.bottom < 40 || box.top > 160).toBe(true);
      expect(Math.max(box.left - x, x - box.right, box.top - y, y - box.bottom)).toBeLessThan(14);
    }
  });
  it('keeps the letters beside a dot as far from it as the letters below it, as seen', () => {
    // OmuDaye's letters, measured in the browser: tops 0.66em above the
    // baseline, the first letter 0.02em after the start, the last 0.1em
    // before the end; the box reaches 0.85em above the baseline.
    const label = (place?: 'right' | 'left') => ({ lines: ['공든탑'], shift: 0, place });
    for (const fit of [0.25, 0.6]) {
      const below = compactLabelBox(0, 0, label(), fit).top + 0.19 * 10;
      expect(compactLabelBox(0, 0, label('right'), fit).left + 0.02 * 10).toBeCloseTo(below, 5);
      expect(-(compactLabelBox(0, 0, label('left'), fit).right - 0.1 * 10)).toBeCloseTo(below, 5);
    }
  });
});


describe('names on the large map', () => {
  it('keeps a short name on one line and balances a long one on two', () => {
    expect(mapLabelLines('채아무 블로그 디자인')).toEqual(['채아무 블로그 디자인']);
    expect(mapLabelLines('아무위키 문서 작성 기준')).toEqual([
      '아무위키 문서',
      '작성 기준',
    ]);
    expect(mapLabelLines('스트레이트 어헤드와 포즈 투 포즈')).toEqual([
      '스트레이트 어헤드와',
      '포즈 투 포즈',
    ]);
  });
  it('never breaks a name inside brackets', () => {
    expect(mapLabelLines('터널링 (물리 엔진)')).toEqual(['터널링 (물리 엔진)']);
    expect(mapLabelLines('앰비언트 오클루전 (화면 공간)')).toEqual([
      '앰비언트 오클루전',
      '(화면 공간)',
    ]);
  });
  it('cuts a long name that has no space to break at', () => {
    expect(mapLabelLines('가나다라마바사아자차카타파하가나다라마바사아')).toEqual([
      '가나다라마바사아자차카타파하가나다라마…',
    ]);
    expect(mapLabelLines('가나다라마바사아자차카타파하')).toEqual([
      '가나다라마바사아자차카타파하',
    ]);
  });
  it('measures Hangul wider than Latin letters and a space narrowest', () => {
    expect(textWidthEm('가')).toBeGreaterThan(textWidthEm('a'));
    expect(textWidthEm('W')).toBeGreaterThan(textWidthEm('i'));
    expect(textWidthEm(' ')).toBeLessThan(textWidthEm('i'));
    expect(textWidthEm('드롭다운')).toBeCloseTo(4 * textWidthEm('가'));
  });
  it('draws a more connected item with a larger dot', () => {
    const radius = (degree: number) => mapNodeShape('가', degree, false, 1).radius;
    expect(radius(8)).toBeGreaterThan(radius(2));
    expect(radius(2)).toBeGreaterThan(radius(0));
    expect(mapNodeShape('가', 2, true, 1).radius).toBeGreaterThan(radius(2));
  });
  it('keeps names readable and dots visible in a far view', () => {
    const near = mapNodeShape('드롭다운', 3, false, 1);
    const far = mapNodeShape('드롭다운', 3, false, 0.1);
    // On screen: the name never below the smallest size, the dot shrinking
    // less than the drawing does.
    expect(far.font * 0.1).toBeCloseTo(MAP_MIN_LABEL_PX);
    expect(near.font).toBe(19);
    expect(far.radius * 0.1).toBeGreaterThan(near.radius * 0.1);
    expect(far.radius * 0.1).toBeLessThan(near.radius);
    // The name stays below the dot, clear of it.
    expect(far.top).toBeGreaterThan(far.radius);
    expect(near.top).toBeGreaterThan(near.radius);
  });

  const at = (key: string, x: number, y: number, extra: Partial<MapLabelItem> = {}) => ({
    key,
    x,
    y,
    shape: mapNodeShape('드롭다운', 1, false, 1),
    ...extra,
  });
  /** The other items whose dots the name of `key` covers, at 100%. */
  const dotsUnder = (
    items: readonly MapLabelItem[],
    key: string,
    place: NamePlace,
  ) => {
    const item = items.find((other) => other.key === key)!;
    const box = mapNameBox(item.shape, place);
    const left = item.x + box.left;
    const right = item.x + box.right;
    const top = item.y + box.top;
    const bottom = item.y + box.bottom;
    return items
      .filter(
        (other) =>
          other.key !== key &&
          other.x + other.shape.radius > left &&
          other.x - other.shape.radius < right &&
          other.y + other.shape.radius > top &&
          other.y - other.shape.radius < bottom,
      )
      .map((other) => other.key);
  };
  it('shows the more important of two names that would overlap', () => {
    const items = [at('a', 0, 0), at('b', 40, 4), at('c', 400, 0)];
    // The less important one moves above its dot, where it is clear.
    expect([...visibleMapLabels(items, 1)]).toEqual([
      ['a', 'below'],
      ['b', 'above'],
      ['c', 'below'],
    ]);
    expect(visibleMapLabels([items[1], items[0], items[2]], 1).get('b')).toBe(
      'below',
    );
    // With no room on either side it is not shown.
    const crowd = [at('a', 0, 0), at('d', 40, -40), at('b', 40, 4)];
    expect(visibleMapLabels(crowd, 1).has('b')).toBe(false);
  });
  it('hides a name that would cover another item\'s dot', () => {
    // b sits where a's name would be drawn.
    const items = [at('a', 0, 0), at('b', 20, 30)];
    expect(visibleMapLabels(items, 1).get('a')).toBe('above');
    // ... and c where it would be drawn above.
    expect(
      visibleMapLabels([...items, at('c', -20, -30)], 1).has('a'),
    ).toBe(false);
  });
  it('always shows a forced name: the current item and the one pointed at', () => {
    const crowd = [at('b', 20, 30), at('c', -20, -30)];
    expect(visibleMapLabels([at('a', 0, 0), ...crowd], 1).has('a')).toBe(false);
    // Below and above are taken: it goes beside the dot, where nothing is.
    for (const items of [
      [at('a', 0, 0, { forced: true }), ...crowd],
      [at('a', 0, 0, { forced: true }), ...crowd, at('d', 0, 32)],
    ]) {
      const placed = placeMapLabels(items, 1);
      const place = placed.names.get('a')!;
      expect(['below', 'above']).not.toContain(place);
      expect(placed.plated.size).toBe(0);
      expect(dotsUnder(items, 'a', place)).toEqual([]);
    }
  });
  it('keeps a forced name off the lines of other items when it can', () => {
    const items = [at('a', 0, 0, { forced: true }), at('p', -60, 30), at('q', 60, 30)];
    // A line from p to q runs where the name would sit below its dot.
    expect(placeMapLabels(items, 1).names.get('a')).toBe('below');
    const placed = placeMapLabels(items, 1, false, [-60, 30, 60, 30]);
    expect(placed.names.get('a')).toBe('above');
    expect(placed.plated.size).toBe(0);
  });
  it('moves any name off a line that runs through it, its own item\'s lines as well', () => {
    // Three items in a column, linked top to middle to bottom.
    const items = [at('top', 0, 0), at('middle', 0, 100), at('bottom', 0, 200)];
    const lines = [0, 0, 0, 100, 0, 100, 0, 200];
    expect(placeMapLabels(items, 1).names.get('middle')).toBe('below');
    const names = placeMapLabels(items, 1, false, lines).names;
    for (const item of items) {
      const box = mapNameBox(item.shape, names.get(item.key)!);
      // Off the column of lines: beside its dot, or past either end.
      expect(
        box.left > 0 || box.right < 0 || item.y + box.bottom < 0 || item.y + box.top > 200,
      ).toBe(true);
    }
    expect(['right', 'left']).toContain(names.get('middle'));
    expect(names.get('bottom')).toBe('below');
  });
  // Dots in each of the eight places around a forced item's dot.
  const ring = (distance: number, extra: Partial<MapLabelItem> = {}) => [
    at('a', 0, 0, { forced: true, ...extra }),
    ...[
      [0, 1],
      [0, -1],
      [1, 0],
      [-1, 0],
      [1, 0.45],
      [-1, 0.45],
      [1, -0.45],
      [-1, -0.45],
    ].map(([x, y], i) => at('r' + i, x * distance, y * distance * 1.4)),
  ];
  it('puts a forced name with nowhere clear on a plate, sparing linked dots', () => {
    const items = ring(30);
    const placed = placeMapLabels(items, 1);
    expect(placed.names.has('a')).toBe(true);
    expect(placed.plated.has('a')).toBe(true);
    // The dots it lies on are named to recede behind it.
    const under = dotsUnder(items, 'a', placed.names.get('a')!);
    expect(under.length).toBeGreaterThan(0);
    for (const key of under) expect(placed.under.has(key)).toBe(true);
  });
  it('covers other dots rather than a linked one', () => {
    // One dot below the item, two in each other place.
    const around = (links?: string[]) => [
      at('a', 0, 0, { forced: true, links }),
      at('r0', 0, 36),
      ...[
        [-15, -30],
        [15, -30],
        [30, 0],
        [60, 0],
        [-30, 0],
        [-60, 0],
        [50, 20],
        [-50, 20],
        [50, -20],
        [-50, -20],
      ].map(([x, y], i) => at('u' + i, x, y)),
    ];
    expect(placeMapLabels(around(), 1).names.get('a')).toBe('below');
    // When r0 is an item it links to, its dot stays in view.
    const items = around(['r0']);
    const placed = placeMapLabels(items, 1);
    expect(placed.names.get('a')).not.toBe('below');
    expect(placed.under.has('r0')).toBe(false);
    expect(dotsUnder(items, 'a', placed.names.get('a')!)).not.toContain('r0');
  });
  it('keeps a forced name beside its dot among linked dots, which stay above its plate', () => {
    const keys = Array.from({ length: 8 }, (_, i) => 'r' + i);
    const items = ring(30, { links: keys });
    const placed = placeMapLabels(items, 1);
    const place = placed.names.get('a')!;
    // Every place beside the dot holds linked dots: the name takes one of
    // them, on a plate, and those dots are drawn above it, none receding.
    const beside = dotsUnder(items, 'a', place);
    expect(beside.length).toBeGreaterThan(0);
    expect(placed.plated.has('a')).toBe(true);
    for (const key of beside) expect(placed.over.has(key)).toBe(true);
    expect(placed.under.size).toBe(0);
  });
  it('keeps the letters as far from the dot beside it and at a slant as below it, as seen', () => {
    // OmuDaye's letters, measured in the browser: tops 0.66em above the
    // baseline, bottoms 0.06em below it, the first letter 0.02em after the
    // start and the last 0.1em before the end.
    const places: NamePlace[] = [
      'below',
      'above',
      'right',
      'left',
      'below-right',
      'below-left',
      'above-right',
      'above-left',
    ];
    for (const [title, degree, focus, scale] of [
      ['공든탑', 1, false, 1],
      ['아무위키 문서 작성 기준', 6, true, 1],
      ['드롭다운', 3, false, 0.15],
    ] as const) {
      const shape = mapNodeShape(title, degree, focus, scale);
      const gap = (place: NamePlace) => {
        const box = mapNameBox(shape, place);
        const first = box.top + 0.85 * shape.font;
        const last = first + (shape.lines.length - 1) * 1.25 * shape.font;
        const top = first - 0.66 * shape.font;
        const bottom = last + 0.06 * shape.font;
        const left = place.endsWith('right') ? box.left + 0.02 * shape.font : box.left;
        const right = place.endsWith('left') ? box.right - 0.1 * shape.font : box.right;
        const dx = Math.max(left, 0, -right);
        const dy = Math.max(top, 0, -bottom);
        return (Math.hypot(dx, dy) - shape.radius) * scale;
      };
      const below = gap('below');
      // Above, the box leaves 0.05em more room under the letters than over them.
      expect(Math.abs(gap('above') - below)).toBeLessThan(0.06 * shape.font * scale);
      for (const place of places.slice(2)) expect(gap(place)).toBeCloseTo(below, 5);
    }
  });
  it('puts a name on the side the layout gave it room on', () => {
    expect(visibleMapLabels([at('a', 0, 0, { above: true })], 1).get('a')).toBe(
      'above',
    );
    // ... unless only the other side is free.
    expect(
      visibleMapLabels(
        [at('a', 0, 0, { above: true }), at('c', -20, -30)],
        1,
      ).get('a'),
    ).toBe('below');
  });
  it('shows more names as the drawing is zoomed in', () => {
    // A grid of items 80 apart: far away their names cannot all be shown.
    const grid = (scale: number) =>
      Array.from({ length: 25 }, (_, i) => ({
        key: 'n' + i,
        x: (i % 5) * 80,
        y: Math.floor(i / 5) * 80,
        shape: mapNodeShape('드롭다운', 1, false, scale),
      }));
    const count = (scale: number) => visibleMapLabels(grid(scale), scale).size;
    expect(count(0.15)).toBeLessThan(count(0.3));
    expect(count(0.3)).toBeLessThan(count(0.8));
    expect(count(0.8)).toBe(25);
  });
  it('draws only named items when asked, each clear of the others', () => {
    const scale = 0.05;
    const items = Array.from({ length: 100 }, (_, i) => ({
      key: 'n' + i,
      x: (i % 10) * 120,
      y: Math.floor(i / 10) * 120,
      shape: mapNodeShape('드롭다운', 1, false, scale),
    }));
    // Every dot in the way: hardly any name has room among a hundred dots 6px apart.
    const among = visibleMapLabels(items, scale);
    // Only named items drawn: names take the room the other dots leave.
    const alone = visibleMapLabels(items, scale, true);
    expect(alone.size).toBeGreaterThan(among.size);
    expect(alone.size).toBeLessThan(100);
    expect(alone.has('n0')).toBe(true);
  });
});
