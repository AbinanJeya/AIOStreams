// Fork only: a computer's desktop app upscales anime for the TV app on the same network.
// Its few texts are plain English: upstream's message catalogs don't have them.
/* eslint-disable lingui/no-unlocalized-strings */
import React from 'react';
import { playingAnime, pcUpscalerSetting } from '@/lib/playback/upscaling';
import { useSetting } from '@/lib/settings';
import { appBridge, ask, bridgeStore } from './bridge';
import type { Upscalers } from './upscalers';

let pc: ReturnType<typeof bridgeStore<'pc-upscaling'>> | undefined;
let tv: ReturnType<typeof bridgeStore<'tv-upscaling'>> | undefined;

const askPc = (fields: Record<string, unknown>) =>
  appBridge()?.send({ type: 'pc-upscaling', ...fields });

export const findPcs = () => askPc({ action: 'find' });
export const pairPc = (address: string, code: string) =>
  askPc({ action: 'pair', address, code });

/** Names a version whatever its address, for the computer to know it again. */
export const pcKey = (itemId: string, sourceId: string) =>
  `${itemId}/${sourceId}`;

/** What plays next, which the computer makes ready once it is done with this. */
export const tellPcNext = (
  key: string,
  url: string,
  headers?: Record<string, string>
) => askPc({ action: 'next', key, url, headers });

/** What may be about to play, which the computer makes the start of. */
export const tellPcEarly = (video: {
  key: string;
  url: string;
  headers?: Record<string, string>;
  positionMs: number;
  upscaler: string;
}) => askPc({ action: 'early', ...video });
export const forgetPc = () => askPc({ action: 'forget' });

/** On a TV: the computer it is paired with. Null anywhere else. */
export function usePcUpscaling() {
  const [store] = React.useState(() => (pc ??= bridgeStore('pc-upscaling')));
  const on = !!appBridge()?.tv;
  React.useEffect(() => {
    if (on) askPc({ action: 'status' });
  }, [on]);
  const state = store.use();
  return on ? state : null;
}

const RESULT_EVERY_MS = 1500;
/** An AI engine for a new picture size takes minutes. */
const RESULT_WITHIN_MS = 10 * 60_000;

/**
 * The paired computer's upscalers for what plays, null without one. A pick stays for all anime, or for
 * everything else, and `notice` tells what came of it.
 */
export function usePcUpscalers(
  enabled: boolean,
  notice: (text: string) => void
): Upscalers | null {
  const state = usePcUpscaling();
  const forAnime = playingAnime();
  const [value, setValue] = useSetting(pcUpscalerSetting(forAnime));
  const watching = React.useRef(0);
  React.useEffect(() => () => void window.clearTimeout(watching.current), []);
  if (!enabled || !state?.name || !state.upscalers?.length) return null;

  const watch = (until: number, before = '') => {
    window.clearTimeout(watching.current);
    watching.current = window.setTimeout(async () => {
      const answer = await ask({ type: 'player-stats' }, 'player-stats', {
        timeoutMs: 5000,
      }).catch(() => null);
      const now = String(answer?.stats.pcUpscaling ?? '');
      if (/^on\b/.test(now)) return notice('Upscaler on');
      if (now.startsWith('off,')) return notice(`Upscaler ${now}`);
      // Said once, as it can take minutes.
      const word = now.split('.')[0];
      if (word === 'preparing' && before !== word)
        notice('Preparing this upscaler. The first time takes minutes.');
      if (Date.now() < until) watch(until, word);
    }, RESULT_EVERY_MS);
  };
  return {
    options: [
      {
        id: 'auto',
        label: 'Automatic',
        detail: forAnime
          ? `${state.name}'s choice for anime`
          : 'Only anime is upscaled',
      },
      ...state.upscalers.map(({ id, label, tooSlow }) => ({
        id,
        label,
        detail: tooSlow ? 'Too slow for this video' : undefined,
        disabled: tooSlow,
      })),
      { id: 'off', label: 'Off' },
    ],
    value,
    refresh: () => askPc({ action: 'status' }),
    select: (id) => {
      const pick = id || 'auto';
      setValue(pick);
      window.clearTimeout(watching.current);
      if (pick === 'off' || (pick === 'auto' && !forAnime))
        return notice('Upscaler off');
      notice('Upscaler starting…');
      watch(Date.now() + RESULT_WITHIN_MS);
    },
  };
}

const askTv = (fields: Record<string, unknown> = {}) =>
  appBridge()?.send({ type: 'tv-upscaling', ...fields });

export const upscaleForTvs = (enabled: boolean) => askTv({ enabled });
export const keepTvVideosOn = (drive: string) => askTv({ drive });
export const forgetTvs = () => askTv({ forget: true });

/** How often the page asks again, for a TV that paired and a code that ran out. */
const REFRESH_MS = 3000;

/** On a computer that can: whether it upscales for TVs. Null anywhere else. */
export function useTvUpscaling(offered: boolean) {
  const [store] = React.useState(() => (tv ??= bridgeStore('tv-upscaling')));
  React.useEffect(() => {
    if (!offered) return;
    askTv();
    const timer = setInterval(askTv, REFRESH_MS);
    return () => clearInterval(timer);
  }, [offered]);
  const state = store.use();
  return offered ? state : null;
}
