// Fork only: IMDb's episode ratings from `packages/imdb-ratings`, which runs beside the server.
import { useQuery } from '@tanstack/react-query';
import type { BaseItemDto } from '@aiostreams/core';
import type { JellyfinClient } from '@/lib/jellyfin/client';
import { useSession } from '@/lib/jellyfin/session';

/** As IMDb numbers them, with the year each came out, 0 if unknown. Only rated ones are listed. */
export type ImdbRating = [
  season: number,
  episode: number,
  rating: number,
  year?: number,
];

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const SERVER = /^(https?:\/\/[^/]+\/jellyfin)\/([0-9a-f-]{36})$/i;

/** The service's address for whoever is signed in, or undefined on a server that can't have one. */
export function imdbService(client: JellyfinClient): string | undefined {
  const server = SERVER.exec(client.base);
  return server ? `${server[1]}/imdb-ratings/${server[2]}` : undefined;
}

/** Null where the server has no such service beside it, undefined until that is known. */
export function useImdbRatings(
  id: string | null | undefined
): ImdbRating[] | null | undefined {
  const { client } = useSession();
  const service = imdbService(client);
  const { data, isError } = useQuery({
    queryKey: ['imdb-ratings', client.base, id],
    queryFn: async ({ signal }) => {
      const res = await fetch(`${service}/${id}`, {
        headers: { Authorization: client.authorization },
        signal,
      });
      // Down for now, so asked again the next time.
      if (res.status >= 500) throw new Error(`IMDb ratings: ${res.status}`);
      if (!res.ok) return null;
      const body = (await res.json().catch(() => null)) as {
        episodes?: ImdbRating[];
      } | null;
      return body?.episodes ?? null;
    },
    enabled: !!service && !!id,
    // A new episode's comes at any time, and the service beside the server is quick to ask.
    staleTime: 5 * MINUTE,
    retry: 1,
  });
  return !service || !id || isError ? null : data;
}

/** Every episode of a show, specials included. */
export function useAllEpisodes(
  seriesId: string,
  enabled: boolean
): BaseItemDto[] | undefined {
  const { client, user } = useSession();
  return useQuery({
    queryKey: ['imdb-all-episodes', client.base, user.Id, seriesId],
    queryFn: ({ signal }) =>
      client.get<{ Items?: BaseItemDto[] }>(
        `/Shows/${seriesId}/Episodes`,
        { userId: user.Id },
        signal
      ),
    enabled,
    staleTime: HOUR,
  }).data?.Items;
}

/** How many episodes a season has, by its number, specials left out. */
export type SeasonSizes = Map<number, number>;

/** An episode IMDb numbers 0 is a special it keeps with its season. */
function sizesOf(ratings: ImdbRating[]): SeasonSizes {
  const sizes: SeasonSizes = new Map();
  for (const [season, episode] of ratings)
    if (season > 0 && episode > 0)
      sizes.set(season, Math.max(sizes.get(season) ?? 0, episode));
  return sizes;
}

const sum = (sizes: SeasonSizes, before = Infinity) =>
  [...sizes].reduce((n, [season, size]) => (season < before ? n + size : n), 0);

const last = (sizes: SeasonSizes) => Math.max(...sizes.keys());

/** Newest episodes IMDb may not have a rating for yet. */
const LAG = 3;

/**
 * A season's ratings by the server's episode numbers, or null where which episode is which
 * isn't certain. The two often split a show into seasons differently, anime most of all, and
 * IMDb's data has no air dates, so the seasons' sizes tell. `aired` leaves out what hasn't aired.
 */
