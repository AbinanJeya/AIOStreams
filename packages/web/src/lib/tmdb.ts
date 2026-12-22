// Fork only: each episode's rating from TMDB, for shows whose addon sends none.
import { useQuery } from '@tanstack/react-query';
import { DAY, type KeyState, type RatedEpisode } from '@/lib/episode-ratings';
import { useSetting } from '@/lib/settings';
import { device, local } from '@/lib/settings/store';

/** Kept out of `settings`, which a problem report lists in full. */
export const tmdbKey = local(device<string>('aiostreams-web-tmdb-key', ''));

/** Seasons TMDB adds to one answer at most. */
const PER_REQUEST = 20;

class TmdbError extends Error {
  constructor(readonly status: number) {
    // eslint-disable-next-line lingui/no-unlocalized-strings -- for developers
    super(`TMDB answered ${status}`);
  }
}

/** Takes either of the two keys TMDB gives: the short one, or the long access token. */
async function ask<T>(
  key: string,
  path: string,
  params: Record<string, string>,
  signal?: AbortSignal
): Promise<T> {
  const token = key.startsWith('eyJ');
  const query = new URLSearchParams(
    token ? params : { ...params, api_key: key }
  );
  const res = await fetch(`https://api.themoviedb.org/3${path}?${query}`, {
    signal,
    headers: token ? { Authorization: `Bearer ${key}` } : undefined,
  });
  if (!res.ok) throw new TmdbError(res.status);
  return res.json() as Promise<T>;
}

/** A refused key stays refused, and a show TMDB lacks stays missing. */
const retry = (count: number, error: Error) =>
  count < 2 && !(error instanceof TmdbError && error.status < 429);

async function episodesOf(
  key: string,
  id: string,
  signal: AbortSignal
): Promise<RatedEpisode[]> {
  const out: RatedEpisode[] = [];
  let last = 0;
  for (let from = 0; from <= last; from += PER_REQUEST) {
    const seasons = Array.from(
      { length: PER_REQUEST },
      (_, i) => `season/${from + i}`
    );
    const show = await ask<
      { seasons?: { season_number: number }[] } & Record<string, unknown>
    >(key, `/tv/${id}`, { append_to_response: seasons.join(',') }, signal);
    last = Math.max(0, ...(show.seasons ?? []).map((s) => s.season_number));
    for (const name of seasons) {
      const season = show[name] as
        | {
            episodes?: {
              season_number: number;
              episode_number: number;
              air_date?: string | null;
              vote_average?: number;
              vote_count?: number;
            }[];
          }
        | undefined;
      for (const e of season?.episodes ?? [])
        out.push({
          season: e.season_number,
          episode: e.episode_number,
          aired: e.air_date,
          rating: e.vote_count ? e.vote_average : undefined,
        });
    }
  }
  return out;
}

/** Nothing without a key. */
export function useTmdbEpisodes(
  id: string | null | undefined,
  enabled: boolean
): RatedEpisode[] | undefined {
  const [key] = useSetting(tmdbKey);
  return useQuery({
    queryKey: ['tmdb-episodes', id, !!key],
    queryFn: ({ signal }) => episodesOf(key, id!, signal),
    enabled: enabled && !!key && !!id,
    staleTime: DAY,
    retry,
  }).data;
}

export function useTmdbKeyState(): KeyState {
  const [key] = useSetting(tmdbKey);
  const check = useQuery({
    queryKey: ['tmdb-key', key],
    queryFn: ({ signal }) => ask(key, '/configuration', {}, signal),
    enabled: !!key,
    staleTime: DAY,
    retry,
  });
  if (!key) return 'none';
  if (check.isPending) return 'checking';
  if (!check.error) return 'works';
  return check.error instanceof TmdbError && check.error.status < 429
    ? 'refused'
    : 'unreachable';
}
