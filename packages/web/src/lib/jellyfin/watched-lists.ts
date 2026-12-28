import React from 'react';
import {
  hashKey,
  keepPreviousData,
  useQuery,
  useQueryClient,
  type QueryFunctionContext,
} from '@tanstack/react-query';
import { saving } from '@/lib/cache';
import { readQuery } from '@/lib/cache/store';
import type { Sort } from '@/components/media/sort-picker';
import { progressOf } from '@/lib/format';
import { isAnime } from '@/lib/playback/upscaling';
import { useKey } from './queries';
import { useSession } from './session';
import type { BaseItemDto, BaseItemDtoQueryResult } from './types';

/**
 * Fork only. Watchlist is what was added to it, which the server keeps as
 * favourites, until it is started; Watching is what was started, added or not;
 * Watched is every film and show watched to its end. The server has none of these
 * lists, and answers a request for favourites with all of them, so they are put
 * together here.
 */

/** The most the server answers at once; it may be set to less. */
const PAGE = 500;
/** Enough of the history to find what was watched since it was last read. */
const LATEST = 100;
/** How long the rest of the history is taken as it was kept. */
const KEPT_FOR = 7 * 24 * 60 * 60_000;
const AT_ONCE = 4;
/** A lookup of titles by id answers no more than 200. */
const LOOKUP = 100;
/** The server counts no more of what was started than it is asked for. */
const MAX_STARTED = 200;

/* eslint-disable lingui/no-unlocalized-strings -- Jellyfin's names */
const TITLES = 'Movie,Series';
const PLAYED = 'Movie,Episode';
const FILMS = 'Movie';
const LAST_PLAYED = 'DatePlayed';
/* eslint-enable lingui/no-unlocalized-strings */

/** The tabs of each list: everything, or films, shows and anime, each apart from the others. */
export type Kind =
  'all' | 'movies' | 'shows' | 'anime' | 'anime-films' | 'anime-series';

export function isKind(item: BaseItemDto, kind: Kind): boolean {
  if (item.Type !== 'Movie' && item.Type !== 'Series') return false;
  if (kind === 'all') return true;
  const film = item.Type === 'Movie';
  if (isAnime(item))
    return kind === 'anime' || kind === (film ? 'anime-films' : 'anime-series');
  return kind === (film ? 'movies' : 'shows');
}

const NONE: BaseItemDto[] = [];

const done = (item: BaseItemDto) => !!item.UserData?.Played;
/** The server also counts a rating this low as a dislike, which it tells a dropped show by. */
const DISLIKED_BELOW = 6.5;
const dropped = ({ Type, UserData }: BaseItemDto) =>
  Type === 'Series' &&
  UserData?.Likes === false &&
  !(UserData.Rating != null && UserData.Rating < DISLIKED_BELOW);

type Page = { Items: BaseItemDto[]; TotalRecordCount: number };
/** The history as it is kept, down to its titles. */
type History = Page & {
  /** The ids the server's own list began with. */
  head?: string[];
  /** When all of it was last read. */
  readAt?: number;
};
type Read = (start: number, limit: number) => Promise<Page>;

const underWay = new Map<string, Promise<unknown>>();

/**
 * Has a query wait for its read already under way, which it can't tell by itself
 * when that goes on behind a saved copy. One marked as changed since reads again.
 */
export function once<T>(read: () => Promise<T>) {
  return ({ queryKey, client }: QueryFunctionContext): Promise<T> => {
    const id = hashKey(queryKey);
    const last = underWay.get(id) as Promise<T> | undefined;
    if (last && !client.getQueryState(queryKey)?.isInvalidated) return last;
    const next = read().finally(() => {
      if (underWay.get(id) === next) underWay.delete(id);
    });
    underWay.set(id, next);
    return next;
  };
}

