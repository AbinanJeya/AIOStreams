// Fork only: the computer that upscales for this TV makes the start of a title while its page is open.
import React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useFindDownloaded } from '@/lib/downloads';
import { ticksToMs } from '@/lib/format';
import {
  pcKey,
  tellPcEarly,
  usePcUpscaling,
} from '@/lib/hosts/shell/pc-upscaling';
import {
  PRELOADED_MS,
  usePlaybackInfoOptions,
} from '@/lib/jellyfin/playback-info';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { useSession } from '@/lib/jellyfin/session';
import { pcUpscaler, useIsAnime } from '@/lib/playback/upscaling';
import {
  findVersion,
  lastVersions,
  playableSources,
} from '@/lib/playback/sources';
import { streamsFromEngine } from '@/lib/playback/start';
import { playerUrl, requiredHeaders } from '@/lib/playback/stream';

/** Looking for versions is a search, which a glance at a page isn't worth. */
const STAYED_MS = 2500;

/** What Play would start for `item`, told to the computer once the page has been open for a moment. */
export function usePcEarly(item: BaseItemDto | undefined) {
  const pc = !!usePcUpscaling()?.name;
  const anime = useIsAnime(item);
  const queryClient = useQueryClient();
  const infoOptions = usePlaybackInfoOptions();
  const { client } = useSession();
  const downloaded = useFindDownloaded();
  const id = item?.Id;
  const positionMs = ticksToMs(item?.UserData?.PlaybackPositionTicks);
  const local = !!item && !!downloaded(item);
  React.useEffect(() => {
    if (!pc || !id || local) return;
    let current = true;
    const timer = setTimeout(async () => {
      const upscaler = pcUpscaler(anime);
      if (upscaler === 'off') return;
      const info = await queryClient
        .fetchQuery({ ...infoOptions(id), staleTime: PRELOADED_MS })
        .catch(() => undefined);
      const sources = playableSources(info);
      const last = positionMs > 0 ? lastVersions.get(id) : undefined;
      const source = findVersion(sources, last) ?? sources[0];
      if (!current || !source?.Id || streamsFromEngine(source)) return;
      const url = await playerUrl(client, id, source).catch(() => null);
      if (!current || !url) return;
      tellPcEarly({
        key: pcKey(id, source.Id),
        url,
        headers: requiredHeaders(source),
        positionMs,
        upscaler,
      });
    }, STAYED_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [pc, id, local, anime, positionMs, queryClient, infoOptions, client]);
}
