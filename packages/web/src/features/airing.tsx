import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { Badge } from '@aiostreams/ui/badge';
import { airDay, airTime, ticksToMs } from '@/lib/format';
import { navigate, versionsPath } from '@/lib/paths';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import {
  useStraightPlay,
  useVersionPicker,
} from '@/features/versions/version-picker';

/** When it is out; a date without a time counts from the start of its day. */
export const outAt = (iso: string) =>
  airTime(iso) ? Date.parse(iso) : airDay(iso).getTime();

export const isOut = (item: BaseItemDto) =>
  !!item.PremiereDate && outAt(item.PremiereDate) <= Date.now();

export function OutNowBadge() {
  return (
    <Badge
      data-name="out-now"
      size="sm"
      intent="gray-solid"
      className="bg-brand-500 [text-shadow:none]"
    >
      <Trans>Out now</Trans>
    </Badge>
  );
}

/** A season's first episode, specials aside. */
export const isPremiere = (item: BaseItemDto) =>
  item.Type === 'Episode' && item.IndexNumber === 1 && !!item.ParentIndexNumber;

/** `New show` or `New season` on a first episode. */
export function PremiereBadge({ item }: { item: BaseItemDto }) {
  if (!isPremiere(item)) return null;
  return (
    <Badge
      data-name="premiere"
      size="sm"
      intent="white-solid"
      className="[text-shadow:none]"
    >
      {item.ParentIndexNumber === 1 ? t`New show` : t`New season`}
    </Badge>
  );
}

/** Plays from where it was left, or lists the versions, as the settings say. */
export function usePlayOut(): (item: BaseItemDto) => void {
  const picker = useVersionPicker();
  const straight = useStraightPlay();
  return React.useCallback(
    (item) => {
      const startMs = ticksToMs(item.UserData?.PlaybackPositionTicks);
      if (straight(item, startMs)) picker.play(item, { startMs });
      else navigate(versionsPath(item));
    },
    [picker, straight]
  );
}
