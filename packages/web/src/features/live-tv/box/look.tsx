import { cn } from '@aiostreams/ui/core/styling';
import { tvLayout } from '@/lib/device';
import { settings, useSetting } from '@/lib/settings';

/**
 * Fork only. Live TV on a television moves as the set-top boxes of IPTV
 * providers do, in the app's own look: a menu of cards with their groups above
 * them, then the channels beside the picture, a channel's guide to the right of
 * them, and over the picture the channels on Select and a bar on each change.
 */

/** Whether Live TV moves this way here. */
export function useBoxLook(): boolean {
  const [on] = useSetting(settings.interface.liveTvBox);
  return on && tvLayout();
}

/** A row of a list, framed as the app frames what the keys are on. */
export const rowLook = (active: boolean, faded = false) =>
  cn(
    'flex items-center gap-3 rounded-xl px-4',
    active
      ? 'bg-white/10 font-semibold text-white'
      : faded
        ? 'text-[--muted]'
        : 'text-gray-300'
  );

/** What the keys do here, along the bottom. */
export function KeyHints({
  hints,
  className,
}: {
  hints: [key: string, does: string][];
  className?: string;
}) {
  return (
    <p
      data-ui="live-hints"
      className={cn(
        'flex flex-none flex-wrap gap-x-5 gap-y-1 text-xs text-[--muted]',
        className
      )}
    >
      {hints.map(([key, does]) => (
        <span key={does} className="flex items-center gap-1.5">
          <span className="rounded-md bg-white/10 px-1.5 py-0.5 font-semibold text-gray-200">
            {key}
          </span>
          {does}
        </span>
      ))}
    </p>
  );
}

export type Colour = 'red' | 'green' | 'yellow' | 'blue';

/** The colour of a remote's key, by the names web views give them. */
export function colourOf(key: string): Colour | undefined {
  /* eslint-disable lingui/no-unlocalized-strings -- keys */
  switch (key) {
    case 'ColorF0Red':
      return 'red';
    case 'ColorF1Green':
      return 'green';
    case 'ColorF2Yellow':
      return 'yellow';
    case 'ColorF3Blue':
      return 'blue';
  }
  /* eslint-enable lingui/no-unlocalized-strings */
}
