// Fork only: finds films and shows by what they are, from IMDb's data files in the service beside
// the server (`packages/imdb-ratings`), which the server then fills in as its own titles.
import { ph, t } from '@lingui/core/macro';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { imdbService } from '@/lib/imdb';
import { useKey } from '@/lib/jellyfin/queries';
import { useSession } from '@/lib/jellyfin/session';
import type { JellyfinClient } from '@/lib/jellyfin/client';
import type { BaseItemDto, BaseItemDtoQueryResult } from '@/lib/jellyfin/types';
import { genreName } from '@/lib/format';
import { tagName } from '@/lib/languages';

/** What to find, as the page's address has it. Anything left out is not asked for. */
export interface Find {
  type?: 'series';
  genre?: string;
  language?: string;
  /** A year, or a first and a last one: `1990-1999`, `-1949`. */
  year?: string;
  rating?: string;
  /** In minutes, as the years are: `-90`, `120-`. */
  length?: string;
  sort?: string;
  /** Offers what was watched already too. */
  watched?: 'all';
}

const NAMES = [
  'type',
  'genre',
  'language',
  'year',
  'rating',
  'length',
  'sort',
  'watched',
] as const satisfies (keyof Find)[];

export function readFind(search: string): Find {
  const params = new URLSearchParams(search);
  return Object.fromEntries(
    NAMES.flatMap((name) => {
      const value = params.get(name);
      return value ? [[name, value]] : [];
    })
  );
}

export function writeFind(find: Find): string {
  const params = new URLSearchParams();
  for (const name of NAMES) {
    const value = find[name];
    if (value) params.set(name, value);
  }
  return params.toString();
}

/* eslint-disable lingui/no-unlocalized-strings -- IMDb's own names, shown by `genreName` */

/** Not one of IMDb's: Japanese animation. */
export const ANIME = 'Anime';

/** IMDb's own, by their names there. */
export const GENRES = [
  'Action',
  'Adventure',
  'Animation',
  'Biography',
  'Comedy',
  'Crime',
  'Documentary',
  'Drama',
  'Family',
  'Fantasy',
  'History',
  'Horror',
  'Music',
  'Musical',
  'Mystery',
  'Romance',
  'Sci-Fi',
  'Sport',
  'Thriller',
  'War',
  'Western',
];

/* eslint-enable lingui/no-unlocalized-strings */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** A page of them is asked for as two questions, as AIOMetadata answers for 25 ids at most. */
const PER_QUESTION = 24;
const PAGE = 2 * PER_QUESTION;
/** How far down the list a random pick comes from: past it are titles few have heard of. */
const RANDOM_FROM = 480;

const span = (value: string | undefined): [string, string] => {
  const [from = '', to = from] = (value ?? '').split('-');
  return [from, to];
};

function question(find: Find, start: number, limit: number): string {
  const anime = find.genre === ANIME;
  const [from, to] = span(find.year);
  const [shortest, longest] = span(find.length);
  const asked = {
    type: find.type ?? 'movie',
    // eslint-disable-next-line lingui/no-unlocalized-strings -- IMDb's name
    genre: anime ? 'Animation' : find.genre,
    language: anime ? 'ja' : find.language,
    from,
    to,
    rating: find.rating && String(Math.round(Number(find.rating) * 10)),
    shortest,
    longest,
    sort: find.sort,
    start: String(start),
    limit: String(limit),
  };
  return new URLSearchParams(
    Object.entries(asked).filter((e): e is [string, string] => !!e[1])
  ).toString();
}

async function ask<T>(
  client: JellyfinClient,
  path: string,
  signal?: AbortSignal
): Promise<T | null> {
  const res = await fetch(`${imdbService(client)}/${path}`, {
    headers: { Authorization: client.authorization },
    signal,
  });
  // An older service, or none, has no such address.
  if (res.status === 404) return null;
  // eslint-disable-next-line lingui/no-unlocalized-strings -- for developers
  if (!res.ok) throw new Error(`IMDb titles: ${res.status}`);
  return res.json().catch(() => null) as Promise<T | null>;
}

interface Found {
  total: number;
  /** IMDb's ids, in order. */
  titles: string[];
}

