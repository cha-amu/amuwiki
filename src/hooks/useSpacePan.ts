import { useEffect, useRef, useState } from 'react';
import { config } from '../config';
import { embedParentOrigin, spaceFromMessage } from '../domain/embed';

/** Where a space is typed as text and must not be taken by the map. */
export const typesText = (target: EventTarget | null) =>
  target instanceof Element &&
  !!target.closest(
    'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
  );

const isSpace = (event: KeyboardEvent) =>
  event.code === 'Space' || event.key === ' ';

/**
 * Space held over the map turns a drag into moving the view from anywhere, a
 * node included, like the hand of Figma and Miro. Keys reach the embed only
 * once it has focus, so the blog page passes on a Space pressed while the
 * pointer is over the map ({ type: 'amuwiki:space', down }). The page cannot
 * see the pointer inside the frame, so the map reports it
 * ({ type: 'amuwiki:pointer', over }).
 */
export function useSpacePan(embedded: boolean) {
  const [held, setHeld] = useState(false);
  const heldRef = useRef(false);
  // Whether the pointer is over the map, so a Space pressed elsewhere still scrolls.
  const over = useRef(false);
  const parentOrigin = useRef<string | undefined>(undefined);
  useEffect(() => {
    const set = (value: boolean) => {
      if (heldRef.current === value) return;
      heldRef.current = value;
      setHeld(value);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !isSpace(event) ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        typesText(event.target)
      )
        return;
      if (!heldRef.current && !over.current) return;
      event.preventDefault();
      set(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!isSpace(event) || !heldRef.current) return;
      event.preventDefault();
      set(false);
    };
    const release = () => set(false);
    const targetOrigin =
      embedded && window.parent !== window
        ? embedParentOrigin(
            window.location.href,
            config.blogUrl,
            document.referrer,
          )
        : undefined;
    parentOrigin.current = targetOrigin;
    const onMessage = (event: MessageEvent) => {
      const down = spaceFromMessage(event, window.parent, targetOrigin);
      if (down !== undefined) set(down);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', release);
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', release);
      window.removeEventListener('message', onMessage);
    };
  }, [embedded]);
  const pointer = (value: boolean) => {
    if (over.current === value) return;
    over.current = value;
    if (parentOrigin.current)
      window.parent.postMessage(
        { type: 'amuwiki:pointer', over: value },
        parentOrigin.current,
      );
  };
  return { held, heldRef, pointer };
}
