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
  ticksToMs,
  untilLabel,
} from '@/lib/format';
import { formatLocale } from '@/lib/i18n';
import { href, itemPath, navigate, to, versionsPath } from '@/lib/paths';
import { MediaRow } from '@/components/media/media-row';
import { WideCard } from '@/components/media/cards';
import { ItemMenu } from '@/components/media/item-menu';
import {
  useStraightPlay,
  useVersionPicker,
} from '@/features/versions/version-picker';
import type { BaseItemDto } from '@/lib/jellyfin/types';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** How long an episode that aired stays in the row, until it is watched. */
const OUT_NOW_DAYS = 7;

function daysFromToday(days: number): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
}

/** When it is out; a date without a time counts from the start of its day. */
const outAt = (iso: string) =>
  airTime(iso) ? Date.parse(iso) : airDay(iso).getTime();

const isOut = (item: BaseItemDto) =>
  !!item.PremiereDate && outAt(item.PremiereDate) <= Date.now();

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
  return { items, loading: resume.isLoading || nextUp.isLoading };
}

/** `Today 8:00 PM`, `Tomorrow 8:00 PM` or `Sun, 28 Sep`. */
function whenLabel(iso: string): string {
  const day = airDay(iso).getTime();
  const time = airTime(iso) ?? '';
  if (day === daysFromToday(0).getTime()) return t`Today ${time}`.trim();
  if (day === daysFromToday(1).getTime()) return t`Tomorrow ${time}`.trim();
  return dayLabel(iso);
}

/** `in 5 hours` on the last day, which the badge doesn't say; the days before. */
function countdown(iso: string): string | undefined {
  if (airDay(iso).getTime() > daysFromToday(1).getTime())
    return untilLabel(iso);
  const left = outAt(iso) - Date.now();
  if (!airTime(iso) || left <= 0 || left > DAY_MS) return;
  const format = new Intl.RelativeTimeFormat(formatLocale());
  return left < HOUR_MS
    ? format.format(Math.ceil(left / 60_000), 'minute')
    : format.format(Math.round(left / HOUR_MS), 'hour');
}

/** The episode without a name that says nothing, such as `TBA` or `Episode 13`. */
function subtitleOf(item: BaseItemDto): string {
  const unnamed = /^(tba|tbd|(episode|ep\.?) ?#?\d+)$/i;
  return item.Type === 'Episode' && unnamed.test(item.Name?.trim() ?? '')
    ? episodeCode(item.ParentIndexNumber, item.IndexNumber)
    : itemSubtitle(item);
}

function premiere(item: BaseItemDto): string | undefined {
  if (item.Type !== 'Episode' || item.IndexNumber !== 1) return;
  if (item.ParentIndexNumber === 1) return t`New show`;
  return item.ParentIndexNumber ? t`New season` : undefined;
}

/** Fork: episodes just out, then those airing soon, which open their show. */
export function UpcomingRow() {
  const { client } = useSession();
  const upcoming = useUpcoming();
  const outNow = useOutNow();
  const picker = useVersionPicker();
  const straight = useStraightPlay();
  const shown = new Set(outNow.items.map((i) => i.Id));
  // What came out today stays until the day is over, even where it isn't next.
  const today = daysFromToday(0);
  const soon =
    upcoming.data?.Items?.filter(
      (i) =>
        !shown.has(i.Id) &&
        (!isOut(i) || airDay(i.PremiereDate!).getTime() >= today.getTime())
    ) ?? [];
  const card = (item: BaseItemDto, out: boolean) => {
    const label = premiere(item);
    const date = item.PremiereDate;
    const startMs = ticksToMs(item.UserData?.PlaybackPositionTicks);
    return (
      <ItemMenu key={item.Id} item={item}>
        <WideCard
          {...(out
            ? {
                onClick: () =>
                  straight(item, startMs)
                    ? picker.play(item, { startMs })
                    : navigate(versionsPath(item)),
              }
            : { href: href(itemPath(item)), unavailable: true })}
          image={(width) => landscapeUrls(client, item, { maxWidth: width })}
          title={itemTitle(item)}
          subtitle={subtitleOf(item)}
          badge={
            <span className="flex gap-1.5">
              {out ? (
                <Badge
                  data-name="out-now"
                  size="sm"
                  intent="gray-solid"
                  className="bg-brand-500"
                >
                  <Trans>Out now</Trans>
                </Badge>
              ) : (
                date && (
                  <Badge size="sm" intent="gray-solid">
                    {whenLabel(date)}
                  </Badge>
                )
              )}
              {label && (
                <Badge data-name="premiere" size="sm" intent="white-solid">
                  {label}
                </Badge>
              )}
            </span>
          }
          progress={out ? progressOf(item) : undefined}
          meta={date ? (out ? untilLabel(date) : countdown(date)) : undefined}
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
