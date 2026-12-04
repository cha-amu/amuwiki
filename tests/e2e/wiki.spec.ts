import { test, expect } from '@playwright/test';
import type { FrameLocator, Page } from '@playwright/test';
import { loadEnv } from 'vite';
import fixture from '../fixtures/public-wiki.json' with { type: 'json' };
import { resolveConfig } from '../../src/domain/config';
import { documentUrl, embedUrl } from '../../src/domain/navigation';

const base = 'http://127.0.0.1:4186/amuwiki/';
const { wikiUrl } = resolveConfig(
  {
    ...loadEnv('production', process.cwd(), 'VITE_'),
    ...process.env,
    BASE_URL: '/amuwiki/',
  },
  base,
);
const documentId = fixture.documents[0].id;
const focus = `doc:${documentId}`;
const fixtureRoute = async (page: Page) =>
  page.route('**/wiki-index.json', (route) => route.fulfill({ json: fixture }));
// The parent repository owns the blog UI. This sentinel only verifies the
// navigation destination, without depending on a live/deployed blog route.
const blogRoute = async (page: Page) => {
  const wiki = new URL(wikiUrl);
  await page.route(
    (url) => url.origin === wiki.origin && url.pathname === wiki.pathname,
    (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<main id="blog-wiki">Blog wiki destination</main>',
      }),
  );
};
const evidence = (name: string, project: string) =>
  `artifacts/browser/${project}-${name}.png`;

const parentOrigin = 'http://127.0.0.1:4187';
const resourceKeys = fixture.resources.map(
  (resource) => `${resource.kind}:${resource.id}`,
);
const parentUrl = (options: Record<string, string> = {}, keys?: string[]) => {
  const embed = new URL(embedUrl(undefined, 'all', base));
  for (const [key, value] of Object.entries({
    resources: 'parent',
    parentOrigin,
    ...options,
  }))
    embed.searchParams.set(key, value);
  const parent = new URL('/resources-parent', parentOrigin);
  parent.searchParams.set('embed', embed.href);
  if (keys !== undefined)
    parent.searchParams.set('keys', JSON.stringify(keys));
  return parent.href;
};
// Every link is one line; the lines of the item pointed at are drawn again in ink.
/**
 * How many lines a map draws, plain or lit: <line>s, and on the large map
 * also the subpaths of the one path that draws all lines without arrowheads.
 */
const lineCount = (scope: Page | FrameLocator, lit = false) =>
  scope
    .locator(lit ? '.graph-edges--lit' : '.graph-edges:not(.graph-edges--lit)')
    .evaluateAll((groups) =>
      groups.reduce(
        (count, group) =>
          count +
          group.querySelectorAll('line').length +
          [...group.querySelectorAll('path')].reduce(
            (n, path) => n + (path.getAttribute('d')?.match(/M/gu)?.length ?? 0),
            0,
          ),
        0,
      ),
    );
const sendResourceMessage = (page: Page, data: unknown) =>
  page.evaluate((message) => {
    document
      .querySelector('iframe')!
      .contentWindow!.postMessage(message, 'http://127.0.0.1:4186');
  }, data);

// Six connected nodes with long Korean titles reproduce the narrow blog panel.
const sixNodeFixture = () => {
  const value = structuredClone(fixture);
  value.documents = value.documents.slice(0, 4);
  value.documents[0].title = '물건쌓는겜 물리 구현';
  value.documents[0].links = value.documents
    .slice(1)
    .map((doc) => ({ target: `doc:${doc.id}`, type: 'related' }));
  for (const resource of value.resources) resource.documentIds = [documentId];
  return value;
};
const twoNodeFixture = () => {
  const value = structuredClone(fixture);
  value.documents = value.documents.slice(0, 2);
  value.documents[0].links = [
    { target: `doc:${value.documents[1].id}`, type: 'uses' },
  ];
  value.documents[1].links = [];
  value.resources = [];
  return value;
};

test('visitor routes redirect to the blog without fetching the public index', async ({
  page,
}) => {
  await blogRoute(page);
  const indexRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/wiki-index.json'))
      indexRequests.push(request.url());
  });
  await page.goto(base);
  await expect(page.locator('#blog-wiki')).toBeVisible();
  expect(page.url()).toBe(wikiUrl);
  const source = new URL(documentUrl(documentId, base, '작은-기록'));
  source.search = new URLSearchParams({
    view: 'graph',
    scope: 'all',
    focus,
    tag: '읽기',
    q: '두 단어',
    parentOrigin: 'https://untrusted.example',
  }).toString();
  await page.goto(source.href);
  await expect(page.locator('#blog-wiki')).toBeVisible();
  const destination = new URL(page.url());
  expect(destination.hash).toBe(
    new URL(documentUrl(documentId, wikiUrl, '작은-기록')).hash,
  );
  expect(Object.fromEntries(destination.searchParams)).toEqual({
    view: 'graph',
    scope: 'all',
    focus,
    tag: '읽기',
    q: '두 단어',
  });
  expect(indexRequests).toEqual([]);
});

test('an empty public graph and an unknown local focus are distinct', async ({
  page,
}) => {
  await page.route('**/wiki-index.json', (route) =>
    route.fulfill({ json: { ...fixture, documents: [], resources: [] } }),
  );
  await page.goto(embedUrl(undefined, 'all', base));
  await expect(page.getByText('아직 공개된 문서가 없어요.')).toBeVisible();
  await page.unroute('**/wiki-index.json');
  await fixtureRoute(page);
  await page.goto(embedUrl('doc:missing', 'local', base));
  await expect(page.getByText('이 항목을 찾을 수 없어요.')).toBeVisible();
  await expect(page.locator('.graph-node')).toHaveCount(0);
});

test('all-scope graph links target blog documents and canonical public resources', async ({
  page,
}) => {
  await fixtureRoute(page);
  await page.goto(embedUrl(undefined, 'all', base));
  await expect(page.locator('.graph-node')).toHaveCount(7);
  for (const resource of fixture.resources) {
    const node = page.locator(`.graph-node[data-kind="${resource.kind}"]`);
    await expect(node).toHaveAttribute('href', resource.url);
    await expect(node).toHaveAttribute('target', '_top');
  }
  for (const doc of fixture.documents) {
    const node = page.getByRole('link', { name: new RegExp(doc.title) });
    await expect(node).toHaveAttribute('href', documentUrl(doc.id, wikiUrl));
    await expect(node).toHaveAttribute('target', '_top');
  }
});

test('unpublished, failed fetch and invalid public index have different states', async ({
  page,
}) => {
  await page.route('**/wiki-index.json', (route) => route.fulfill({ status: 404 }));
  await page.goto(embedUrl(undefined, 'all', base));
  await expect(
    page.getByRole('heading', { name: '아직 공개본이 없어요.' }),
  ).toBeVisible();
  await page.unroute('**/wiki-index.json');
  await page.route('**/wiki-index.json', (route) => route.fulfill({ status: 503 }));
  await page.getByRole('button', { name: '다시 불러오기' }).click();
  await expect(
    page.getByRole('heading', { name: '문서를 불러오지 못했어요.' }),
  ).toBeVisible();
  await page.unroute('**/wiki-index.json');
  await page.route('**/wiki-index.json', (route) =>
    route.fulfill({
      json: { ...fixture, private: ['synthetic-forbidden'] },
    }),
  );
  await page.getByRole('button', { name: '다시 불러오기' }).click();
  await expect(
    page.getByRole('heading', { name: '공개본을 읽을 수 없어요.' }),
  ).toBeVisible();
  await expect(page.getByText('synthetic-forbidden')).toHaveCount(0);
  await expect(page.getByText('읽기에서 이어지는 생각')).toHaveCount(0);
});

