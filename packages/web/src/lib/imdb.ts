// Fork only: IMDb's episode ratings from `packages/imdb-ratings`, which runs beside the server.
import { useQuery } from '@tanstack/react-query';
import { useSession } from '@/lib/jellyfin/session';

/** Season, episode and rating, as IMDb numbers them. Only rated episodes are listed. */
export type ImdbRating = [season: number, episode: number, rating: number];

const HOUR = 60 * 60 * 1000;
const SERVER = /^(https?:\/\/[^/]+\/jellyfin)\/([0-9a-f-]{36})$/i;

/** Null where the server has no such service beside it, undefined until that is known. */
export function useImdbRatings(
  id: string | null | undefined
): ImdbRating[] | null | undefined {
  const { client } = useSession();
  const server = SERVER.exec(client.base);
  const { data, isError } = useQuery({
    queryKey: ['imdb-ratings', client.base, id],
    queryFn: async ({ signal }) => {
      const res = await fetch(
        `${server![1]}/imdb-ratings/${server![2]}/${id}`,
        {
          headers: { Authorization: client.authorization },
          signal,
        }
      );
      // Down for now, so asked again the next time.
      if (res.status >= 500) throw new Error(`IMDb ratings: ${res.status}`);
      if (!res.ok) return null;
      const body = (await res.json().catch(() => null)) as {
        episodes?: ImdbRating[];
      } | null;
      return body?.episodes ?? null;
    },
    enabled: !!server && !!id,
    staleTime: HOUR,
    retry: 1,
  });
  return !server || !id || isError ? null : data;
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
