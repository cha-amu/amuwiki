import type { GraphNode } from './graph';

/** Lower case, composed, without spaces: "드롭 다운" finds "드롭다운". */
const fold = (text: string) =>
  text.normalize('NFC').toLowerCase().replace(/\s+/gu, '');

/**
 * Items whose name contains what was typed, best match first: the whole name,
 * then names starting with it, then a word starting with it, then anywhere in
 * the name, then the item's ID (so an English ID finds a Korean name). Nothing
 * typed lists every item by name.
 */
export function findItems(
  nodes: readonly GraphNode[],
  query: string,
): GraphNode[] {
  const typed = fold(query);
  const collator = new Intl.Collator('ko');
  const byName = (a: GraphNode, b: GraphNode) =>
    collator.compare(a.title, b.title) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  if (!typed) return [...nodes].sort(byName);
  const ranked: { node: GraphNode; rank: number }[] = [];
  for (const node of nodes) {
    const name = fold(node.title);
    const at = name.indexOf(typed);
    let rank = -1;
    if (at === 0) rank = name.length === typed.length ? 0 : 1;
    else if (at > 0)
      rank = node.title
        .normalize('NFC')
        .toLowerCase()
        .split(/\s+/u)
        .some((word) => word.startsWith(typed))
        ? 2
        : 3;
    else if (fold(node.id).includes(typed)) rank = 4;
    if (rank >= 0) ranked.push({ node, rank });
  }
  return ranked
    .sort((a, b) => a.rank - b.rank || byName(a.node, b.node))
    .map((item) => item.node);
}
