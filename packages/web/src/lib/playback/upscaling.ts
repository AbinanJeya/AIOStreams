import React from 'react';
import { useItem } from '@/lib/jellyfin/queries';
import { settings } from '@/lib/settings';
import { createLive } from '@/lib/live-value';
import type { BaseItemDto } from '@/lib/jellyfin/types';

// eslint-disable-next-line lingui/no-unlocalized-strings -- Jellyfin's names
const ANIME_IDS = ['AniList', 'Kitsu', 'MyAnimeList', 'AniDB'];

export const isAnime = (item: BaseItemDto | undefined) =>
  ANIME_IDS.some((key) => !!item?.ProviderIds?.[key]) ||
  [...(item?.Genres ?? []), ...(item?.Tags ?? [])].some(
    (name) => name.toLowerCase() === 'anime'
  );

let anime = false;
/** The shortcut's choice for what plays, over the setting. */
let picked: boolean | null = null;
const listeners = new Set<() => void>();

function changed() {
  listeners.forEach((l) => l());
}

export function onUpscalingChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Fork: what plays is anime, whatever the setting, for mpv.conf's own profiles. */
export const playingAnime = () => anime;

export const upscalingOn = () =>
  picked ?? (anime && settings.video.upscaling.read());

/** Fork: where a TV keeps its pick of a paired computer's upscaler for this kind of video. */
export const pcUpscalerSetting = (forAnime = anime) =>
  forAnime ? settings.video.pcAnimeUpscaler : settings.video.pcLiveUpscaler;

/** Fork: what a paired computer does for this kind of video, by the names `tv_upscaling.rs` knows. */
export function pcUpscaler(forAnime = anime): string {
  const pick = pcUpscalerSetting(forAnime).read();
  return pick === 'auto' && !forAnime ? 'auto-live' : pick;
}

/** Fork: whether the web player upscales what it shows. */
export const webUpscaling = createLive(false);

export function pickUpscaling(on: boolean): void {
  picked = on;
  changed();
}

export function useIsAnime(item: BaseItemDto | undefined): boolean {
  const season = useItem(item?.SeasonId ?? '');
  const show = useItem(item?.SeriesId ?? '');
  return isAnime(item) || isAnime(season.data) || isAnime(show.data);
}

/**
 * Before the file loads, so the app's player starts with the right picture. An episode also goes by
 * its season, which carries anime ids from the server's anime database when its show has none.
 */
export function usePlayingAnime(item: BaseItemDto): void {
  const value = useIsAnime(item);
  React.useLayoutEffect(() => {
    picked = null;
    changed();
  }, [item.Id]);
  React.useLayoutEffect(() => {
    anime = value;
    changed();
    return () => {
      anime = false;
      picked = null;
      changed();
    };
  }, [value]);
}