test('graph click navigates and dragging a node or canvas never navigates', async ({
  page,
}, info) => {
  await blogRoute(page);
  await fixtureRoute(page);
  await page.goto(embedUrl(undefined, 'all', base));
  const canvas = page.getByRole('group', {
    name: '연결 지도',
    exact: true,
  });
  const node = page.locator('.graph-node').filter({
    has: page.locator('title', { hasText: '읽기에서 이어지는 생각' }),
  });
  await expect(node).toHaveCount(1);
  await expect(canvas).toBeVisible();
  const originalUrl = page.url();
  // The large map draws its dots apart from their links: the hit area is
  // centred on the dot.
  const shape = node.locator('.graph-node-hit');
  const bounds = await shape.boundingBox();
  expect(bounds).not.toBeNull();
  const before = await node.getAttribute('transform');
  await page.mouse.move(
    bounds!.x + bounds!.width / 2,
    bounds!.y + bounds!.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(bounds!.x + 70, bounds!.y + 35, { steps: 8 });
  await page.mouse.up();
  expect(page.url()).toBe(originalUrl);
  expect(await node.getAttribute('transform')).not.toBe(before);
  const cameraBefore = await page
    .locator('[data-camera]')
    .getAttribute('transform');
  const canvasBounds = await canvas.boundingBox();
  await page.mouse.move(
    canvasBounds!.x + canvasBounds!.width - 30,
    canvasBounds!.y + 50,
  );
  await page.mouse.down();
  await page.mouse.move(
    canvasBounds!.x + canvasBounds!.width - 95,
    canvasBounds!.y + 90,
    { steps: 8 },
  );
  await page.mouse.up();
  expect(page.url()).toBe(originalUrl);
  expect(
    await page.locator('[data-camera]').getAttribute('transform'),
  ).not.toBe(cameraBefore);
  await page
    .getByRole('button', { name: '지도 처음 위치', exact: true })
    .click();
  await page.getByRole('button', { name: '지도 확대', exact: true }).click();
  await expect(page.getByLabel('지도 배율')).toHaveText('125%');
  await canvas.focus();
  await page.keyboard.press('+');
  await expect(page.getByLabel('지도 배율')).toHaveText('156%');
  await page.keyboard.press('0');
  await page.screenshot({
    path: evidence('graph', info.project.name),
    fullPage: true,
  });
  // The name is a link of its own, drawn above the dots.
  const label = page.locator(`[data-name-of="${focus}"] .graph-label`);
  if (info.project.name === 'mobile') await label.tap();
  else await label.click();
  await expect(page.locator('#blog-wiki')).toBeVisible();
  expect(page.url()).toBe(documentUrl(documentId, wikiUrl));
});

test('embed is graph-only and its document links leave the iframe', async ({
  page,
}) => {
  await blogRoute(page);
  await fixtureRoute(page);
  const url = embedUrl(focus, 'local', base);
  await page.route('**/embed-parent', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<html lang="ko"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><iframe title="검수용 연결 지도" style="width:min(500px,95vw);height:400px" src="${url.replaceAll('&', '&amp;')}"></iframe></body></html>`,
    }),
  );
  await page.goto('http://127.0.0.1:4186/embed-parent');
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('.graph-node')).toHaveCount(4);
  await expect(frame.locator('.site-header')).toHaveCount(0);
  await expect(frame.locator('.document')).toHaveCount(0);
  const node = frame.locator('.graph-node').filter({
    has: page.locator('title', { hasText: '읽기에서 이어지는 생각' }),
  });
  await expect(node).toHaveAttribute('target', '_top');
  await node.locator('.graph-label').click();
  await expect(page.locator('#blog-wiki')).toBeVisible();
  expect(page.url()).toBe(documentUrl(documentId, wikiUrl));
  await expect(page.locator('iframe')).toHaveCount(0);
});

test('parent resources wait, time out to documents, and replace the complete allowlist on late messages', async ({
  page,
}) => {
  await fixtureRoute(page);
  const frozen = new Date('2026-10-07T00:00:00Z');
  await page.clock.install({ time: frozen });
  await page.clock.pauseAt(frozen);
  await page.goto(parentUrl());
  const frame = page.frameLocator('iframe');
  await expect(page.locator('#message')).toHaveText('amuwiki:ready');
  await expect(frame.getByText('문서를 불러오고 있어요.')).toBeVisible();
  await expect(frame.locator('.graph-node')).toHaveCount(0);
  await sendResourceMessage(page, {
    type: 'amuwiki:resources',
    keys: ['post:valid', 123],
  });
  await sendResourceMessage(page, { type: 'other', keys: resourceKeys });
  await page.clock.fastForward(3_999);
  await expect(frame.getByText('문서를 불러오고 있어요.')).toBeVisible();
  await page.clock.fastForward(1);
  await expect(frame.locator('.graph-node')).toHaveCount(5);
  await expect(
    frame.locator(
      '.graph-node[data-kind="post"], .graph-node[data-kind="asset"]',
    ),
  ).toHaveCount(0);
  await expect.poll(() => lineCount(frame)).toBe(4);
  // The finder lists what the map draws: open it on every item and leave it open.
  await frame.getByRole('combobox').focus();
  await frame.getByRole('combobox').press('ArrowDown');
  await expect(frame.getByRole('option')).toHaveCount(5);

  await sendResourceMessage(page, {
    type: 'amuwiki:resources',
    keys: [resourceKeys[0]],
  });
  await expect(frame.locator('.graph-node[data-kind="post"]')).toHaveCount(1);
  await expect(frame.locator('.graph-node[data-kind="asset"]')).toHaveCount(
    0,
  );
  await expect.poll(() => lineCount(frame)).toBe(5);
  await expect(frame.getByRole('option')).toHaveCount(6);
  await sendResourceMessage(page, { type: 'amuwiki:resources', keys: [''] });
  await expect(frame.locator('.graph-node[data-kind="post"]')).toHaveCount(1);

  await sendResourceMessage(page, {
    type: 'amuwiki:resources',
    keys: [resourceKeys[1]],
  });
  await expect(frame.locator('.graph-node[data-kind="post"]')).toHaveCount(0);
  await expect(frame.locator('.graph-node[data-kind="asset"]')).toHaveCount(
    1,
  );
  await expect.poll(() => lineCount(frame)).toBe(5);
  await expect(frame.getByRole('option')).toHaveCount(6);
  await sendResourceMessage(page, { type: 'amuwiki:resources', keys: [] });
  await expect(frame.locator('.graph-node')).toHaveCount(5);
  await expect.poll(() => lineCount(frame)).toBe(4);
  await expect(frame.getByRole('option')).toHaveCount(5);
});

test('an immediate parent response enables resources and rejected resource focus stays missing', async ({
  page,
}) => {
  await fixtureRoute(page);
  await page.goto(parentUrl({ focus: resourceKeys[0], lang: 'en' }, []));
  const frame = page.frameLocator('iframe');
  await expect(page.locator('#message')).toHaveText('amuwiki:ready');
  await expect(
    frame.getByText('This item could not be found.'),
  ).toBeVisible();
  await expect(frame.locator('.graph-node')).toHaveCount(0);
  await sendResourceMessage(page, {
    type: 'amuwiki:resources',
    keys: resourceKeys,
  });
  // The post's surroundings: its document and what that document links to.
  await expect(frame.locator('.graph-node')).toHaveCount(4);
  await expect(frame.locator('.graph-node.is-focus')).toHaveAttribute(
    'data-kind',
    'post',
  );
  await sendResourceMessage(page, { type: 'amuwiki:resources', keys: [] });
  await expect(
    frame.getByText('This item could not be found.'),
  ).toBeVisible();
  await page.goto(parentUrl({}, resourceKeys));
  await expect(
    page.frameLocator('iframe').locator('.graph-node'),
  ).toHaveCount(7);
});

test('an untrusted parent cannot release resources, and standalone embeds retain existing behavior', async ({
  page,
}) => {
  await fixtureRoute(page);
  const frozen = new Date('2026-10-07T00:00:00Z');
  await page.clock.install({ time: frozen });
  await page.clock.pauseAt(frozen);
  await page.goto(
    parentUrl({ parentOrigin: 'https://untrusted.example' }, resourceKeys),
  );
  const frame = page.frameLocator('iframe');
  await expect(frame.getByText('문서를 불러오고 있어요.')).toBeVisible();
  await sendResourceMessage(page, {
    type: 'amuwiki:resources',
    keys: resourceKeys,
  });
  await page.clock.fastForward(4_000);
  await expect(frame.locator('.graph-node')).toHaveCount(5);
  await expect(page.locator('#message')).toHaveText('대기');
  await page.goto(`${embedUrl(undefined, 'all', base)}&resources=parent`);
  await expect(page.locator('.graph-node')).toHaveCount(7);
});

for (const scope of ['local', 'all'] as const) {
  test(`198×240 ${scope} compact graph has readable labels of at most two lines and screen-sized hit targets`, async ({
    page,
  }, info) => {
    const value = sixNodeFixture();
    await blogRoute(page);
    await page.route('**/wiki-index.json', (route) =>
      route.fulfill({ json: value }),
    );
    await page.setViewportSize({ width: 198, height: 240 });
    await page.goto(`${embedUrl(focus, scope, base)}&compact=1`);
    await expect(page.locator('.graph-node')).toHaveCount(6);
    await expect(page.locator('.graph-canvas')).toHaveAttribute(
      'viewBox',
      '0 0 198 240',
    );
    await expect(page.getByRole('combobox')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    const labels = await page
      .locator('.graph-label')
      .evaluateAll((elements) =>
        elements.map((element) => {
          const label = element as SVGTextElement;
          const box = label.getBoundingClientRect();
          const matrix = label.getScreenCTM()!;
          return {
            text: label.textContent!,
            lines: label.children.length,
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height,
            fontSize:
              parseFloat(getComputedStyle(label).fontSize) *
              Math.hypot(matrix.a, matrix.b),
          };
        }),
      );
    for (const [i, label] of labels.entries()) {
      // Names are shortened only where they would leave the frame or collide.
      expect(Array.from(label.text).length).toBeLessThanOrEqual(17);
      expect(label.lines).toBeLessThanOrEqual(2);
      expect(label.fontSize).toBeGreaterThanOrEqual(9.99);
      expect(label.fontSize).toBeLessThanOrEqual(11.01);
      expect(label.x).toBeGreaterThanOrEqual(0);
      expect(label.x + label.width).toBeLessThanOrEqual(198);
      expect(label.y).toBeGreaterThanOrEqual(0);
      expect(label.y + label.height).toBeLessThanOrEqual(198);
      for (const other of labels.slice(i + 1)) {
        const overlapWidth =
          Math.min(label.x + label.width, other.x + other.width) -
          Math.max(label.x, other.x);
        const overlapHeight =
          Math.min(label.y + label.height, other.y + other.height) -
          Math.max(label.y, other.y);
        expect(
          overlapWidth <= 0 || overlapHeight <= 0,
          `${label.text} overlaps ${other.text}`,
        ).toBe(true);
      }
    }
    await page.screenshot({
      path: evidence(`embed-198px-${scope}`, info.project.name),
      scale: 'css',
    });
    for (const zoom of ['100%', '80%', '100%']) {
      await expect(page.getByLabel('지도 배율')).toHaveText(zoom);
      for (const hit of await page.locator('.graph-node-hit').all()) {
        const box = await hit.boundingBox();
        expect(box!.width).toBeGreaterThanOrEqual(27.99);
        expect(box!.height).toBeGreaterThanOrEqual(27.99);
      }
      if (zoom === '80%')
        await page
          .getByRole('button', { name: '지도 처음 위치', exact: true })
          .click();
      else
        await page
          .getByRole('button', { name: '지도 축소', exact: true })
          .click();
    }
    await page
      .getByRole('button', { name: '지도 처음 위치', exact: true })
      .click();
    const focused = page.getByRole('link', {
      name: `${value.documents[0].title} · 개념`,
      exact: true,
    });
    await expect(focused.locator('title')).toHaveText(
      `${value.documents[0].title} · 개념`,
    );
    if (info.project.name === 'mobile')
      await focused.locator('.graph-label').tap();
    else await focused.locator('.graph-label').click();
    await expect(page.locator('#blog-wiki')).toBeVisible();
    expect(page.url()).toBe(documentUrl(documentId, wikiUrl));
  });
}

test('341×240 two-node compact graph keeps every label above the map controls', async ({
  page,
}, info) => {
  // A phone-width map with few nodes reaches the largest compact scale, where
  // the label offset grows with the drawing and once slid under the controls.
  const value = twoNodeFixture();
  await blogRoute(page);
  await page.route('**/wiki-index.json', (route) =>
    route.fulfill({ json: value }),
  );
  await page.setViewportSize({ width: 341, height: 240 });
  await page.goto(`${embedUrl(focus, 'local', base)}&compact=1`);
  await expect(page.locator('.graph-node')).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  const controls = (await page.locator('.graph-controls').boundingBox())!;
  for (const label of await page.locator('.graph-label').all()) {
    const box = (await label.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(341);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(198);
    expect(box.y + box.height).toBeLessThanOrEqual(controls.y);
  }
  await page.screenshot({
    path: evidence('embed-341px-two-nodes', info.project.name),
    scale: 'css',
  });
});

test('958×240 wide compact graph shows whole names that fit inside the frame', async ({
  page,
}, info) => {
  // Below 1400px the blog shows the compact map as a wide bar; short names
  // must not be cut to the eight characters a 198px sidebar needs.
  const value = twoNodeFixture();
  await blogRoute(page);
  await page.route('**/wiki-index.json', (route) =>
    route.fulfill({ json: value }),
  );
  await page.setViewportSize({ width: 958, height: 240 });
  await page.goto(`${embedUrl(focus, 'local', base)}&compact=1`);
  await expect(page.locator('.graph-node')).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  const labels = await page.locator('.graph-label').evaluateAll((elements) =>
    elements.map((element) => {
      const box = element.getBoundingClientRect();
      return {
        text: element.textContent!,
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
      };
    }),
  );
  expect(labels.map((label) => label.text).sort()).toEqual(
    value.documents.map((doc) => doc.title).sort(),
  );
  for (const label of labels) {
    expect(label.x).toBeGreaterThanOrEqual(0);
    expect(label.x + label.width).toBeLessThanOrEqual(958);
    expect(label.y).toBeGreaterThanOrEqual(0);
    expect(label.y + label.height).toBeLessThanOrEqual(198);
  }
  await page.screenshot({
    path: evidence('embed-958px-two-nodes', info.project.name),
    scale: 'css',
  });
});

// The published wiki: long titles that share words, two of them on the bottom row.
const publishedTitlesFixture = () => {
  const value = structuredClone(fixture);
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
    kind,
    links: links.map(([target, type]) => ({ target, type })),
  })) as typeof value.documents;
  value.resources = [];
  return value;
};

for (const [scope, mapFocus] of [['local', 'doc:amuwiki'], ['all', undefined]] as const) {
  test(`198×240 ${scope} sidebar map shows whole published names on up to two lines`, async ({
    page,
  }, info) => {
    const value = publishedTitlesFixture();
    await blogRoute(page);
    await page.route('**/wiki-index.json', (route) => route.fulfill({ json: value }));
    await page.setViewportSize({ width: 198, height: 240 });
    await page.goto(`${embedUrl(mapFocus, scope, base)}&compact=1`);
    await expect(page.locator('.graph-node')).toHaveCount(4);
    await page.evaluate(() => document.fonts.ready);
    const controls = (await page.locator('.graph-controls').boundingBox())!;
    const labels = await page.locator('.graph-label').evaluateAll((elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect();
        return {
          lines: Array.from(element.children).map((line) => line.textContent!),
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
        };
      }),
    );
    // Every name is whole: shortened names were mistaken for one another.
    expect(labels.map((label) => label.lines.join(' ')).sort()).toEqual(
      value.documents.map((doc) => doc.title).sort(),
    );
    for (const [i, label] of labels.entries()) {
      expect(label.lines.length).toBeLessThanOrEqual(2);
      expect(label.x).toBeGreaterThanOrEqual(0);
      expect(label.x + label.width).toBeLessThanOrEqual(198);
      expect(label.y).toBeGreaterThanOrEqual(0);
      expect(label.y + label.height).toBeLessThanOrEqual(controls.y);
      for (const other of labels.slice(i + 1)) {
        const overlapWidth =
          Math.min(label.x + label.width, other.x + other.width) -
          Math.max(label.x, other.x);
        const overlapHeight =
          Math.min(label.y + label.height, other.y + other.height) -
          Math.max(label.y, other.y);
        expect(
          overlapWidth <= 0 || overlapHeight <= 0,
          `${label.lines.join(' ')} overlaps ${other.lines.join(' ')}`,
        ).toBe(true);
      }
    }
    await page.screenshot({
      path: evidence(`embed-198px-published-${scope}`, info.project.name),
      scale: 'css',
    });
  });
}

test('198×240 sidebar maps draw a document without links as its own dot, apart in the full map', async ({
  page,
}, info) => {
  const value = publishedTitlesFixture();
  value.documents.push({
    ...structuredClone(value.documents[0]),
    id: 'proof-and-confirmation',
    title: '증명과 입증',
    links: [],
  });
  await blogRoute(page);
  await page.route('**/wiki-index.json', (route) => route.fulfill({ json: value }));
  await page.setViewportSize({ width: 198, height: 240 });
  await page.goto(`${embedUrl(undefined, 'all', base)}&compact=1`);
  await expect(page.locator('.graph-node')).toHaveCount(5);
  await page.evaluate(() => document.fonts.ready);
  const controls = (await page.locator('.graph-controls').boundingBox())!;
  const nodes = await page.locator('.graph-node').evaluateAll((elements) =>
    elements.map((element) => {
      const shape = element
        .querySelector('.graph-node-shape')!
        .getBoundingClientRect();
      const label = element.querySelector('.graph-label')!;
      const box = label.getBoundingClientRect();
      return {
        key: element.getAttribute('data-node-key')!,
        name: Array.from(label.children)
          .map((line) => line.textContent)
          .join(' '),
        x: shape.x + shape.width / 2,
        y: shape.y + shape.height / 2,
        label: { x: box.x, right: box.right, bottom: box.bottom },
      };
    }),
  );
  const lonely = nodes.find((node) => node.key === 'doc:proof-and-confirmation')!;
  const others = nodes.filter((node) => node !== lonely);
  // The square sidebar sets it below the connected documents, clear of their names.
  expect(
    lonely.y - Math.max(...others.map((node) => node.y)),
  ).toBeGreaterThanOrEqual(40);
  expect(lonely.y - 8).toBeGreaterThan(
    Math.max(...others.map((node) => node.label.bottom)),
  );
  for (const node of nodes) {
    expect(node.name).toBe(
      value.documents.find((doc) => `doc:${doc.id}` === node.key)!.title,
    );
    expect(node.label.x).toBeGreaterThanOrEqual(0);
    expect(node.label.right).toBeLessThanOrEqual(198);
    expect(node.label.bottom).toBeLessThanOrEqual(controls.y);
  }
  await page.screenshot({
    path: evidence('embed-198px-unconnected-all', info.project.name),
    scale: 'css',
  });
  // Its own map is the single dot, drawn no larger than in an ordinary map.
  await page.goto(
    `${embedUrl('doc:proof-and-confirmation', 'local', base)}&compact=1`,
  );
  await expect(page.locator('.graph-node')).toHaveCount(1);
  await expect(page.locator('.graph-label')).toHaveText('증명과 입증');
  expect(
    (await page.locator('.graph-node-shape').boundingBox())!.width,
  ).toBeLessThanOrEqual(16);
  await page.screenshot({
    path: evidence('embed-198px-unconnected-local', info.project.name),
    scale: 'css',
  });
});

test('1100×730 graph caps initial fit for one and two nodes and styles the English finder', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1100, height: 730 });
  for (const count of [1, 2]) {
    const value = structuredClone(fixture);
    value.documents = value.documents.slice(0, count);
    value.documents.forEach((doc) => {
      doc.links = [];
    });
    value.resources = [];
    await page.route('**/wiki-index.json', (route) =>
      route.fulfill({ json: value }),
    );
    await page.goto(`${embedUrl(undefined, 'all', base)}&lang=en`);
    await expect(page.locator('.graph-node')).toHaveCount(count);
    await expect(page.locator('.graph-canvas')).toHaveAttribute(
      'viewBox',
      '0 0 1100 730',
    );
    await expect(page).toHaveTitle('Connection map · Wiki');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(
      page.getByRole('group', { name: 'Connection map', exact: true }),
    ).toBeVisible();
    const picker = page.getByRole('combobox', { name: 'Find a map item' });
    await expect(picker).toBeVisible();
    await expect(picker).toHaveAttribute('placeholder', 'Find an item');
    await expect(picker).toHaveCSS('border-top-color', 'rgb(31, 31, 31)');
    await expect(picker).toHaveCSS('border-top-style', 'solid');
    for (const shape of await page.locator('.graph-node-shape').all()) {
      const box = await shape.boundingBox();
      expect(box!.width).toBeLessThanOrEqual(32);
      expect(box!.height).toBeLessThanOrEqual(32);
    }
    const fontSizes = await page
      .locator('.graph-label')
      .evaluateAll((labels) =>
        labels.map((element) => {
          const label = element as SVGTextElement;
          const matrix = label.getScreenCTM()!;
          return (
            parseFloat(getComputedStyle(label).fontSize) *
            Math.hypot(matrix.a, matrix.b)
          );
        }),
      );
    expect(fontSizes.every((size) => size <= 24)).toBe(true);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: evidence(`graph-1100px-${count}-nodes`, info.project.name),
      scale: 'css',
    });
    const canvas = page.getByRole('group', {
      name: 'Connection map',
      exact: true,
    });
    await canvas.focus();
    for (let i = 0; i < 9; i++) await page.keyboard.press('-');
    await expect(page.getByLabel('Map zoom')).toHaveText('20%');
    // Zoomed far out, a hit area stays 28px wide unless the next dot is
    // nearer than that: then it reaches halfway, and the two never overlap.
    const hits = await Promise.all(
      (await page.locator('.graph-node-hit').all()).map(
        async (hit) => (await hit.boundingBox())!,
      ),
    );
    const gap =
      hits.length === 2
        ? Math.hypot(
            hits[0].x + hits[0].width / 2 - hits[1].x - hits[1].width / 2,
            hits[0].y + hits[0].height / 2 - hits[1].y - hits[1].height / 2,
          )
        : Infinity;
    for (const hit of hits) {
      expect(hit.width).toBeGreaterThanOrEqual(Math.min(27.99, gap - 0.5));
      expect(hit.width).toBeLessThanOrEqual(gap + 0.5);
    }
    await page.unroute('**/wiki-index.json');
  }
});

test('English loading, retry and all index failures use the selected language', async ({
  page,
}) => {
  await page.route('**/wiki-index.json', (route) => route.fulfill({ status: 404 }));
  await page.goto(`${embedUrl(undefined, 'all', base)}&lang=en`);
  await expect(
    page.getByRole('heading', { name: 'Nothing has been published yet.' }),
  ).toBeVisible();
  await page.unroute('**/wiki-index.json');
  await page.route('**/wiki-index.json', (route) => route.fulfill({ status: 503 }));
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(
    page.getByRole('heading', { name: 'Could not load documents.' }),
  ).toBeVisible();
  await page.unroute('**/wiki-index.json');
  await page.route('**/wiki-index.json', (route) =>
    route.fulfill({ json: { invalid: true } }),
  );
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(
    page.getByRole('heading', {
      name: 'Could not read the published index.',
    }),
  ).toBeVisible();
  await page.unroute('**/wiki-index.json');
  await fixtureRoute(page);
  await page.goto(parentUrl({ lang: 'en' }));
  const frame = page.frameLocator('iframe');
  await expect(frame.getByText('Loading documents.')).toBeVisible();
  await sendResourceMessage(page, { type: 'amuwiki:resources', keys: [] });
  await expect(
    frame.getByRole('group', { name: 'Connection map', exact: true }),
  ).toBeVisible();
});

test('viewport stays within the screen and no simulation runs while idle', async ({
  page,
}) => {
  await fixtureRoute(page);
  await page.addInitScript(() => {
    const original = window.requestAnimationFrame;
    (window as unknown as { __frameCalls: number }).__frameCalls = 0;
    window.requestAnimationFrame = (callback) => {
      (window as unknown as { __frameCalls: number }).__frameCalls++;
      return original(callback);
    };
  });
  await page.goto(embedUrl(undefined, 'all', base));
  await expect(page.locator('.graph-node')).toHaveCount(7);
  const initial = await page.evaluate(
    () => (window as unknown as { __frameCalls: number }).__frameCalls,
  );
  // A finite observation window tests the no-idle-animation requirement.
  await page.waitForTimeout(350);
  expect(
    await page.evaluate(
      () => (window as unknown as { __frameCalls: number }).__frameCalls,
    ),
  ).toBe(initial);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test('graph nodes can be found, moved and opened entirely with the keyboard', async ({
  page,
}) => {
  await blogRoute(page);
  await fixtureRoute(page);
  await page.goto(embedUrl(undefined, 'all', base));
  await page.getByRole('combobox', { name: '지도의 항목 찾기' }).focus();
  await page.keyboard.type('이어지는');
  await expect(page.getByRole('option')).toHaveText(['읽기에서 이어지는 생각']);
  await page.keyboard.press('Enter');
  const node = page.locator('.graph-node').filter({
    has: page.locator('title', { hasText: '읽기에서 이어지는 생각' }),
  });
  await expect(node).toBeFocused();
  await expect(page.getByRole('listbox')).toHaveCount(0);
  const before = await node.getAttribute('transform');
  await page.keyboard.press('Shift+ArrowRight');
  expect(await node.getAttribute('transform')).not.toBe(before);
  await page.keyboard.press('Enter');
  await expect(page.locator('#blog-wiki')).toBeVisible();
  expect(page.url()).toBe(documentUrl(documentId, wikiUrl));
});

test('Escape in a sandboxed cross-origin embed signals only the allowed parent', async ({
  page,
}) => {
  await fixtureRoute(page);
  const parentOrigin = 'http://127.0.0.1:4187';
  const embed = new URL(embedUrl(focus, 'all', base));
  embed.searchParams.set('parentOrigin', parentOrigin);
  const parent = new URL('/escape-parent', parentOrigin);
  parent.searchParams.set('embed', embed.href);
  await page.goto(parent.href);
  const frame = page.frameLocator('iframe');
  // The document's surroundings: everything but the document sharing only a tag.
  await expect(frame.locator('.graph-node')).toHaveCount(6);
  // Escape first closes the finder's open list, and only then the dialog.
  await frame.getByRole('combobox').focus();
  await page.keyboard.type('기록');
  await expect(frame.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(frame.getByRole('listbox')).toHaveCount(0);
  await expect(page.locator('#message')).toHaveText('대기');
  await frame.getByRole('group', { name: '연결 지도', exact: true }).focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('#message')).toHaveText('amuwiki:escape');
});

test('a 190px sidebar embed fits the local graph without any document scrollbars', async ({
  page,
}, info) => {
  await fixtureRoute(page);
  await page.setViewportSize({ width: 190, height: 240 });
  await page.goto(embedUrl(focus, 'local', base));
  await expect(page.locator('.graph-node')).toHaveCount(4);
  await expect(page.locator('.graph-canvas')).toHaveAttribute(
    'viewBox',
    '0 0 190 240',
  );
  const dimensions = await page.evaluate(() =>
    [
      document.documentElement,
      document.body,
      document.querySelector('#root')!,
      document.querySelector('.embed-shell')!,
    ].map((element) => ({
      width: element.clientWidth,
      scrollWidth: element.scrollWidth,
      height: element.clientHeight,
      scrollHeight: element.scrollHeight,
    })),
  );
  for (const item of dimensions) {
    expect(item.scrollWidth).toBeLessThanOrEqual(item.width);
    expect(item.scrollHeight).toBeLessThanOrEqual(item.height);
    expect(item.width).toBe(190);
    expect(item.height).toBe(240);
  }
  for (const node of await page.locator('.graph-node').all()) {
    const box = await node.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(190);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(240);
  }
  await page.screenshot({
    path: evidence('embed-190px', info.project.name),
  });
});

// ---------------------------------------------------------------------------
// The large map of the blog's dialog (scope=all without compact=1).

// A wiki of term documents: each group is a tree with a few extra links, as
// terms mistaken for one another are; some terms have no link at all.
const termWiki = (groups: number[], unlinked: number) => {
  const value = structuredClone(fixture);
  const template = value.documents[0];
  const documents: typeof value.documents = [];
  const add = (id: string, title: string, links: string[]) =>
    documents.push({
      ...structuredClone(template),
      id,
      title,
      links: links.map((target) => ({ target, type: 'related' })),
    });
  groups.forEach((size, g) => {
    for (let i = 0; i < size; i++) {
      const links = i ? [`t${g}-${Math.floor((i - 1) / 2)}`] : [];
      if (i > 3 && i % 7 === 0) links.push(`t${g}-${i - 3}`);
      add(`t${g}-${i}`, `용어 ${g}-${i}`, links);
    }
  });
  for (let i = 0; i < unlinked; i++) add(`alone-${i}`, `혼자 ${i}`, []);
  value.documents = documents;
  value.resources = [];
  return value;
};
// What a reader sees: names in view that touch another name or another item's
// dot. The large map draws the dots of one size as one path of subpaths
// without length, as wide as its stroke, and the others as shapes of their own.
// Dots receding behind a name on a plate are counted apart (faded), as are the
// dots drawn in ink above such a name (inked); every item keeps its dot, so
// dots drawn and faded together make the items drawn.
const clashes = (page: Page) =>
  page.evaluate(() => {
    const inView = (box: DOMRect) =>
      box.right > 0 &&
      box.left < innerWidth &&
      box.bottom > 0 &&
      box.top < innerHeight;
    const touch = (a: DOMRect, b: DOMRect) =>
      a.left < b.right - 0.5 &&
      b.left < a.right - 0.5 &&
      a.top < b.bottom - 0.5 &&
      b.top < a.bottom - 0.5;
    const names = [...document.querySelectorAll('.graph-name')]
      .map((element) => ({
        key: element.getAttribute('data-name-of'),
        plated: element.classList.contains('is-plated'),
        box: element.querySelector('text')!.getBoundingClientRect(),
      }))
      .filter((name) => inView(name.box));
    const centres = [...document.querySelectorAll('.graph-node')].map(
      (element) => {
        const box = element
          .querySelector('.graph-node-hit')!
          .getBoundingClientRect();
        return {
          key: element.getAttribute('data-node-key'),
          x: box.left + box.width / 2,
          y: box.top + box.height / 2,
        };
      },
    );
    const keyAt = (x: number, y: number) =>
      centres.find(
        (centre) => Math.abs(centre.x - x) < 0.5 && Math.abs(centre.y - y) < 0.5,
      )?.key ?? null;
    const dots: Array<{ key: string | null; box: DOMRect; ink?: boolean }> = [];
    for (const path of document.querySelectorAll<SVGPathElement>(
      '.graph-dot-rim',
    )) {
      const matrix = path.getScreenCTM()!;
      const half = (Number(path.getAttribute('stroke-width')) * matrix.a) / 2;
      for (const [, x, y] of path
        .getAttribute('d')!
        .matchAll(/M(-?[\d.]+) (-?[\d.]+)h0/gu)) {
        const point = new DOMPoint(Number(x), Number(y)).matrixTransform(matrix);
        dots.push({
          key: keyAt(point.x, point.y),
          box: new DOMRect(point.x - half, point.y - half, 2 * half, 2 * half),
        });
      }
    }
    for (const shape of document.querySelectorAll(
      '.graph-node-shape:not(.is-under)',
    )) {
      const dot = {
        key: shape.getAttribute('data-shape-of'),
        box: shape.getBoundingClientRect(),
        ink: ['is-focus', 'is-lit', 'is-over'].some((name) =>
          shape.classList.contains(name),
        ),
      };
      const same = dots.findIndex((other) => other.key === dot.key);
      if (same >= 0) dots[same] = dot;
      else dots.push(dot);
    }
    const faded = document.querySelectorAll('.graph-node-shape.is-under').length;
    const found: string[] = [];
    let inked = 0;
    names.forEach((a, i) => {
      for (const b of names.slice(i + 1))
        if (touch(a.box, b.box)) found.push(a.key + ' on ' + b.key);
      for (const dot of dots)
        if (dot.key !== a.key && touch(a.box, dot.box)) {
          if (dot.ink && a.plated) inked++;
          else found.push(a.key + ' on dot ' + dot.key);
        }
    });
    return {
      found,
      names: names.length,
      outside: names.filter(
        (name) =>
          name.box.left < 0 ||
          name.box.right > innerWidth ||
          name.box.top < 0 ||
          name.box.bottom > innerHeight,
      ).length,
      dotsOutside: dots.filter((dot) => !inView(dot.box)).length,
      faded,
      inked,
      drawn: new Set(dots.map((dot) => dot.key)).size + faded,
    };
  });

test('the large map opens on the surroundings of its document and switches to the whole wiki', async ({
  page,
}, info) => {
  await fixtureRoute(page);
  await page.goto(embedUrl(focus, 'all', base));
  // Two links away: everything but the document that only shares a tag.
  await expect(page.locator('.graph-node')).toHaveCount(6);
  await expect(page.getByRole('radio', { name: '주변' })).toBeChecked();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('.graph-name')).toHaveCount(6);
  expect(await clashes(page)).toEqual({
    found: [],
    names: 6,
    outside: 0,
    dotsOutside: 0,
    faded: 0,
    inked: 0,
    drawn: 6,
  });
  await page.screenshot({ path: evidence('map-near', info.project.name) });
  await page.getByText('전체', { exact: true }).click();
  await expect(page.getByRole('radio', { name: '전체' })).toBeChecked();
  await expect(page.locator('.graph-node')).toHaveCount(7);
  await expect(page.locator('.graph-name')).toHaveCount(7);
  expect((await clashes(page)).found).toEqual([]);
  await page.screenshot({ path: evidence('map-all', info.project.name) });
  // The switch is a pair of radio buttons: arrow keys move between them.
  await page.getByRole('radio', { name: '전체' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('radio', { name: '주변' })).toBeChecked();
  await expect(page.locator('.graph-node')).toHaveCount(6);
});

test('a document without links opens as its own dot, with the whole wiki a switch away', async ({
  page,
}) => {
  await fixtureRoute(page);
  await page.goto(embedUrl('doc:fixture-only-amu-test', 'all', base));
  await expect(page.locator('.graph-node')).toHaveCount(1);
  await expect(page.locator('.graph-name tspan')).toHaveText([
    '태그만 같은',
    '별개의 기록',
  ]);
  const dot = (await page.locator('.graph-node-shape').boundingBox())!;
  expect(dot.width).toBeLessThanOrEqual(32);
  await page.getByText('전체', { exact: true }).click();
  await expect(page.locator('.graph-node')).toHaveCount(7);
  await expect(page.locator('.graph-node.is-focus')).toHaveCount(1);
});

test('a wiki of hundreds of documents fits the frame, names what has room and more when zoomed', async ({
  page,
}, info) => {
  const value = termWiki([300, 80, 30, 14, 6, 4, 3, 3, 2, 2, 2], 80);
  const total = value.documents.length;
  await page.route('**/wiki-index.json', (route) => route.fulfill({ json: value }));
  await page.addInitScript(() => {
    const original = window.requestAnimationFrame;
    (window as unknown as { __frameCalls: number }).__frameCalls = 0;
    window.requestAnimationFrame = (callback) => {
      (window as unknown as { __frameCalls: number }).__frameCalls++;
      return original(callback);
    };
  });
  await page.goto(embedUrl(undefined, 'all', base));
  await expect(page.locator('.graph-node')).toHaveCount(total);
  // Without a current document there is nothing to switch between.
  await expect(page.getByRole('radio')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  const far = await clashes(page);
  expect(far.found).toEqual([]);
  expect(far.dotsOutside).toBe(0);
  expect(far.outside).toBe(0);
  expect(far.names).toBeGreaterThan(0);
  expect(far.names).toBeLessThan(total);
  await page.screenshot({ path: evidence('map-526', info.project.name) });
  const frames = () =>
    page.evaluate(
      () => (window as unknown as { __frameCalls: number }).__frameCalls,
    );
  const idle = await frames();
  await page.waitForTimeout(350);
  expect(await frames()).toBe(idle);
  if (info.project.name !== 'mobile') {
    // Pointing at the most connected item in the crowd of the first view: its
    // name shows clear of every dot drawn in full, the dots it lies on recede
    // behind it, and no item loses its dot.
    const hub = 'doc:t0-0';
    const dot = (await page
      .locator(`[data-node-key="${hub}"] .graph-node-hit`)
      .boundingBox())!;
    await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
    await expect(page.locator(`[data-name-of="${hub}"]`)).toBeVisible();
    const pointing = await clashes(page);
    expect(pointing.found).toEqual([]);
    expect(pointing.drawn).toBe(await page.locator('.graph-node').count());
    // The name sits by its own dot, as close as any name to its dot: a reader
    // tells at once whose name it is.
    const name = (await page
      .locator(`[data-name-of="${hub}"] text`)
      .boundingBox())!;
    const own = (await page
      .locator(`[data-shape-of="${hub}"]`)
      .boundingBox())!;
    const gap = Math.max(
      name.x - (own.x + own.width),
      own.x - (name.x + name.width),
      name.y - (own.y + own.height),
      own.y - (name.y + name.height),
    );
    expect(gap).toBeLessThanOrEqual(6);
    await page.screenshot({ path: evidence('map-526-pointing', info.project.name) });
    await page.mouse.move(2, 400);
  }
  // Zooming in spreads the dots: names that had no room come out, and still
  // none overlaps. (Names are drawn in and around the frame only.)
  const namedInView = () =>
    page.locator('.graph-name').evaluateAll((names) =>
      names
        .filter((name) => {
          const box = name.getBoundingClientRect();
          return (
            box.right > 0 &&
            box.left < innerWidth &&
            box.bottom > 0 &&
            box.top < innerHeight
          );
        })
        .map((name) => name.getAttribute('data-name-of')),
    );
  const before = new Set(await namedInView());
  for (let i = 0; i < 5; i++)
    await page.getByRole('button', { name: '지도 확대', exact: true }).click();
  const after = await namedInView();
  expect(after.filter((key) => !before.has(key)).length).toBeGreaterThan(10);
  expect((await clashes(page)).found).toEqual([]);
  await page.screenshot({ path: evidence('map-526-zoomed', info.project.name) });
});

test('pointing at an item keeps it and its neighbours in ink and names it', async ({
  page,
}, info) => {
  test.skip(info.project.name === 'mobile', 'hover needs a mouse');
  const value = termWiki([150, 40, 14], 10);
  await page.route('**/wiki-index.json', (route) => route.fulfill({ json: value }));
  await page.goto(embedUrl(undefined, 'all', base));
  await expect(page.locator('.graph-node')).toHaveCount(214);
  // t0-20 links to its parent t0-9 and its children t0-41 and t0-42.
  const key = 'doc:t0-20';
  const dot = (await page
    .locator(`[data-node-key="${key}"] .graph-node-hit`)
    .boundingBox())!;
  await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
  await expect(page.locator('.graph')).toHaveClass(/is-pointing/u);
  await expect(page.locator('.graph-node.is-lit')).toHaveCount(4);
  for (const lit of [key, 'doc:t0-9', 'doc:t0-41', 'doc:t0-42'])
    await expect(page.locator(`[data-node-key="${lit}"]`)).toHaveClass(/is-lit/u);
  await expect(page.locator(`[data-name-of="${key}"]`)).toHaveText('용어 0-20');
  await expect.poll(() => lineCount(page, true)).toBe(3);
  // The lit dots are drawn in ink above the others, which recede.
  await expect(page.locator('.graph-node-shape.is-lit')).toHaveCount(4);
  await expect(page.locator('.graph-dots')).toHaveCSS('opacity', '0.35');
  await page.screenshot({ path: evidence('map-pointing', info.project.name) });
  await page.mouse.move(2, 400);
  await expect(page.locator('.graph')).not.toHaveClass(/is-pointing/u);
});

test('an item is found by typing part of its name, also from the surroundings of another document', async ({
  page,
}, info) => {
  await blogRoute(page);
  const value = termWiki([150, 40, 14, 6], 20);
  await page.route('**/wiki-index.json', (route) => route.fulfill({ json: value }));
  await page.goto(embedUrl('doc:t1-0', 'all', base));
  await expect(page.locator('.graph')).toHaveAttribute('data-range', 'near');
  const find = page.getByRole('combobox', { name: '지도의 항목 찾기' });
  if (info.project.name === 'mobile') await find.tap();
  else await find.click();
  await page.keyboard.type('없는 이름');
  await expect(page.getByText('찾는 항목이 없어요.')).toBeVisible();
  await find.fill('0-14');
  // The name that starts a word with the text comes first, then names containing it.
  await expect(page.getByRole('option')).toHaveText([
    '용어 0-14',
    '용어 0-140',
    '용어 0-141',
    '용어 0-142',
    '용어 0-143',
    '용어 0-144',
    '용어 0-145',
    '용어 0-146',
    '용어 0-147',
    '용어 0-148',
    '용어 0-149',
  ]);
  await page.screenshot({ path: evidence('map-find', info.project.name) });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option', { selected: true })).toHaveText('용어 0-141');
  if (info.project.name === 'mobile')
    await page.getByRole('option', { name: /용어 0-141/u }).tap();
  else await page.keyboard.press('Enter');
  // It is in another group: the map shows the whole wiki and goes there.
  await expect(page.locator('.graph')).toHaveAttribute('data-range', 'all');
  const node = page.locator('[data-node-key="doc:t0-141"]');
  await expect(node).toBeFocused();
  await expect(page.locator('[data-name-of="doc:t0-141"]')).toHaveText('용어 0-141');
  const dot = (await node.locator('.graph-node-hit').boundingBox())!;
  const view = page.viewportSize()!;
  expect(Math.abs(dot.x + dot.width / 2 - view.width / 2)).toBeLessThan(2);
  expect(dot.y).toBeGreaterThan(60);
  expect(dot.y + dot.height).toBeLessThan(view.height - 56);
  expect((await clashes(page)).found.filter((clash) => !clash.startsWith('doc:t0-141 '))).toEqual([]);
  await page.screenshot({ path: evidence('map-found', info.project.name) });
  await page.keyboard.press('Enter');
  await expect(page.locator('#blog-wiki')).toBeVisible();
  expect(page.url()).toBe(documentUrl('t0-141', wikiUrl));
});

test('on a touch screen the first press names an unnamed dot, the next opens it, and two fingers zoom', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'mobile', 'touch only');
  await blogRoute(page);
  const value = termWiki([150, 40, 14, 6, 4, 3, 3, 2, 2, 2], 40);
  await page.route('**/wiki-index.json', (route) => route.fulfill({ json: value }));
  await page.goto(embedUrl(undefined, 'all', base));
  await expect(page.locator('.graph-node')).toHaveCount(266);
  await page.evaluate(() => document.fonts.ready);
  const origin = page.url();
  // A dot without a name, pressed in its centre: the nearest dot is the one hit.
  const target = await page.evaluate(() => {
    const named = new Set(
      [...document.querySelectorAll('.graph-name')].map((name) =>
        name.getAttribute('data-name-of'),
      ),
    );
    for (const node of document.querySelectorAll('.graph-node')) {
      const key = node.getAttribute('data-node-key')!;
      const box = node.querySelector('.graph-node-hit')!.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      if (
        !named.has(key) &&
        key.startsWith('doc:t0-') &&
        document.elementFromPoint(x, y)?.closest('[data-node-key]') === node
      )
        return { key, x, y };
    }
    return null;
  });
  expect(target).not.toBeNull();
  // Two fingers moving apart zoom in, about the point between them.
  const session = await page.context().newCDPSession(page);
  const touch = (type: string, points: Array<[number, number]>) =>
    session.send('Input.dispatchTouchEvent', {
      type: type as 'touchStart',
      touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    });
  await touch('touchStart', [[150, 420], [210, 420]]);
  for (let step = 1; step <= 6; step++)
    await touch('touchMove', [[150 - step * 12, 420], [210 + step * 12, 420]]);
  await touch('touchEnd', []);
  const zoom = parseInt((await page.getByLabel('지도 배율').textContent())!, 10);
  expect(zoom).toBeGreaterThan(250);
  expect(page.url()).toBe(origin);
  await page.getByRole('button', { name: '지도 처음 위치', exact: true }).tap();
  await expect(page.getByLabel('지도 배율')).toHaveText('100%');
  await page.touchscreen.tap(target!.x, target!.y);
  await expect(page.locator(`[data-name-of="${target!.key}"]`)).toBeVisible();
  await expect(page.locator('.graph')).toHaveClass(/is-pointing/u);
  expect(page.url()).toBe(origin);
  await page.screenshot({ path: evidence('map-touch-picked', info.project.name) });
  // Now that its name is shown, the next press opens it.
  await page.touchscreen.tap(target!.x, target!.y);
  await expect(page.locator('#blog-wiki')).toBeVisible();
  expect(page.url()).toBe(documentUrl(target!.key.slice(4), wikiUrl));
});

// ---------------------------------------------------------------------------
// The whole wiki in the small frame beside the blog's list (scope=all&compact=1).

test('the small whole-wiki map draws a large wiki as the large map does, naming what has room', async ({
  page,
}, info) => {
  await blogRoute(page);
  const value = termWiki([300, 80, 30, 14, 6, 4, 3, 3, 2, 2, 2], 80);
  const total = value.documents.length;
  await page.route('**/wiki-index.json', (route) => route.fulfill({ json: value }));
  await page.setViewportSize({ width: 198, height: 240 });
  await page.goto(`${embedUrl(undefined, 'all', base)}&compact=1`);
  await expect(page.locator('.graph--map.graph--compact')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  // No finder and no switch in the small frame, only the zoom controls.
  await expect(page.getByRole('combobox')).toHaveCount(0);
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.getByLabel('지도 배율')).toHaveText('100%');
  // Too far to tell hundreds of dots apart: only items with a name are drawn,
  // the most connected first, each clear of the others and above the controls.
  const controls = (await page.locator('.graph-controls').boundingBox())!;
  const far = await clashes(page);
  expect(far.found).toEqual([]);
  expect(far.names).toBeGreaterThanOrEqual(5);
  expect(far.outside).toBe(0);
  await expect(page.locator('.graph-node')).toHaveCount(far.names);
  // The most connected document of the wiki is among them.
  const links = new Map<string, number>();
  for (const doc of value.documents)
    for (const link of doc.links)
      for (const id of [doc.id, link.target])
        links.set(id, (links.get(id) || 0) + 1);
  const most = [...links].sort(
    (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1),
  )[0][0];
  await expect(page.locator(`[data-name-of="doc:${most}"]`)).toBeVisible();
  for (const name of await page.locator('.graph-name text').all()) {
    const box = (await name.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(controls.y + 0.5);
  }
  await page.screenshot({
    path: evidence('embed-198px-large-wiki', info.project.name),
    scale: 'css',
  });
  // Zooming in names more items, then draws every dot and line once they keep apart.
  const zoomIn = page.getByRole('button', { name: '지도 확대', exact: true });
  await zoomIn.click();
  await zoomIn.click();
  expect(await page.locator('.graph-name').count()).toBeGreaterThan(far.names);
  expect((await clashes(page)).found).toEqual([]);
  for (let i = 0; i < 4; i++) await zoomIn.click();
  await expect(page.locator('.graph-node')).toHaveCount(total);
  expect(await lineCount(page)).toBeGreaterThan(total / 2);
  expect((await clashes(page)).found).toEqual([]);
  await page.screenshot({
    path: evidence('embed-198px-large-wiki-zoomed', info.project.name),
    scale: 'css',
  });
  await page.getByRole('button', { name: '지도 처음 위치', exact: true }).click();
  // A name is a link to its item.
  const name = page.locator(`[data-name-of="doc:${most}"] .graph-label`);
  if (info.project.name === 'mobile') await name.tap();
  else await name.click();
  await expect(page.locator('#blog-wiki')).toBeVisible();
  expect(page.url()).toBe(documentUrl(most, wikiUrl));
});

test('the small whole-wiki map stays as it was while every name fits', async ({
  page,
}) => {
  const value = publishedTitlesFixture();
  await page.route('**/wiki-index.json', (route) => route.fulfill({ json: value }));
  await page.setViewportSize({ width: 198, height: 240 });
  await page.goto(`${embedUrl(undefined, 'all', base)}&compact=1`);
  await expect(page.locator('.graph-node')).toHaveCount(4);
  await expect(page.locator('.graph--compact')).toBeVisible();
  await expect(page.locator('.graph--map')).toHaveCount(0);
  await expect(page.locator('.graph-label')).toHaveCount(4);
});
