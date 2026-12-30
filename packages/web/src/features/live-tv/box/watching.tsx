import { Trans } from '@lingui/react/macro';
import React from 'react';
import { CachedImage } from '@/components/cached-image';
import { posterUrl } from '@/lib/artwork/urls';
import { focusOn, useAction } from '@/lib/input';
import { useSession } from '@/lib/jellyfin/session';
import { airTime } from '@/lib/format';
import { useLive, type Live } from '@/lib/live-value';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import {
  airedShare,
  airingAt,
  startOf,
  useNow,
  useSchedules,
} from '../live-tv';
import { eventOf } from '../events';
import { ChannelList, useRowSchedules } from '../channel-list';

const SHOWN_MS = 5000;

export type BoxOpen = 'info' | 'list' | undefined;

/** What a box shows over the picture: a bar on each change, and the channels on Select. */
export function BoxWatching({
  item,
  lineup,
  controls,
  open,
  onOpen,
  onPlay,
}: {
  item: BaseItemDto;
  lineup: BaseItemDto[];
  /** Whether the player's own controls are up, where the bar would be. */
  controls: Live<boolean>;
  open: BoxOpen;
  onOpen(next: BoxOpen): void;
  onPlay(channel: BaseItemDto): void;
}) {
  const latest = React.useRef(onOpen);
  latest.current = onOpen;
  const covered = useLive(controls);
  // Each channel says what it is, for a while.
  React.useEffect(() => latest.current('info'), [item.Id]);
  React.useEffect(() => {
    if (open !== 'info') return;
    const timer = setTimeout(() => latest.current(undefined), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [open, item.Id]);
  if (open === 'info' && covered) return null;
  if (open === 'info')
    return <Bar channel={lineup.find((c) => c.Id === item.Id) ?? item} />;
  if (open === 'list')
    return (
      <List
        item={item}
        lineup={lineup}
        onPlay={onPlay}
        onClose={() => onOpen(undefined)}
      />
    );
  return null;
}

function useAiring(channel: BaseItemDto | undefined, now: number) {
  const batch = React.useMemo(() => (channel ? [[channel]] : []), [channel]);
  const programmes = useSchedules(batch).get(channel?.Id ?? '') ?? [];
  return {
    current: airingAt(programmes, now),
    next: programmes.find((p) => startOf(p) > now),
  };
}

function Bar({ channel }: { channel: BaseItemDto }) {
  const { client } = useSession();
  const now = useNow();
  const { current, next } = useAiring(channel, now);
  const event = eventOf(channel);
  const logo = posterUrl(client, channel, { maxWidth: 240 });
  return (
    <div
      data-ui="live-banner"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/90 to-transparent px-10 pb-8 pt-24"
    >
      <div className="flex items-end gap-6">
        {logo && (
          <div className="flex h-20 w-32 flex-none items-center justify-center rounded-xl bg-white/10 p-2">
            <CachedImage
              src={logo}
              alt=""
              className="h-full w-full object-contain"
            />
          </div>
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <p className="truncate text-sm font-semibold text-gray-300">
            {channel.ChannelNumber && (
              <span className="tabular-nums">{channel.ChannelNumber} · </span>
            )}
            {channel.Name}
          </p>
          <p className="truncate text-2xl font-bold">
            {current?.Name ?? event?.detail ?? channel.Name}
          </p>
          {current && (
            <div className="flex items-center gap-3 text-sm tabular-nums text-gray-300">
              <span>{current.StartDate && airTime(current.StartDate)}</span>
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/20">
                <div
                  className="h-full bg-white"
                  style={{ width: `${airedShare(current, now) * 100}%` }}
                />
              </div>
              <span>{current.EndDate && airTime(current.EndDate)}</span>
            </div>
          )}
          {next && (
            <p className="truncate text-sm text-gray-300">
              <Trans>Next</Trans>: {next.Name}
            </p>
          )}
        </div>
        <p className="flex-none text-3xl font-bold tabular-nums">
          {airTime(new Date(now).toISOString())}
        </p>
      </div>
    </div>
  );
}

function List({
  item,
  lineup,
  onPlay,
  onClose,
}: {
  item: BaseItemDto;
  lineup: BaseItemDto[];
  onPlay(channel: BaseItemDto): void;
  onClose(): void;
}) {
  const now = useNow();
  const { schedules, onRange } = useRowSchedules(lineup);
  const [placed, setPlaced] = React.useState(() => ({
    row: Math.max(
      0,
      lineup.findIndex((c) => c.Id === item.Id)
    ),
  }));
  const root = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const list = root.current?.querySelector<HTMLElement>(
      '[data-ui=channel-list]'
    );
    if (list) focusOn(list);
  }, []);
  useAction('back', onClose);
  return (
    <div
      ref={root}
      data-ui="live-over"
      className="fixed inset-y-0 start-0 z-20 flex w-[30rem] flex-col bg-black/85 px-4 py-6"
    >
      <ChannelList
        className="min-h-0 flex-1"
        channels={lineup}
        total={lineup.length}
        schedules={schedules}
        now={now}
        placed={placed}
        playingId={item.Id}
        onLeaveUp={() => setPlaced({ row: lineup.length - 1 })}
        onLeaveLeft={onClose}
        onLeaveRight={onClose}
        onPlay={(picked) => {
          onClose();
          if (picked.Id !== item.Id) onPlay(picked);
        }}
        onRange={onRange}
      />
    </div>
  );
}
