import { useEffect } from 'react';
import { config } from '../config';
import { embedParentOrigin } from '../domain/embed';

// A control that Escape should close first (an open list) registers here while
// it is open. The blog closes the map dialog on Escape, so the key must not
// reach it until nothing inside the map is left to close.
const closers = new Set<() => void>();
export function useEscapeCloses(active: boolean, close: () => void) {
  useEffect(() => {
    if (!active) return;
    closers.add(close);
    return () => {
      closers.delete(close);
    };
  }, [active, close]);
}

export function useEmbedEscape(embedded: boolean) {
  useEffect(() => {
    if (!embedded) return;
    const targetOrigin =
      window.parent === window
        ? undefined
        : embedParentOrigin(
            window.location.href,
            config.blogUrl,
            document.referrer,
          );
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (closers.size) {
        event.preventDefault();
        event.stopPropagation();
        for (const close of [...closers]) close();
        return;
      }
      if (!targetOrigin) return;
      event.preventDefault();
      event.stopPropagation();
      window.parent.postMessage({ type: 'amuwiki:escape' }, targetOrigin);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [embedded]);
}
