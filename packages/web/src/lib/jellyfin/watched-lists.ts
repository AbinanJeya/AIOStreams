import React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Sort } from '@/components/media/sort-picker';
import { useItemPages, useKey } from './queries';
import { useSession } from './session';
import type { BaseItemDto, BaseItemDtoQueryResult } from './types';

/**
 * Fork only. Favourites in two lists: what is watched to its end, with what else
 * was, favourite or not, and the rest. The server can't be asked for either, as
 * it answers a request for favourites with all of them.
 */

const PAGE = 100;
/** A lookup of titles by id answers no more than 200. */
const MAX_SHOWS = 200;

/* eslint-disable lingui/no-unlocalized-strings -- Jellyfin's names */
const TITLES = 'Movie,Series';
const PLAYED = 'Movie,Episode';
const LAST_PLAYED = 'DatePlayed';
/* eslint-enable lingui/no-unlocalized-strings */

const done = (item: BaseItemDto) => !!item.UserData?.Played;

/** Fetches the rest of a list, as only all of it can be split. */
function useWhole(pages: ReturnType<typeof useItemPages>) {
  const { data, hasNextPage, isFetchingNextPage, isError, fetchNextPage } =
    pages;
  React.useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isError, fetchNextPage]);
  const items = React.useMemo(
    () => data?.pages.flatMap((p) => p.Items ?? []) ?? [],
    [data]
  );
  return { items, whole: !!data && !hasNextPage };
}

/** What a title goes by, as a watched episode may name its show by another id. */
const names = (item: BaseItemDto) => [
  item.Id!,
  ...Object.entries(item.ProviderIds ?? {}).flatMap(([by, id]) =>
    id ? `${item.Type}|${by}|${id}`.toLowerCase() : []
  ),
];

function unique(items: BaseItemDto[]): BaseItemDto[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const all = names(item);
    const known = all.some((name) => seen.has(name));
    all.forEach((name) => seen.add(name));
    return !known;
  });
}

const read = {
  name: (i: BaseItemDto) => (i.SortName ?? i.Name ?? '').toLowerCase(),
  released: (i: BaseItemDto) =>
    i.PremiereDate ?? String(i.ProductionYear ?? ''),
  rating: (i: BaseItemDto) => i.CommunityRating ?? 0,
};

function sorted(items: BaseItemDto[], sort: Sort): BaseItemDto[] {
  // They come newest first.
  if (!(sort.key in read))
    return sort.descending ? items : [...items].reverse();
  const by = read[sort.key as keyof typeof read];
  const sign = sort.descending ? -1 : 1;
  return [...items].sort((a, b) => {
    const [x, y] = [by(a), by(b)];
    return x === y ? 0 : x < y ? -sign : sign;
  });
}

/** The favourites not watched to their end, last added first. */
export function useWatchlist(types: string, sort: Sort, enabled: boolean) {
  const favourites = useFavourites(enabled);
  const items = React.useMemo(
    () =>
      sorted(
        unique(favourites.items).filter(
          (i) => !done(i) && types.split(',').includes(i.Type ?? '')
        ),
        sort
      ),
    [favourites.items, types, sort.key, sort.descending]
  );
  return {
    items,
    loading: enabled && !favourites.whole && !favourites.isError,
    isError: favourites.isError,
  };
}

function useFavourites(enabled: boolean) {
  const pages = useItemPages('', {
    filter: 'favorite',
    types: TITLES,
    recursive: true,
    pageSize: PAGE,
    sortBy: 'DateCreated',
    descending: true,
    enabled,
  });
  return { ...useWhole(pages), isError: pages.isError };
}

/** Every film and show watched to its end, last watched first. */
export function useWatched(types: string, sort: Sort, enabled: boolean) {
  const { client, user } = useSession();
  const favourites = useFavourites(enabled);
  const playedPages = useItemPages('', {
    filter: 'played',
    types: PLAYED,
    recursive: true,
    pageSize: PAGE,
    sortBy: LAST_PLAYED,
    descending: true,
    enabled,
  });
  const played = useWhole(playedPages);

  // Only its episodes say that a show was watched, so those shows are looked up.
  const shows = React.useMemo(() => {
    if (!favourites.whole || !played.whole) return [];
    const known = new Set(favourites.items.map((i) => i.Id));
    const ids = played.items.flatMap((i) =>
      i.Type === 'Episode' && i.SeriesId && !known.has(i.SeriesId)
        ? i.SeriesId
        : []
    );
    return [...new Set(ids)].slice(0, MAX_SHOWS);
  }, [favourites.whole, favourites.items, played.whole, played.items]);
  const found = useQuery({
    queryKey: [...useKey(), 'watched-shows', shows],
    meta: { cache: 'home' },
    queryFn: async () =>
      (
        await client.get<BaseItemDtoQueryResult>('/Items', {
          userId: user.Id,
          Ids: shows.join(','),
        })
      ).Items ?? [],
    enabled: enabled && !!shows.length,
    staleTime: 5 * 60_000,
  });

  const items = React.useMemo(() => {
    const at = new Map<string, number>();
    played.items.forEach((item, i) => {
      const id = item.Type === 'Episode' ? item.SeriesId : item.Id;
      if (id && !at.has(id)) at.set(id, i);
    });
    const when = (item: BaseItemDto) => at.get(item.Id!) ?? Infinity;
    const all = unique([
      ...favourites.items,
      ...played.items.filter((i) => i.Type === 'Movie'),
      ...(found.data ?? []),
    ])
      .filter((i) => done(i) && types.split(',').includes(i.Type ?? ''))
      .sort((a, b) => (when(a) === when(b) ? 0 : when(a) - when(b)));
    return sorted(all, sort);
  }, [
    favourites.items,
    played.items,
    found.data,
    types,
    sort.key,
    sort.descending,
  ]);
  // Without the history or those shows, the favourites are still worth showing.
  const loading =
    !favourites.whole ||
    (!played.whole && !playedPages.isError) ||
    (!!shows.length && found.isPending);
  return {
    items,
    loading: enabled && loading && !favourites.isError,
    isError: favourites.isError,
  };
}
