import React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Sort } from '@/components/media/sort-picker';
import { useFavouriteTitles } from '@/lib/jellyfin/hearts';

/** Home is on screen by then, though it may still be reading its rows. */
const AFTER_MS = 5_000;
/** The latest it starts, should something never stop loading. */
const BY_MS = 20_000;
/** Longer than the lists take, even when all of the history is read. */
const FOR_MS = 60_000;

const ANY: Sort = { key: 'added', descending: true };

/** Favourites are made from everything Watchlist and Watched are, and more. */
function ReadLists() {
  useFavouriteTitles('all', ANY);
  return null;
}

/**
 * Fork only. Reads Watchlist, Watched and Favourites once the app has started, and
 * again after something was played, so they are up to date when opened.
 */
export function ListsAhead() {
  const queryClient = useQueryClient();
  const [reading, setReading] = React.useState(false);
  React.useEffect(() => {
    const from = Date.now();
    let timer = setTimeout(function start() {
      const busy = queryClient.isFetching() && Date.now() - from < BY_MS;
      if (!busy) setReading(true);
      timer = busy
        ? setTimeout(start, 500)
        : setTimeout(() => setReading(false), FOR_MS);
    }, AFTER_MS);
    return () => clearTimeout(timer);
  }, [queryClient]);
  return reading && <ReadLists />;
}
