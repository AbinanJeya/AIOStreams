// Fork only: each episode's rating from TMDB, for shows whose addon sends none.
import React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { useSetting } from '@/lib/settings';
import { device, local } from '@/lib/settings/store';

/** Kept out of `settings`, which a problem report lists in full. */
export const tmdbKey = local(device<string>('aiostreams-web-tmdb-key', ''));

const DAY = 24 * 60 * 60 * 1000;
/** Seasons TMDB adds to one answer at most. */
const PER_REQUEST = 20;
/** Days an air date may differ by: sources date an episode in their own time zone. */
const DATE_SLACK = 2;

export interface EpisodeRating {
  value: number;
  votes: number;
}

interface TmdbEpisode {
  season_number: number;
  episode_number: number;
  air_date?: string | null;
  vote_average?: number;
  vote_count?: number;
}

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
): Promise<TmdbEpisode[]> {
  const out: TmdbEpisode[] = [];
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
      const season = show[name] as { episodes?: TmdbEpisode[] } | undefined;
      for (const e of season?.episodes ?? [])
        out.push({
          season_number: e.season_number,
          episode_number: e.episode_number,
          air_date: e.air_date,
          vote_average: e.vote_average,
          vote_count: e.vote_count,
        });
    }
  }
  return out;
}

const dayOf = (date: string | null | undefined) => {
  const at = date ? Date.parse(date) : NaN;
  return Number.isNaN(at) ? undefined : Math.floor(at / DAY);
};

/**
 * TMDB often splits a show into seasons differently, anime most of all, so an
 * episode's number counts only where the air dates agree, and the date finds it otherwise.
 */
export function alignRatings(
  episodes: BaseItemDto[],
  rated: TmdbEpisode[]
): Map<string, EpisodeRating> {
  const byNumber = new Map<string, TmdbEpisode>();
  const byDay = new Map<number, TmdbEpisode[]>();
  for (const e of rated) {
    byNumber.set(`${e.season_number}:${e.episode_number}`, e);
    const day = dayOf(e.air_date);
    if (day !== undefined) byDay.set(day, [...(byDay.get(day) ?? []), e]);
  }
  const out = new Map<string, EpisodeRating>();
  for (const episode of episodes) {
    const day = dayOf(episode.PremiereDate);
    const numbered = byNumber.get(
      `${episode.ParentIndexNumber}:${episode.IndexNumber}`
    );
    const numberedDay = dayOf(numbered?.air_date);
    let match =
      day === undefined ||
      numberedDay === undefined ||
      Math.abs(day - numberedDay) <= DATE_SLACK
        ? numbered
        : undefined;
    if (!match && day !== undefined)
      for (const near of [day, day - 1, day + 1]) {
        const aired = byDay.get(near);
        if (!aired) continue;
        // Several on one day can't be told apart.
        if (aired.length === 1) match = aired[0];
        break;
      }
    if (episode.Id && match?.vote_average && match.vote_count)
      out.set(episode.Id, {
        value: match.vote_average,
        votes: match.vote_count,
      });
  }
  return out;
}

/** By episode id; empty without a key. */
export function useEpisodeRatings(
  series: BaseItemDto,
  episodes: BaseItemDto[] | undefined
): Map<string, EpisodeRating> {
  const [key] = useSetting(tmdbKey);
  const id = series.ProviderIds?.Tmdb;
  const { data } = useQuery({
    queryKey: ['tmdb-episodes', id, !!key],
    queryFn: ({ signal }) => episodesOf(key, id!, signal),
    enabled: !!key && !!id,
    staleTime: DAY,
    retry,
  });
  return React.useMemo(
    () => alignRatings(episodes ?? [], data ?? []),
    [episodes, data]
  );
}

export type KeyState =
  'none' | 'checking' | 'works' | 'refused' | 'unreachable';

export function useKeyState(): KeyState {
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
