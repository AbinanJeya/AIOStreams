// Fork only: says in the player whether what plays is being upscaled.
// Its label is plain English: upstream's message catalogs don't have it.
/* eslint-disable lingui/no-unlocalized-strings */
import React from 'react';
import { cn } from '@aiostreams/ui/core/styling';
import { currentHost } from '@/lib/hosts';
import { ask } from '@/lib/hosts/shell/bridge';
import { playsWithExoPlayer } from '@/lib/hosts/shell/player';
import {
  useUpscalerPreparing,
  useUpscalerRunning,
} from '@/lib/hosts/shell/upscalers';
import {
  onUpscalingChange,
  upscalingOn,
  webUpscaling,
} from '@/lib/playback/upscaling';
import { useLive } from '@/lib/live-value';
import { useControlsShown } from './buttons';

const ASK_EVERY_MS = 2000;

/** On a TV or phone, by its own chip or by a paired computer, which only the app knows. */
function useAndroidRunning(shown: boolean): boolean | null {
  const [on, setOn] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    if (!shown || !playsWithExoPlayer()) return;
    let stopped = false;
    let timer = 0;
    const look = async () => {
      const answer = await ask({ type: 'player-stats' }, 'player-stats', {
        timeoutMs: 5000,
      }).catch(() => null);
      if (stopped) return;
      if (answer) {
        const { pcUpscaling, upscaling } = answer.stats;
        setOn(
          [pcUpscaling, upscaling].some(
            (state) => typeof state === 'string' && /^on\b/.test(state)
          )
        );
      }
      timer = window.setTimeout(look, ASK_EVERY_MS);
    };
    void look();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [shown]);
  return on;
}

export function UpscalerTag() {
  const desktop = useUpscalerRunning();
  const preparing = useUpscalerPreparing();
  const android = useAndroidRunning(useControlsShown());
  const web = useLive(webUpscaling);
  const asked = React.useSyncExternalStore(onUpscalingChange, upscalingOn);
  const own = currentHost().playerFeatures?.includes('upscaling') ? asked : web;
  const on = desktop ?? android ?? (playsWithExoPlayer() ? false : own);
  return (
    <p
      data-ui="upscaler-tag"
      data-active={on || undefined}
      className={cn(
        // Under the bar on a phone held upright, where it would leave the title no room.
        'max-sm:absolute max-sm:end-4 max-sm:top-full',
        'flex flex-none items-center gap-1.5 whitespace-nowrap rounded-full bg-black/50 px-2.5 py-1 text-xs font-semibold',
        on || preparing ? 'text-white' : 'text-gray-400'
      )}
    >
      <span
        aria-hidden
        className={cn(
          'size-2 rounded-full',
          on ? 'bg-green-500' : preparing ? 'bg-amber-400' : 'bg-gray-500'
        )}
      />
      {on
        ? 'Upscaler On'
        : preparing
          ? 'Upscaler Getting Ready'
          : 'Upscaler Off'}
    </p>
  );
}