/** The server's own titles for these, in the same order, without those it doesn't know. */
async function filledIn(
  client: JellyfinClient,
  userId: string | undefined,
  find: Find,
  ids: string[],
  signal?: AbortSignal
): Promise<BaseItemDto[]> {
  const questions: string[][] = [];
  for (let i = 0; i < ids.length; i += PER_QUESTION)
    questions.push(ids.slice(i, i + PER_QUESTION));
  const answers = await Promise.all(
    questions.map((part) =>
      client.get<BaseItemDtoQueryResult>(
        '/Items',
        {
          userId,
          Recursive: true,
          IncludeItemTypes: find.type === 'series' ? 'Series' : 'Movie',
          AnyProviderIdEquals: part.map((id) => `imdb.${id}`),
        },
        signal
      )
    )
  );
  const items = new Map(
    answers
      .flatMap((a) => a.Items ?? [])
      .map((item) => [item.ProviderIds?.Imdb, item])
  );
  return ids.flatMap((id) => items.get(id) ?? []);
}

/**
 * The languages there are titles in, those with the most first. Null where the server has no such
 * service, undefined until that is known.
 */
export function useFinderLanguages(): string[] | null | undefined {
  const { client } = useSession();
  const service = imdbService(client);
  const { data, isError } = useQuery({
    queryKey: ['imdb-languages', client.base],
    queryFn: async ({ signal }) => {
      const answer = await ask<{ languages?: [string, number][] }>(
        client,
        'titles/languages',
        signal
      );
      return answer?.languages?.map(([code]) => code) ?? null;
    },
    enabled: !!service,
    // A service just set up has none for its first minutes.
    staleTime: ({ state }) => (state.data?.length ? HOUR : MINUTE),
    retry: 1,
  });
  return !service || (isError && !data) ? null : data;
}

export function useFound(find: Find) {
  const { client, user } = useSession();
  return useInfiniteQuery({
    queryKey: [...useKey(), 'finder', question(find, 0, PAGE)],
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) => {
      const found = await ask<Found>(
        client,
        `titles?${question(find, pageParam, PAGE)}`,
        signal
      );
      const { total = 0, titles = [] } = found ?? {};
      return {
        total,
        end: pageParam + titles.length,
        Items: await filledIn(client, user.Id, find, titles, signal),
      };
    },
    getNextPageParam: (last, _, start) =>
      last.end > start && last.end < last.total ? last.end : undefined,
    staleTime: ({ state }) => (state.data?.pages[0]?.total ? HOUR : MINUTE),
  });
}

export const isWatched = (item: BaseItemDto) => !!item.UserData?.Played;

/** Titles from anywhere near the top of the list, for a random pick. */
export async function randomTitles(
  client: JellyfinClient,
  userId: string | undefined,
  find: Find,
  total: number
): Promise<BaseItemDto[]> {
  const last = Math.max(0, Math.min(total, RANDOM_FROM) - PER_QUESTION);
  const start = Math.floor(Math.random() * (last + 1));
  const found = await ask<Found>(
    client,
    `titles?${question(find, start, PER_QUESTION)}`
  );
  const items = await filledIn(client, userId, find, found?.titles ?? []);
  return find.watched ? items : items.filter((item) => !isWatched(item));
}

export interface Choice {
  value: string | undefined;
  label: string;
}

export function yearText(value: string): string {
  const [from, to] = span(value);
  if (!from) return t`Before ${ph({ year: Number(to) + 1 })}`;
  return from === to ? from : t`${from}s`;
}

export function ratingText(value: string): string {
  return `${value}+`;
}

export function lengthText(value: string): string {
  const [from, to] = span(value);
  const total = Number(from || to);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  const text = !hours
    ? t`${minutes} min`
    : minutes
      ? t`${hours} h ${minutes} min`
      : t`${hours} h`;
  return from ? t`Over ${text}` : t`Under ${text}`;
}

export function sortChoices(): Choice[] {
  return [
    { value: undefined, label: t`Popular now` },
    { value: 'best', label: t`Best rated` },
    { value: 'newest', label: t`Newest` },
    { value: 'voted', label: t`Most rated` },
  ];
}

/** What a saved search is called: everything it asks for. */
export function findText(find: Find): string {
  const sort = find.sort && sortChoices().find((s) => s.value === find.sort);
  return [
    find.language && (tagName(find.language) ?? find.language),
    find.genre && genreName(find.genre),
    find.type ? t`Shows` : t`Movies`,
    find.year && yearText(find.year),
    find.rating && ratingText(find.rating),
    find.length && lengthText(find.length),
    sort && sort.label,
  ]
    .filter(Boolean)
    .join(' · ');
}
