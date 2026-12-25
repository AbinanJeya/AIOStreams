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
  /** The app can show the frame with and without each. */
  compares?: boolean;
}

/** Null until the app answers, and where mpv.conf has no upscaler profiles. */
export function useUpscalers(enabled: boolean): Upscalers | null {
  const state = store().use();
  if (!enabled || !state?.profiles.length) return null;
  return {
    options: [
      { id: AUTO, label: 'Automatic', detail: "mpv.conf's own rules" },
      ...state.profiles.map((p) => {
        // The player would stop for minutes to make one ready for a size it can't keep up with.
        const large = !!state.tooLarge?.includes(p.name);
        return {
          id: p.name,
          label: p.label,
          detail: large ? 'Too heavy for 4K' : undefined,
          disabled: large,
        };
      }),
    ],
    value: state.active ?? AUTO,
    select: (id) => pick(id || AUTO),
    compares: state.compares,
  };
}

interface Compared {
  src: string | null;
  problem: 'failed' | 'unchanged' | 'large' | null;
}

/** Pauses on the frame and shows it with each upscaler asked for, until `end`. */
export function useComparison() {
  const state = store().use();
  const [answers, setAnswers] = React.useState<Record<string, Compared>>({});
  const [original, setOriginal] = React.useState<string | null>(null);
  // What is on now, else the first that this video can have.
  const [first] = React.useState(() => {
    const now = store().get();
    if (now?.active !== OFF) return now?.active ?? AUTO;
    const { profiles, slowOnes = [], tooLarge = [] } = now;
    const not = [OFF, ...slowOnes, ...tooLarge];
    return profiles.find((p) => !not.includes(p.name))?.name ?? AUTO;
  });
  const [shown, setShown] = React.useState(first);
  const ended = React.useRef(false);
  React.useEffect(() => {
    const app = appBridge();
    if (!app) return;
    ended.current = false;
    const stop = app.subscribe((m) => {
      if (m.type !== 'player-comparison') return;
      const { profile, src, problem } = m;
      if (profile === null) setOriginal(src);
      else setAnswers((a) => ({ ...a, [profile]: { src, problem } }));
    });
    app.send({ type: 'player-compare', profile: first });
    return () => {
      stop();
      // Left another way than by its buttons.
      if (!ended.current)
        app.send({ type: 'player-compare-end', profile: null });
    };
  }, [first]);
  return {
    choices: [
      // Only what is on can show what the rules pick.
      ...(first === AUTO
        ? [{ id: AUTO, label: 'Automatic', slow: false, large: false }]
        : []),
      ...(state?.profiles ?? [])
        .filter((p) => p.name !== OFF)
        .map((p) => ({
          id: p.name,
          label: p.label,
          slow: !!state?.slowOnes?.includes(p.name),
          large: !!state?.tooLarge?.includes(p.name),
        })),
    ],
    shown,
    original,
    answer: answers[shown] as Compared | undefined,
    show: (id: string) => {
      setShown(id);
      if (!answers[id])
        appBridge()?.send({ type: 'player-compare', profile: id });
    },
    /** Keeps one, or puts back what was on. */
    end: (keep: string | null) => {
      ended.current = true;
      appBridge()?.send({ type: 'player-compare-end', profile: keep });
    },
  };
}

/** Whether one of them runs right now; null as for `useUpscalers`. */
export function useUpscalerRunning(): boolean | null {
  const state = store().use();
  if (!state?.profiles.length) return null;
  return state.running ?? (state.active !== null && state.active !== OFF);
}

/** Whether one is on that is still being made ready for this picture size. */
export const useUpscalerPreparing = (): boolean => !!store().use()?.preparing;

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

/**
 * Says so when the app takes an upscaler off a video that plays too slowly with it, or first has to
 * make one ready.
 */
export function useUpscalerNotice(
  notice: (text: string, ms?: number) => void
): void {
  const slow = !!store().use()?.slow;
  React.useEffect(() => {
    if (slow) notice("Upscaling off: this PC can't keep up", 4000);
  }, [slow, notice]);
  const preparing = useUpscalerPreparing();
  React.useEffect(() => {
    if (preparing)
      notice(
        'Getting the upscaler ready, a few minutes and only once. It turns on by itself.',
        6000
      );
  }, [preparing, notice]);
}
