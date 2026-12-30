import React from 'react';
import { pressAndHold } from '@/lib/input';

/** Fork: Select in a list that keeps its keys, whose hold is the menu's. */
export function useSelectKey(press: () => void) {
  const held = React.useRef<((drop?: boolean) => void) | null>(null);
  const drop = () => {
    held.current?.(true);
    held.current = null;
  };
  React.useEffect(() => drop, []);
  return {
    down(e: React.KeyboardEvent) {
      // One the app sends in a key's place has no release to wait for.
      if (!e.nativeEvent.isTrusted) press();
      // eslint-disable-next-line lingui/no-unlocalized-strings -- a key
      else held.current ??= pressAndHold('Enter', press);
    },
    up(e: React.KeyboardEvent) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const release = held.current;
      held.current = null;
      release?.();
    },
    drop,
  };
}
