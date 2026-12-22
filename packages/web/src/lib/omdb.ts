// Fork only: IMDb's episode ratings, from OMDb, which hands them out a season at a time.
import { useQuery } from '@tanstack/react-query';
import { DAY, type KeyState, type RatedEpisode } from '@/lib/episode-ratings';
import { useSetting } from '@/lib/settings';
import { device, local } from '@/lib/settings/store';

/** Kept out of `settings`, which a problem report lists in full. */
export const omdbKey = local(device<string>('aiostreams-web-omdb-key', ''));

interface OmdbSeason {
  totalSeasons?: string;
  Episodes?: { Episode: string; Released: string; imdbRating: string }[];
}

class OmdbError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }

  /** A free key answers 1,000 times a day, then is refused until the next. */
  get limit(): boolean {
    return /limit/i.test(this.message);
  }
}

/** A title or season it lacks is an answer without episodes, not an error. */
async function ask(
  key: string,
  params: Record<string, string>,
  signal?: AbortSignal
): Promise<OmdbSeason> {
  const query = new URLSearchParams({ ...params, apikey: key });
  const res = await fetch(`https://www.omdbapi.com/?${query}`, { signal });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      Error?: string;
    } | null;
    throw new OmdbError(res.status, body?.Error ?? '');
  }
  return res.json() as Promise<OmdbSeason>;
}

const retry = (count: number, error: Error) =>
  count < 2 && !(error instanceof OmdbError && error.status < 500);

async function episodesOf(
  key: string,
  id: string,
  signal: AbortSignal
): Promise<RatedEpisode[]> {
  const season = (n: number) => ask(key, { i: id, Season: String(n) }, signal);
  const first = await season(1);
  const total = Number(first.totalSeasons) || 1;
  const rest = await Promise.all(
    Array.from({ length: total - 1 }, (_, i) => season(i + 2))
  );
  return [first, ...rest].flatMap((answer, i) =>
    (answer.Episodes ?? []).map((e) => ({
      season: i + 1,
      episode: Number(e.Episode),
      // "N/A" where it isn't known, for either.
      aired: e.Released,
      rating: Number(e.imdbRating) || undefined,
    }))
  );
}

/** Nothing without a key. */
export function useImdbEpisodes(
  id: string | null | undefined,
  enabled: boolean
): RatedEpisode[] | undefined {
  const [key] = useSetting(omdbKey);
  return useQuery({
    queryKey: ['imdb-episodes', id, !!key],
    queryFn: ({ signal }) => episodesOf(key, id!, signal),
    enabled: enabled && !!key && !!id,
    staleTime: DAY,
    // Each season asked for counts towards the key's daily limit.
    gcTime: DAY,
    retry,
  }).data;
}

export function useOmdbKeyState(): KeyState {
  const [key] = useSetting(omdbKey);
  const check = useQuery({
    queryKey: ['omdb-key', key],
    // Any title does.
    queryFn: ({ signal }) => ask(key, { i: 'tt0903747' }, signal),
    enabled: !!key,
    staleTime: DAY,
    retry,
  });
  if (!key) return 'none';
  if (check.isPending) return 'checking';
  if (!check.error) return 'works';
  if (!(check.error instanceof OmdbError)) return 'unreachable';
  if (check.error.limit) return 'limit';
  return check.error.status < 500 ? 'refused' : 'unreachable';
}
