import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { BiCalendar } from 'react-icons/bi';
import { Badge } from '@aiostreams/ui/badge';
import { Button } from '@aiostreams/ui/button';
import { useSession } from '@/lib/jellyfin/session';
import {
  useCalendar,
  useNextUp,
  useResume,
  useUpcoming,
} from '@/lib/jellyfin/queries';
import { landscapeUrls } from '@/lib/artwork/urls';
import {
  airDay,
  airTime,
  dayLabel,
  episodeCode,
  itemSubtitle,
  itemTitle,
  progressOf,
  untilLabel,
} from '@/lib/format';
import { href, itemPath, navigate, to } from '@/lib/paths';
import { MediaRow } from '@/components/media/media-row';
import { WideCard } from '@/components/media/cards';
import { ItemMenu } from '@/components/media/item-menu';
import {
  OutNowBadge,
  PremiereBadge,
  isOut,
  outAt,
  usePlayOut,
} from '@/features/airing';
import type { BaseItemDto } from '@/lib/jellyfin/types';

const DAY_MS = 24 * 60 * 60_000;
/** How close an airing is counted down to. */
const COUNTDOWN_DAYS = 7;
/** How long an episode that aired stays in the row, until it is watched. */
const OUT_NOW_DAYS = 7;

function daysFromToday(days: number): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
}

const justOut = (item: BaseItemDto) =>
  item.Type === 'Episode' &&
  !item.UserData?.Played &&
  isOut(item) &&
  outAt(item.PremiereDate!) > Date.now() - OUT_NOW_DAYS * DAY_MS;

/**
 * What the user can watch next that aired this week, newest first: a show's
 * next episode or the one they are in, so one they are behind on isn't spoiled, and the first episode
 * of a followed show, which has no next one until it is started.
 */
function useOutNow() {
  const resume = useResume();
  const nextUp = useNextUp();
  const week = useCalendar(daysFromToday(-OUT_NOW_DAYS), daysFromToday(1));
  const debuts = week.data?.Items?.filter(
    (i) => i.ParentIndexNumber === 1 && i.IndexNumber === 1
  );
  const seen = new Set<string>();
  const items = [
    ...(resume.data?.Items ?? []),
    ...(nextUp.data?.Items ?? []),
    ...(debuts ?? []),
  ]
    .filter((i) => justOut(i) && !seen.has(i.Id!) && !!seen.add(i.Id!))
    .sort((a, b) => outAt(b.PremiereDate!) - outAt(a.PremiereDate!));
  return {
    items,
    refetch: () => void nextUp.refetch({ cancelRefetch: false }),
    loading: resume.isLoading || nextUp.isLoading,
  };
}

/** `Today 8:00 PM`, `Tomorrow 8:00 PM` or `Sun, 28 Sep`. */
function whenLabel(iso: string): string {
  const day = airDay(iso).getTime();
  const time = airTime(iso) ?? '';
  if (day === daysFromToday(0).getTime()) return t`Today ${time}`.trim();
  if (day === daysFromToday(1).getTime()) return t`Tomorrow ${time}`.trim();
  return dayLabel(iso);
}

/** `2d 17h 5m`, and `17h 5m 30s` on the last day. */
function leftLabel(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const d = Math.floor(total / 86_400);
  const h = Math.floor((total % 86_400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d) return t`${d}d ${h}h ${m}m`;
  return h ? t`${h}h ${m}m ${s}s` : t`${m}m ${s}s`;
}

/** Counts down within a week of the airing; further off, `in 8 weeks`. */
function Countdown({ iso, onOut }: { iso: string; onOut(): void }) {
  const at = outAt(iso);
  const timed = !!airTime(iso) && at - Date.now() < COUNTDOWN_DAYS * DAY_MS;
  const [left, setLeft] = React.useState(() => at - Date.now());
  const done = React.useRef(onOut);
  done.current = onOut;
  React.useEffect(() => {
    if (!timed || at <= Date.now()) return;
    let timer: ReturnType<typeof setTimeout>;
    // Each second on the last day, each minute before it.
    const tick = () => {
      const now = at - Date.now();
      setLeft(now);
      if (now <= 0) return done.current();
      const step = now > DAY_MS ? 60_000 : 1000;
      timer = setTimeout(tick, now % step || step);
    };
    tick();
    return () => clearTimeout(timer);
  }, [at, timed]);
  // The badge already says today and tomorrow.
  if (!timed) return airDay(iso) > daysFromToday(1) ? untilLabel(iso) : null;
  return left > 0 ? (
    <span data-ui="countdown" className="tabular-nums">
      {leftLabel(left)}
    </span>
  ) : null;
}

/** The episode without a name that says nothing, such as `TBA` or `Episode 13`. */
function subtitleOf(item: BaseItemDto): string {
  const unnamed = /^(tba|tbd|(episode|ep\.?) ?#?\d+)$/i;
  return item.Type === 'Episode' && unnamed.test(item.Name?.trim() ?? '')
    ? episodeCode(item.ParentIndexNumber, item.IndexNumber)
    : itemSubtitle(item);
}

/** Fork: episodes just out, then those airing soon, which open their show. */
export function UpcomingRow() {
  const { client } = useSession();
  const upcoming = useUpcoming();
  const outNow = useOutNow();
  const play = usePlayOut();
  const shown = new Set(outNow.items.map((i) => i.Id));
  // What came out today stays until the day is over, even where it isn't next.
  const today = daysFromToday(0);
  const refresh = () => {
    void upcoming.refetch({ cancelRefetch: false });
    outNow.refetch();
  };
  const soon =
    upcoming.data?.Items?.filter(
      (i) =>
        !shown.has(i.Id) &&
        (!isOut(i) || airDay(i.PremiereDate!).getTime() >= today.getTime())
    ) ?? [];
  const card = (item: BaseItemDto, out: boolean) => {
    const date = item.PremiereDate;
    return (
      <ItemMenu key={item.Id} item={item}>
        <WideCard
          {...(out
            ? {
                onClick: () => play(item),
              }
            : { href: href(itemPath(item)), unavailable: true })}
          image={(width) => landscapeUrls(client, item, { maxWidth: width })}
          title={itemTitle(item)}
          subtitle={subtitleOf(item)}
          badge={
            <span className="flex gap-1.5">
              {out ? (
                <OutNowBadge />
              ) : (
                date && (
                  <Badge size="sm" intent="gray-solid">
                    {whenLabel(date)}
                  </Badge>
                )
              )}
              <PremiereBadge item={item} />
            </span>
          }
          progress={out ? progressOf(item) : undefined}
          meta={
            date &&
            (out ? untilLabel(date) : <Countdown iso={date} onOut={refresh} />)
          }
        />
      </ItemMenu>
    );
  };
  return (
    <MediaRow
      id="upcoming"
      title={t`Upcoming`}
      shape="wide"
      loading={upcoming.isLoading || outNow.loading}
      action={
        <Button
          size="sm"
          intent="gray-subtle"
          className="rounded-full"
          leftIcon={<BiCalendar />}
          onClick={() => navigate(to.calendar())}
        >
          <Trans>Calendar</Trans>
        </Button>
      }
    >
      {[
        ...outNow.items.map((item) => card(item, true)),
        ...soon.map((item) => card(item, false)),
      ]}
    </MediaRow>
  );
}
