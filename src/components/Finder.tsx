import { useCallback, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { findItems } from '../domain/find';
import type { GraphNode } from '../domain/graph';
import { useEscapeCloses } from '../hooks/useEmbedEscape';

type Props = {
  nodes: readonly GraphNode[];
  onChoose: (key: string) => void;
  messages: {
    selectItem: string;
    findItem: string;
    noMatch: string;
    kindLabels: Record<GraphNode['kind'], string>;
  };
};

/**
 * Finds an item by typing part of its name (WAI-ARIA combobox with a list).
 * Arrow keys move through the matches, Enter goes to one, Escape closes the list.
 */
export function Finder({ nodes, onChoose, messages }: Props) {
  const id = useId().replace(/:/gu, '');
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState(0);
  const matches = useMemo(
    () => (open ? findItems(nodes, query) : []),
    [nodes, open, query],
  );
  const close = useCallback(() => setOpen(false), []);
  useEscapeCloses(open, close);
  const choose = (node: GraphNode) => {
    setOpen(false);
    setQuery('');
    onChoose(node.key);
  };
  const move = (next: number) => {
    const index = Math.max(0, Math.min(matches.length - 1, next));
    setCurrent(index);
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  };
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter that only finishes composing a Hangul syllable is not a choice.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        setCurrent(0);
      } else move(current + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Enter') {
      if (open && matches[current]) {
        event.preventDefault();
        choose(matches[current]);
      }
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };
  return (
    <div className="graph-find">
      <label className="sr-only" htmlFor={id + '-find'}>
        {messages.selectItem}
      </label>
      <input
        id={id + '-find'}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={id + '-matches'}
        aria-autocomplete="list"
        aria-activedescendant={
          open && matches[current] ? id + '-match-' + current : undefined
        }
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        enterKeyHint="search"
        placeholder={messages.findItem}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(event.target.value.trim() !== '');
          setCurrent(0);
          if (list.current) list.current.scrollTop = 0;
        }}
        onFocus={() => {
          if (query.trim()) setOpen(true);
        }}
        onBlur={close}
        onKeyDown={keyDown}
      />
      {open && (
        <div className="graph-find__panel">
          <ul
            ref={list}
            id={id + '-matches'}
            role="listbox"
            aria-label={messages.selectItem}
            hidden={!matches.length}
          >
            {matches.map((node, index) => (
              <li
                key={node.key}
                id={id + '-match-' + index}
                role="option"
                aria-selected={index === current}
                aria-label={node.title + ' · ' + messages.kindLabels[node.kind]}
                // Keep the input focused, so that the list stays open for the click.
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => choose(node)}
              >
                {node.title}
              </li>
            ))}
          </ul>
          {!matches.length && <p role="status">{messages.noMatch}</p>}
        </div>
      )}
    </div>
  );
}
