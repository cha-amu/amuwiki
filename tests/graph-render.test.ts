import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Graph } from '../src/components/Graph';
import { buildGraph } from '../src/domain/graph';
import { graphMessages } from '../src/domain/i18n';
import { documentUrl } from '../src/domain/navigation';
import { validateIndex } from '../src/domain/validation';
import fixture from './fixtures/public-wiki.json';

vi.mock('../src/config', () => ({
  config: {
    wikiUrl: 'http://127.0.0.1:5178/wiki/',
    blogUrl: 'http://127.0.0.1:5178/',
  },
}));

const index = validateIndex(fixture);
const graph = buildGraph(index);
describe('embedded graph link contract (server render, no browser)', () => {
  it('renders every unfocused all-scope node with a top-level canonical destination', () => {
    const html = renderToStaticMarkup(
      createElement(Graph, { graph, scope: 'all', embed: true }),
    );
    const links = [...html.matchAll(/<a\b[^>]*>/gu)].map(([anchor]) => anchor);
    // Every dot is a link, and so is every name drawn above the dots.
    const anchors = links.filter((anchor) => anchor.includes('class="graph-node'));
    const names = links.filter((anchor) => anchor.includes('class="graph-name'));
    expect(anchors).toHaveLength(
      index.documents.length + index.resources.length,
    );
    expect(anchors.length + names.length).toBe(links.length);
    const href = (anchor: string) => anchor.match(/href="([^"]*)"/u)![1];
    for (const anchor of links) expect(anchor).toContain('target="_top"');
    for (const name of names)
      expect(anchors.map(href)).toContain(href(name));
    for (const doc of index.documents) {
      expect(
        anchors.some((anchor) =>
          anchor.includes(
            `href="${documentUrl(doc.id, 'http://127.0.0.1:5178/wiki/')}"`,
          ),
        ),
      ).toBe(true);
    }
    for (const resource of index.resources) {
      expect(
        anchors.some((anchor) => anchor.includes(`href="${resource.url}"`)),
      ).toBe(true);
    }
    expect(html).not.toContain('/amuwiki/#');
    expect(html).not.toContain('<header');
  });
  it('resolves relative resource URLs against the blog without remapping them to wiki documents', () => {
    const value = structuredClone(index);
    value.resources[0].url = '/posts/canonical/';
    value.resources[1].url = '/assets/canonical.png';
    const html = renderToStaticMarkup(
      createElement(Graph, {
        graph: buildGraph(validateIndex(value)),
        scope: 'all',
        embed: true,
      }),
    );
    expect(html).toContain('href="http://127.0.0.1:5178/posts/canonical/"');
    expect(html).toContain(
      'href="http://127.0.0.1:5178/assets/canonical.png"',
    );
  });
  it('renders no public nodes or fallback content for an unknown local focus', () => {
    const html = renderToStaticMarkup(
      createElement(Graph, {
        graph,
        scope: 'local',
        focus: 'doc:missing',
        embed: true,
        compact: true,
      }),
    );
    expect(html).toContain('이 항목을 찾을 수 없어요.');
    expect(html).not.toContain('data-node-key');
    expect(html).not.toContain(index.documents[0].title);
  });
  it('hides the item picker and keeps compact labels on one line with full accessible titles', () => {
    const html = renderToStaticMarkup(
      createElement(Graph, { graph, scope: 'all', compact: true }),
    );
    expect(html).not.toContain('<select');
    expect(html).not.toContain('role="combobox"');
    expect(html).not.toContain('type="radio"');
    expect(html).not.toContain('dy="1.25em"');
    // The server render uses the default 500px canvas, where whole names fit.
    // Narrow frames shorten them; the 198px browser test covers that case.
    // (The name may sit beside its dot, clear of the lines: x is not 0 then.)
    expect(html).toMatch(
      new RegExp(`<tspan x="[^"]+" dy="0">${index.documents[0].title}</tspan>`, 'u'),
    );
    expect(html).toContain(`aria-label="${index.documents[0].title} · 개념"`);
    expect(html).toContain(
      `<title>${index.documents[0].title} · 개념</title>`,
    );
  });
  it('opens the large map on the surroundings of its item, the whole wiki one switch away', () => {
    const count = (html: string) => html.match(/class="graph-node[ "]/gu)?.length;
    const around = renderToStaticMarkup(
      createElement(Graph, {
        graph,
        scope: 'all',
        focus: 'doc:' + index.documents[0].id,
        embed: true,
      }),
    );
    // Everything two links away; the document that only shares a tag is not.
    expect(count(around)).toBe(6);
    expect(around).toContain('data-range="near"');
    expect(around).not.toContain('fixture-only-amu-test');
    expect(around.match(/type="radio"/gu)).toHaveLength(2);
    expect(around).toMatch(/<input type="radio"[^>]*checked=""[^>]*value="near"|value="near"[^>]*checked=""/u);
    // Without an item, or with one the wiki does not have, there is no
    // surrounding to show: the whole wiki, and no switch.
    for (const focus of [undefined, 'doc:missing']) {
      const whole = renderToStaticMarkup(
        createElement(Graph, { graph, scope: 'all', focus, embed: true }),
      );
      expect(count(whole)).toBe(7);
      expect(whole).toContain('data-range="all"');
      expect(whole).not.toContain('type="radio"');
      expect(whole).toContain('role="combobox"');
    }
  });
  it('translates visible controls, accessible names, help and all kind labels', () => {
    const html = renderToStaticMarkup(
      createElement(Graph, { graph, scope: 'all', lang: 'en' }),
    );
    for (const phrase of [
      'Connection map',
      'Map controls',
      'Zoom out map',
      'Zoom out (−)',
      'Zoom in map',
      'Zoom in (+)',
      'Reset map position',
      'Reset position (0)',
      'Map zoom',
      'Find a map item',
      'Find an item',
      graphMessages.en.help,
    ])
      expect(html).toContain(phrase);
    const around = renderToStaticMarkup(
      createElement(Graph, {
        graph,
        scope: 'all',
        focus: 'doc:' + index.documents[0].id,
        lang: 'en',
      }),
    );
    for (const phrase of ['Map range', 'Nearby', 'All'])
      expect(around).toContain(phrase);
    for (const node of graph.nodes)
      expect(html).toContain(` · ${graphMessages.en.kindLabels[node.kind]}`);
    const empty = renderToStaticMarkup(
      createElement(Graph, {
        graph: { nodes: [], edges: [] },
        scope: 'all',
        lang: 'en',
      }),
    );
    expect(empty).toContain(graphMessages.en.empty);
    const missing = renderToStaticMarkup(
      createElement(Graph, {
        graph,
        scope: 'local',
        focus: 'doc:unknown',
        lang: 'en',
      }),
    );
    expect(missing).toContain(graphMessages.en.missingFocus);
    const noFocus = renderToStaticMarkup(
      createElement(Graph, { graph, scope: 'local', lang: 'en' }),
    );
    expect(noFocus).toContain(graphMessages.en.selectDocument);
  });
});
