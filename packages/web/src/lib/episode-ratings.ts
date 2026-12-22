// Fork only: each episode's rating, for shows whose addon sends none. From IMDb with an OMDb
// key, else from TMDB with a TMDB key.
import React from 'react';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { useSetting } from '@/lib/settings';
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

/** `episodes` with the ratings found for them. IMDb's replace the server's own. */
export function useRatedEpisodes(
  series: BaseItemDto,
  episodes: BaseItemDto[] | undefined
): BaseItemDto[] {
  const imdb = !!useSetting(omdbKey)[0];
  const fromImdb = useImdbEpisodes(series.ProviderIds?.Imdb);
  const fromTmdb = useTmdbEpisodes(series.ProviderIds?.Tmdb, !imdb);
  const rated = imdb ? fromImdb : fromTmdb;
  return React.useMemo(() => {
    const items = episodes ?? [];
    const ratings = alignRatings(items, rated ?? []);
    return items.map((e): ImdbRated => {
      const rating = ratings.get(e.Id!);
      if (!rating || (e.CommunityRating && !imdb)) return e;
      return { ...e, CommunityRating: rating, RatedByImdb: imdb };
    });
  }, [episodes, rated, imdb]);
}
