// Fork only: each episode's rating. IMDb's from the service beside the server; where there is none
// or a season can't be matched, IMDb's from OMDb with an OMDb key, else TMDB's with a TMDB key.
import React from 'react';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { useSetting } from '@/lib/settings';
import {
  ratingsByYear,
  seasonRatings,
  useAllEpisodes,
  useImdbRatings,
} from '@/lib/imdb';
import { useEpisodes } from '@/lib/jellyfin/queries';
import { omdbKey, useImdbEpisodes } from '@/lib/omdb';
import { useTmdbEpisodes } from '@/lib/tmdb';

export const DAY = 24 * 60 * 60 * 1000;
/** Days an air date may differ by: sources date an episode in their own time zone. */
const DATE_SLACK = 2;

export interface RatedEpisode {
  season: number;
  episode: number;
  aired?: string | null;
  /** Missing where nobody has voted. */
  rating?: number;
}

/** An item whose rating was found on IMDb here, for its badge to say so. */
type ImdbRated = BaseItemDto & { RatedByImdb?: boolean };

export const ratedByImdb = (item: BaseItemDto) =>
  !!(item as ImdbRated).RatedByImdb;

export type KeyState =
  'none' | 'checking' | 'works' | 'refused' | 'limit' | 'unreachable';

const dayOf = (date: string | null | undefined) => {
  const at = date ? Date.parse(date) : NaN;
  return Number.isNaN(at) ? undefined : Math.floor(at / DAY);
};

/**
 * Sources often split a show into seasons differently, anime most of all, so an
 * episode's number counts only where the air dates agree, and the date finds it otherwise.
 */
export function alignRatings(
  episodes: BaseItemDto[],
  rated: RatedEpisode[]
): Map<string, number> {
  const byNumber = new Map<string, RatedEpisode>();
  const byDay = new Map<number, RatedEpisode[]>();
  for (const e of rated) {
    byNumber.set(`${e.season}:${e.episode}`, e);
    const day = dayOf(e.aired);
    if (day !== undefined) byDay.set(day, [...(byDay.get(day) ?? []), e]);
  }
  const out = new Map<string, number>();
  for (const episode of episodes) {
    const day = dayOf(episode.PremiereDate);
    const numbered = byNumber.get(
      `${episode.ParentIndexNumber}:${episode.IndexNumber}`
    );
    const numberedDay = dayOf(numbered?.aired);
    let match =
      day === undefined ||
      numberedDay === undefined ||
      Math.abs(day - numberedDay) <= DATE_SLACK
        ? numbered
        : undefined;
    // A special often airs beside a regular episode, whose rating isn't its own.
    if (!match && day !== undefined && episode.ParentIndexNumber !== 0)
      for (const near of [day, day - 1, day + 1]) {
        const aired = byDay.get(near);
        if (!aired) continue;
        // Several on one day can't be told apart.
        if (aired.length === 1) match = aired[0];
        break;
      }
    if (episode.Id && match?.rating) out.set(episode.Id, match.rating);
  }
  return out;
}

const unaired = (episode: BaseItemDto) =>
  !!episode.PremiereDate && Date.parse(episode.PremiereDate) > Date.now();

/** How many of a season's episodes have aired. Those to come often have no date yet. */
function airedCount(episodes: BaseItemDto[]): number {
  if (!episodes.some((e) => e.PremiereDate)) return episodes.length;
  return episodes.reduce(
    (n, e, i) => (e.PremiereDate && !unaired(e) ? i + 1 : n),
    0
  );
}

/** `episodes`, of one season, with the ratings found for them. IMDb's replace the server's own. */
export function useRatedEpisodes(
  series: BaseItemDto,
  seasons: BaseItemDto[],
  episodes: BaseItemDto[] | undefined
): BaseItemDto[] {
  const served = useImdbRatings(series.ProviderIds?.Imdb);
  // Only the newest season has episodes to come, and only its list tells which.
  const newest = seasons.reduce<BaseItemDto | undefined>(
    (a, b) => ((b.IndexNumber ?? 0) > (a?.IndexNumber ?? 0) ? b : a),
    undefined
  );
  const latest = useEpisodes(series.Id!, served ? newest?.Id : undefined).data
    ?.Items;
  const season = episodes?.[0]?.ParentIndexNumber;
  const bySize = React.useMemo(() => {
    if (!served || !latest || season == null) return undefined;
    const aired = new Map<number, number>();
    for (const s of seasons)
      if (s.IndexNumber && s.ChildCount) aired.set(s.IndexNumber, s.ChildCount);
    const out = airedCount(latest);
    if (out) aired.set(newest!.IndexNumber!, out);
    else aired.delete(newest!.IndexNumber!);
    return seasonRatings(season, aired, served);
  }, [served, latest, season, seasons, newest]);
  const byYear = bySize === null && !!season;
  const whole = useAllEpisodes(series.Id!, byYear);
  const matched = React.useMemo(
    () =>
      byYear ? whole && served && ratingsByYear(season, whole, served) : bySize,
    [byYear, bySize, whole, served, season]
  );

  // By year may leave some out, which the others may know.
  const other = served === null || matched === null || byYear;
  const omdb = !!useSetting(omdbKey)[0];
  const fromImdb = useImdbEpisodes(series.ProviderIds?.Imdb, other);
  const fromTmdb = useTmdbEpisodes(series.ProviderIds?.Tmdb, other && !omdb);
  return React.useMemo(() => {
    const items = episodes ?? [];
    // OMDb's numbers are IMDb's, whose own rating is the newer.
    const fresh = new Map(served?.map(([s, e, r]) => [`${s}:${e}`, r]));
    const dated = omdb
      ? fromImdb?.map((e) => ({
          ...e,
          rating: fresh.get(`${e.season}:${e.episode}`) ?? e.rating,
        }))
      : fromTmdb;
    const aligned = alignRatings(items, dated ?? []);
    return items.map((e): ImdbRated => {
      const own = unaired(e) ? undefined : matched?.get(e.IndexNumber ?? 0);
      const rating = own ?? aligned.get(e.Id!);
      const byImdb = !!own || omdb;
      if (!rating || (e.CommunityRating && !byImdb)) return e;
      return { ...e, CommunityRating: rating, RatedByImdb: byImdb };
    });
  }, [episodes, matched, served, fromImdb, fromTmdb, omdb]);
}
