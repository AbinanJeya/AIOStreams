// Fork only: the upscaler menu, which lists mpv.conf's `[upscaler-*]` profiles and applies one.
import { t } from '@lingui/core/macro';
import React from 'react';
import type { Track } from '@/lib/playback/controller';
import { appBridge, bridgeStore } from './bridge';

let store: ReturnType<typeof bridgeStore<'player-upscalers'>> | undefined;

export interface Upscalers {
  options: Track[];
  /** The applied profile's name, or '' for mpv.conf's own auto profiles. */
  value: string;
  select(id: string | null): void;
}

/** Null until the app answers, and where mpv.conf has no upscaler profiles. */
export function useUpscalers(enabled: boolean): Upscalers | null {
  store ??= bridgeStore('player-upscalers');
  const state = store.use();
  React.useEffect(() => {
    if (enabled) appBridge()?.send({ type: 'player-upscalers' });
  }, [enabled]);
  if (!enabled || !state?.profiles.length) return null;
  return {
    options: [
      { id: '', label: t`Auto`, detail: t`mpv.conf's own profiles` },
      ...state.profiles.map((p) => ({ id: p.name, label: p.label })),
    ],
    value: state.active ?? '',
    select: (id) =>
      appBridge()?.send({ type: 'player-upscaler', profile: id || null }),
  };
}