/** Reads all of a list, several parts at once, after its `first` part. */
async function rest(read: Read, first: Page): Promise<BaseItemDto[]> {
  const step = first.Items.length;
  const total = first.TotalRecordCount;
  if (!step || step >= total) return first.Items;
  const starts = Array.from(
    { length: Math.ceil(total / step) - 1 },
    (_, i) => (i + 1) * step
  );
  const parts: BaseItemDto[][] = [];
  let next = 0;
  const work = async () => {
    while (next < starts.length) {
      const at = next++;
      const start = starts[at];
      const { Items } = await read(start, step);
      // A part is short when the server could not read some titles just then,
      // and those after them move up.
      const end = start + Items.length;
      const short = Items.length < step && end < total;
      parts[at] = short ? [...Items, ...(await read(end, step)).Items] : Items;
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return [first.Items, ...parts].flat();
}

/** The films watched and one episode of each show, as only its show and when matter of those. */
function titlesOf(history: BaseItemDto[]): BaseItemDto[] {
  const seen = new Set<string>();
  return history.flatMap((item) => {
    const episode = item.Type === 'Episode';
    const id = episode ? item.SeriesId : item.Id;
    if (!id || seen.has(id)) return [];
    seen.add(id);
    if (!episode) return item;
    const { Id, Type, UserData } = item;
    const { Key = '', ItemId, LastPlayedDate } = UserData ?? {};
    const seenAt = { Key, ItemId, LastPlayedDate };
    return { Id, Type, SeriesId: id, UserData: seenAt };
  });
}

const idsOf = (items: BaseItemDto[]) => items.map((i) => i.Id!);

/**
 * How many of `latest` were watched since `kept` was read, or null when that
 * isn't all that changed: past what is new, the list must go on as it began.
 */
function addedSince(kept: History, latest: Page): number | null {
  const { head } = kept;
  const added = latest.TotalRecordCount - kept.TotalRecordCount;
  if (!head?.length || added < 0 || added >= latest.Items.length) return null;
  const same = idsOf(latest.Items.slice(added, added + head.length));
  return same.every((id, i) => id === head[i]) ? added : null;
}

/**
 * Reads the history. All of it takes many large answers, so only its start is
 * read when the rest is as it was `kept`, and the films, for their ratings.
 */
async function readHistory(
  all: Read,
  films: Read,
  kept: History | null | undefined
): Promise<History> {
  if (kept?.readAt && Date.now() - kept.readAt < KEPT_FOR) {
    const [latest, watched] = await Promise.all([
      all(0, LATEST),
      films(0, PAGE).then((first) => rest(films, first)),
    ]);
    const added = addedSince(kept, latest);
    if (added !== null) {
      const now = new Map(watched.map((film) => [film.Id, film]));
      const titles = titlesOf([...latest.Items, ...kept.Items]);
      return {
        Items: titles.map((i) => now.get(i.Id) ?? i),
        TotalRecordCount: latest.TotalRecordCount,
        head: [...idsOf(latest.Items.slice(0, added)), ...kept.head!].slice(
          0,
          PAGE
        ),
        readAt: kept.readAt,
      };
    }
  }
  const readAt = Date.now();
  const first = await all(0, PAGE);
  return {
    Items: titlesOf(await rest(all, first)),
    TotalRecordCount: first.TotalRecordCount,
    head: idsOf(first.Items),
    readAt,
  };
}

/** What a title goes by, as a watched episode may name its show by another id. */
export const names = (item: BaseItemDto) => [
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
  progress: (i: BaseItemDto) => progressOf(i) ?? 0,
};

export function sorted(items: BaseItemDto[], sort: Sort): BaseItemDto[] {
  // They come newest first.
  if (!(sort.key in read))
    return sort.descending ? items : [...items].reverse();
  const by = read[sort.key as keyof typeof read];
  const sign = sort.descending ? -1 : 1;
  return [...items].sort((a, b) => {
    const [x, y] = [by(a), by(b)];
    // What wasn't started comes last either way round.
    if (sort.key === 'progress' && (!x || !y)) return x ? -1 : y ? 1 : 0;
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
export function useTitles() {
  const { client, user } = useSession();
  const key = useKey();
  const queryClient = useQueryClient();
  const lookup = useLookup();
  const list =
    (Filters: string, IncludeItemTypes: string, SortBy: string) =>
    async (StartIndex: number, Limit: number): Promise<Page> => {
      const page = await client.get<BaseItemDtoQueryResult>('/Items', {
        userId: user.Id,
        Filters,
        IncludeItemTypes,
        Recursive: true,
        SortBy,
        SortOrder: 'Descending',
        StartIndex,
        Limit,
        EnableTotalRecordCount: true,
      });
      return {
        Items: page.Items ?? [],
        TotalRecordCount: page.TotalRecordCount ?? 0,
      };
    };
  const added = useQuery({
    queryKey: [...key, 'added-titles'],
    meta: { cache: 'home' },
    queryFn: once(async () => {
      const read = list('IsFavorite', TITLES, 'DateCreated');
      return rest(read, await read(0, PAGE));
    }),
    staleTime: 5 * 60_000,
  });
  const playedKey = [...key, 'played-titles-dated'];
  const played = useQuery({
    queryKey: playedKey,
    meta: { cache: 'home' },
    queryFn: once(async () => {
      const kept =
        queryClient.getQueryData<History>(playedKey) ??
        (saving('home')
          ? await readQuery(hashKey(playedKey)).catch(() => null)
          : null
        )?.data;
      return readHistory(
        list('IsPlayed', PLAYED, LAST_PLAYED),
        list('IsPlayed', FILMS, LAST_PLAYED),
        kept as History | null | undefined
      );
    }),
    staleTime: 5 * 60_000,
  });
  const started = useQuery({
    queryKey: [...key, 'started'],
    meta: { cache: 'home' },
    queryFn: once(
      async () =>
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
        ).Items ?? []
    ),
    staleTime: 5 * 60_000,
  });

  const addedItems = added.data ?? NONE;
  const playedItems = played.data?.Items ?? NONE;
  const ready = !!added.data && !played.isPending && !started.isPending;
  // Only its episodes say that a show was watched, so those shows are looked up.
  const shows = React.useMemo(() => {
    if (!ready) return [];
    const known = new Set(addedItems.map((i) => i.Id));
    const ids = [...(started.data ?? []), ...playedItems].flatMap((i) =>
      i.Type === 'Episode' && i.SeriesId && !known.has(i.SeriesId)
        ? i.SeriesId
        : []
    );
    return [...new Set(ids)];
  }, [ready, addedItems, started.data, playedItems]);
  const found = useQuery({
    queryKey: [...key, 'watched-shows', shows],
    meta: { cache: 'home' },
    queryFn: once(() => lookup(shows)),
    enabled: !!shows.length,
    // A title marked meanwhile changes what is asked for, not what is shown.
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
  });

  return {
    added: addedItems,
    started: started.data,
    played: playedItems,
    // With none to look up, the last ones found would stay.
    shows: shows.length ? found.data : NONE,
    // Without the history or those shows, what was added is still worth showing.
    loading:
      !(added.isError && !added.data) &&
      (!ready || (!!shows.length && found.isPending)),
    isError: added.isError && !added.data,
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

const lastPlayed = (item: BaseItemDto) => item.UserData?.LastPlayedDate ?? '';

/** How often each title being watched again was watched before, by its id. */
export type Rewatches = ReadonlyMap<string, number>;

/**
 * With `begun`, what was started and isn't watched to its end, or is being
 * watched again, last watched first; without, what was added and not started
 * yet, last added first.
 */
export function useWatchlist(begun: boolean, kind: Kind, sort: Sort) {
  const { added, started, played, shows, loading, isError } = useTitles();
  const { items, rewatches } = React.useMemo(() => {
    const history = [...(started ?? []), ...played].sort((a, b) => {
      const [x, y] = [lastPlayed(a), lastPlayed(b)];
      return x === y ? 0 : x < y ? 1 : -1;
    });
    const others = [...films(started), ...(shows ?? [])];
    const known = new Set([
      ...others.flatMap(names),
      ...history.flatMap((i) => i.SeriesId ?? []),
    ]);
    const isBegun = (item: BaseItemDto) =>
      !!progressOf(item) || names(item).some((name) => known.has(name));
    // A show doesn't say how often it was watched, but the episode started does.
    const again = new Map<string, number>();
    for (const { Id, Type, SeriesId, UserData } of started ?? []) {
      const id = Type === 'Episode' ? SeriesId : Id;
      if (id && !again.has(id)) again.set(id, UserData?.PlayCount || 1);
    }
    for (const item of others) {
      const times = again.get(item.Id!);
      if (times) names(item).forEach((name) => again.set(name, times));
    }
    const rewatches = new Map<string, number>();
    const all = unique([...added, ...others]).filter((i) => {
      if (dropped(i) || !isKind(i, kind)) return false;
      if (!done(i)) return isBegun(i) === begun;
      const times = again.get(names(i).find((name) => again.has(name))!);
      if (!begun || !times) return false;
      rewatches.set(i.Id!, times);
      return true;
    });
    return {
      items: sorted(begun ? inOrderOf(history, all) : all, sort),
      rewatches: rewatches as Rewatches,
    };
  }, [begun, added, started, played, shows, kind, sort.key, sort.descending]);
  return { items, rewatches, loading, isError };
}

/** Every film and show watched to its end, last watched first. */
export function useWatched(kind: Kind, sort: Sort) {
  const { added, played, shows, loading, isError } = useTitles();
  const items = React.useMemo(() => {
    const all = unique([...added, ...films(played), ...(shows ?? [])]);
    return sorted(
      inOrderOf(
        played,
        all.filter((i) => done(i) && isKind(i, kind))
      ),
      sort
    );
  }, [added, played, shows, kind, sort.key, sort.descending]);
  return { items, loading, isError };
}
