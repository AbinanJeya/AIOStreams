import React from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { Sort } from '@/components/media/sort-picker';
import { useItemPages, useKey } from './queries';
import { useSession } from './session';
import type { BaseItemDto, BaseItemDtoQueryResult } from './types';

/**
 * Fork only. Watchlist is what was added to it, which the server keeps as
 * favourites, and what was started; Watched is every
 * film and show watched to its end. The server has neither list, and answers a
 * request for favourites with all of them, so they are put together here.
 */

const PAGE = 100;
/** A lookup of titles by id answers no more than 200. */
const LOOKUP = 100;
/** The server counts no more of what was started than it is asked for. */
const MAX_STARTED = 200;

/* eslint-disable lingui/no-unlocalized-strings -- Jellyfin's names */
const TITLES = 'Movie,Series';
const PLAYED = 'Movie,Episode';
const LAST_PLAYED = 'DatePlayed';
/* eslint-enable lingui/no-unlocalized-strings */

const done = (item: BaseItemDto) => !!item.UserData?.Played;
/** The server also counts a rating this low as a dislike, which it tells a dropped show by. */
const DISLIKED_BELOW = 6.5;
const dropped = ({ Type, UserData }: BaseItemDto) =>
  Type === 'Series' &&
  UserData?.Likes === false &&
  !(UserData.Rating != null && UserData.Rating < DISLIKED_BELOW);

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

export function unique(items: BaseItemDto[]): BaseItemDto[] {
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
  mine: (i: BaseItemDto) => i.UserData?.Rating ?? 0,
};

export function sorted(items: BaseItemDto[], sort: Sort): BaseItemDto[] {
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

/** Reads titles by their ids. */
export function useLookup() {
  const { client, user } = useSession();
  return async (ids: string[]): Promise<BaseItemDto[]> => {
    const answers = await Promise.all(
      Array.from({ length: Math.ceil(ids.length / LOOKUP) }, (_, i) =>
        client.get<BaseItemDtoQueryResult>('/Items', {
          userId: user.Id,
          Ids: ids.slice(i * LOOKUP, (i + 1) * LOOKUP).join(','),
        })
      )
    );
    return answers.flatMap((a) => a.Items ?? []);
  };
}

/** Every title added, started or watched, with what each list is made from. */
export function useTitles(enabled = true) {
  const { client, user } = useSession();
  const key = useKey();
  const lookup = useLookup();
  const addedPages = useItemPages('', {
    filter: 'favorite',
    enabled,
    types: TITLES,
    recursive: true,
    pageSize: PAGE,
    sortBy: 'DateCreated',
    descending: true,
  });
  const playedPages = useItemPages('', {
    filter: 'played',
    enabled,
    types: PLAYED,
    recursive: true,
    pageSize: PAGE,
    sortBy: LAST_PLAYED,
    descending: true,
  });
  const added = useWhole(addedPages);
  const played = useWhole(playedPages);
  const started = useQuery({
    queryKey: [...key, 'started'],
    enabled,
    meta: { cache: 'home' },
    queryFn: async () =>
      (
        await client.get<BaseItemDtoQueryResult>('/Items', {
          userId: user.Id,
          Filters: 'IsResumable',
          IncludeItemTypes: PLAYED,
          Recursive: true,
          SortBy: LAST_PLAYED,
          SortOrder: 'Descending',
          Limit: MAX_STARTED,
        })
      ).Items ?? [],
    staleTime: 5 * 60_000,
  });

  const ready =
    added.whole && (played.whole || playedPages.isError) && !started.isPending;
  // Only its episodes say that a show was watched, so those shows are looked up.
  const shows = React.useMemo(() => {
    if (!ready) return [];
    const known = new Set(added.items.map((i) => i.Id));
    const ids = [...(started.data ?? []), ...played.items].flatMap((i) =>
      i.Type === 'Episode' && i.SeriesId && !known.has(i.SeriesId)
        ? i.SeriesId
        : []
    );
    return [...new Set(ids)];
  }, [ready, added.items, started.data, played.items]);
  const found = useQuery({
    queryKey: [...key, 'watched-shows', shows],
    meta: { cache: 'home' },
    queryFn: () => lookup(shows),
    enabled: !!shows.length,
    // A title marked meanwhile changes what is asked for, not what is shown.
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
  });

  return {
    added: added.items,
    started: started.data,
    played: played.items,
    shows: found.data,
    // Without the history or those shows, what was added is still worth showing.
    loading:
      !addedPages.isError && (!ready || (!!shows.length && found.isPending)),
    isError: addedPages.isError,
  };
}

/** Puts `items` in the order their films and episodes come in `history`. */
function inOrderOf(history: BaseItemDto[], items: BaseItemDto[]) {
  const at = new Map<string, number>();
  history.forEach((item, i) => {
    const id = item.Type === 'Episode' ? item.SeriesId : item.Id;
    if (id && !at.has(id)) at.set(id, i);
  });
  const when = (item: BaseItemDto) => at.get(item.Id!) ?? Number.MAX_VALUE;
  return [...items].sort((a, b) => when(a) - when(b));
}

const films = (items: BaseItemDto[] = []) =>
  items.filter((i) => i.Type === 'Movie');

/** What was started but never added comes first, then what was added last. */
export function useWatchlist(types: string, sort: Sort) {
  const { added, started, played, shows, loading, isError } = useTitles();
  const items = React.useMemo(() => {
    const known = new Set(unique(added).flatMap(names));
    const others = [...films(started), ...(shows ?? [])].filter(
      (i) => !names(i).some((name) => known.has(name))
    );
    const all = unique([
      ...inOrderOf([...(started ?? []), ...played], others),
      ...added,
    ]);
    return sorted(
      all.filter(
        (i) =>
          !done(i) && !dropped(i) && types.split(',').includes(i.Type ?? '')
      ),
      sort
    );
  }, [added, started, played, shows, types, sort.key, sort.descending]);
  return { items, loading, isError };
}

/** Every film and show watched to its end, last watched first. */
export function useWatched(types: string, sort: Sort) {
  const { added, played, shows, loading, isError } = useTitles();
  const items = React.useMemo(() => {
    const all = unique([...added, ...films(played), ...(shows ?? [])]);
    return sorted(
      inOrderOf(
        played,
        all.filter((i) => done(i) && types.split(',').includes(i.Type ?? ''))
      ),
      sort
    );
  }, [added, played, shows, types, sort.key, sort.descending]);
  return { items, loading, isError };
}
