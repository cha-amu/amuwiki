import { describe, expect, it } from 'vitest';
import { findItems } from '../src/domain/find';
import type { GraphNode } from '../src/domain/graph';

const item = (id: string, title: string, kind: GraphNode['kind'] = 'concept') => ({
  key: (kind === 'post' || kind === 'asset' ? kind : 'doc') + ':' + id,
  id,
  title,
  kind,
});
const items = [
  item('ui-dropdown', '드롭다운'),
  item('gesture-drag-and-drop', '드래그 앤 드롭'),
  item('shading-drop-shadow', '드롭 섀도'),
  item('type-drop-cap', '드롭 캡'),
  item('game-item-drop', '아이템 드롭'),
  item('ui-modal', '모달'),
  item('render-hdr', 'HDR'),
  item('p1', '물건쌓는겜 물리 구현', 'post'),
];
const titles = (query: string) => findItems(items, query).map((found) => found.title);

describe('finding a map item by typing part of its name', () => {
  it('lists names starting with the text before names containing it', () => {
    expect(titles('드롭')).toEqual([
      '드롭 섀도',
      '드롭 캡',
      '드롭다운',
      // A word starting with the text, in name order.
      '드래그 앤 드롭',
      '아이템 드롭',
    ]);
  });
  it('puts the whole name first', () => {
    expect(titles('드롭 캡')[0]).toBe('드롭 캡');
    expect(titles('모달')).toEqual(['모달']);
  });
  it('ignores spaces and letter case', () => {
    expect(titles('드롭 다운')).toEqual(['드롭다운']);
    expect(titles('드래그앤')).toEqual(['드래그 앤 드롭']);
    expect(titles('hdr')).toEqual(['HDR']);
  });
  it('finds a Korean name by the English ID of its document', () => {
    expect(titles('modal')).toEqual(['모달']);
    expect(titles('shadow')).toEqual(['드롭 섀도']);
  });
  it('finds posts and assets as well as documents', () => {
    expect(findItems(items, '물리')[0].key).toBe('post:p1');
  });
  it('lists every item by name when nothing is typed, and nothing when nothing matches', () => {
    expect(titles('  ')).toHaveLength(items.length);
    expect(titles('')[0]).toBe('드래그 앤 드롭');
    expect(titles('없는 말')).toEqual([]);
  });
});