export function seasonRatings(
  season: number,
  aired: SeasonSizes,
  ratings: ImdbRating[]
): Map<number, number> | null {
  const theirs = sizesOf(ratings);
  if (season < 1 || !theirs.size || !aired.has(season)) return null;
  const numbered = () =>
    new Map(ratings.filter((r) => r[0] === season).map((r) => [r[1], r[2]]));
  const same = (n: number) => aired.get(n) === theirs.get(n);

  // Alike up to this season, which may still be airing.
  const alike = [...aired.keys(), ...theirs.keys()].every(
    (n) => n >= season || same(n)
  );
  const newest = season === last(aired) && season === last(theirs);
  if (alike && (same(season) || newest)) return numbered();

  // The same episodes cut into other seasons: counted from the first one.
  const behind = sum(aired) - sum(theirs);
  const cut = sum(aired, last(aired));
  const shared = [...theirs.keys()].some((n) => sum(theirs, n) === cut);
  if (behind === 0 || (behind > 0 && behind <= LAG && shared)) {
    const from = sum(aired, season);
    const out = new Map<number, number>();
    for (const [s, episode, rating] of ratings) {
      const at = sum(theirs, s) + episode - from;
      if (s > 0 && episode > 0 && at > 0 && at <= aired.get(season)!)
        out.set(at, rating);
    }
    return out;
  }

  // The same seasons, of which some count a double episode once.
  const seasons = [...aired.keys()];
  return seasons.length === theirs.size &&
    seasons.every((n) => theirs.has(n)) &&
    same(season)
    ? numbered()
    : null;
}

type Dated = Pick<
  BaseItemDto,
  'ParentIndexNumber' | 'IndexNumber' | 'PremiereDate'
>;

const DAY = 24 * HOUR;

/**
 * A season's ratings where only the years tell: one list has an episode the other doesn't, such
 * as a crossover the server keeps with the specials. A year with as many episodes in both is
 * matched in order. One in which IMDb has more is too once the specials that aired in weeks
 * without an episode make up the difference, and is left out otherwise. `episodes` is the whole
 * show. Null where the years don't fit at all.
 */
export function ratingsByYear(
  season: number,
  episodes: Dated[],
  ratings: ImdbRating[]
): Map<number, number> | null {
  const time = (e: Dated) => Date.parse(e.PremiereDate ?? '');
  const year = (e: Dated) => new Date(time(e)).getUTCFullYear();
  const inOrder = (list: number[]) =>
    list.every((n, i) => n > 0 && (i === 0 || n >= list[i - 1]!));

  const theirs = ratings
    .filter((r) => r[0] > 0 && r[1] > 0)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  // An episode without a rating isn't listed, and would shift those after it.
  const whole = theirs.every(
    (r, i) => r[1] === (theirs[i - 1]?.[0] === r[0] ? theirs[i - 1]![1] + 1 : 1)
  );
  const all = episodes
    .filter((e) => (e.ParentIndexNumber ?? 0) > 0)
    .sort(
      (a, b) =>
        a.ParentIndexNumber! - b.ParentIndexNumber! ||
        (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0)
    );
  const ours = all.slice(
    0,
    all.reduce((n, e, i) => (time(e) <= Date.now() ? i + 1 : n), 0)
  );
  if (
    season < 1 ||
    !whole ||
    !inOrder(theirs.map((r) => r[3] ?? 0)) ||
    !inOrder(ours.map(year))
  )
    return null;

  const years = [...new Set([...theirs.map((r) => r[3]!), ...ours.map(year)])];
  const parts = years.map((y) => {
    const imdb = theirs.filter((r) => r[3] === y);
    const own = ours.filter((e) => year(e) === y);
    return { y, imdb, own, more: imdb.length - own.length };
  });
  // More in one year and fewer in another is as likely an episode with the wrong year.
  if (parts.some((p) => p.more > 0) && parts.some((p) => p.more < 0))
    return null;

  const out = new Map<number, number>();
  for (const { y, imdb, own, more } of parts) {
    let list = own;
    if (more > 0) {
      const between = episodes.filter(
        (e) =>
          e.ParentIndexNumber === 0 &&
          year(e) === y &&
          ours.every((o) => Math.abs(time(o) - time(e)) > 3 * DAY)
      );
      if (between.length !== more || !inOrder(own.map(time))) continue;
      list = [...own, ...between].sort((a, b) => time(a) - time(b));
    }
    if (list.length !== imdb.length) continue;
    list.forEach((e, i) => {
      if (e.ParentIndexNumber === season) out.set(e.IndexNumber!, imdb[i]![2]);
    });
  }
  return out;
}
