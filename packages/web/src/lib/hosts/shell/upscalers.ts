// Fork only: the upscaler menu, settings and shortcut, over mpv.conf's `[upscaler-*]` profiles.
// Its labels are plain English: upstream's message catalogs don't have them.
/* eslint-disable lingui/no-unlocalized-strings */
import React from 'react';
import type { Track } from '@/lib/playback/controller';
import { appBridge, bridgeStore } from './bridge';

const AUTO = 'auto';
const OFF = 'upscaler-off';

let created: ReturnType<typeof bridgeStore<'player-upscalers'>> | undefined;

/** Made on first use, once the app's bridge is there; it asks for the first answer. */
function store() {
  if (!created) {
    created = bridgeStore('player-upscalers');
    if (appBridge()) appBridge()?.send({ type: 'player-upscalers' });
  }
  return created;
}

/** `auto` for mpv.conf's own rules, a profile's name, or null for the settings' choice. */
const pick = (profile: string | null) =>
  appBridge()?.send({ type: 'player-upscaler', profile });

export interface Upscalers {
  options: Track[];
  value: string;
  select(id: string | null): void;
  /** Asks for the options again, as they can change with what plays. */
  refresh?(): void;
}

/** Null until the app answers, and where mpv.conf has no upscaler profiles. */
export function useUpscalers(enabled: boolean): Upscalers | null {
  const state = store().use();
  if (!enabled || !state?.profiles.length) return null;
  return {
    options: [
      { id: AUTO, label: 'Automatic', detail: "mpv.conf's own rules" },
      ...state.profiles.map((p) => ({ id: p.name, label: p.label })),
    ],
    value: state.active ?? AUTO,
    select: (id) => pick(id || AUTO),
  };
}

/** Whether one of them runs right now; null as for `useUpscalers`. */
export function useUpscalerRunning(): boolean | null {
  const state = store().use();
  if (!state?.profiles.length) return null;
  return state.running ?? (state.active !== null && state.active !== OFF);
}

/** What the settings offer for each kind of video; null as for `useUpscalers`. */
export function useUpscalerOptions():
  { value: string; label: string }[] | null {
  const state = store().use();
  if (!state?.profiles.length) return null;
  return [
    { value: AUTO, label: 'Automatic' },
    ...state.profiles.map((p) => ({ value: p.name, label: p.label })),
  ];
}

/** The pick to go back to when the shortcut turns upscaling on again. */
let before: string | null = null;

/** Turns upscaling off or back on for what plays, and says which; null without profiles. */
export function toggleUpscaler(): string | null {
  const state = store().get();
  if (!state?.profiles.length) return null;
  if (state.active !== OFF) {
    before = state.picked;
    pick(OFF);
    return 'Upscaling: off';
  }
  // Off by a pick or for being slow goes back to what was on; off by the settings, to the rules.
  if (state.slow) pick(state.picked);
  else pick(state.picked === OFF ? before : AUTO);
  before = null;
  return 'Upscaling: on';
}

/** Says so when the app takes an upscaler off a video that plays too slowly with it. */
export function useSlowUpscalerNotice(
  notice: (text: string, ms?: number) => void
): void {
  const slow = !!store().use()?.slow;
  React.useEffect(() => {
    if (slow) notice("Upscaling off: this PC can't keep up", 4000);
  }, [slow, notice]);
}
