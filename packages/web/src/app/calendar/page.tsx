import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { useElementScrollRestoration, useRouter } from '@tanstack/react-router';
import { LuCheck, LuChevronLeft, LuChevronRight } from 'react-icons/lu';
import { BiPlay } from 'react-icons/bi';
import { Button, IconButton } from '@aiostreams/ui/button';
import { Modal } from '@aiostreams/ui/modal';
import { LoadingSpinner, Spinner } from '@aiostreams/ui/loading-spinner';
import { LuffyError } from '@aiostreams/ui/shared/luffy-error';
import { cn } from '@aiostreams/ui/core/styling';
import { useMediaQuery } from '@aiostreams/ui/hooks/media-query';
import { formatLocale } from '@/lib/i18n';
import { useSession } from '@/lib/jellyfin/session';
import { useCalendar } from '@/lib/jellyfin/queries';
import {
  airDay,
  airTime,
  dateFormat,
  episodeCode,
  itemSubtitle,
  itemTitle,
  progressOf,
} from '@/lib/format';
import { landscapeUrls } from '@/lib/artwork/urls';
import { href, itemPath, navigate, to } from '@/lib/paths';
import { PageBody } from '@/components/shell/page';
import { Artwork } from '@/components/media/cards';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { Anchor } from '@/components/anchor';
import {
  OutNowBadge,
  PremiereBadge,
  isOut,
  isPremiere,
  usePlayOut,
} from '@/features/airing';

function dayKey(d: Date): string {
  const month = String(d.getMonth() + 1).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDays(d: Date, days: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
}

/** The start of the week `from` is in, or of this week. */
function firstDay(from: string | undefined, startDay: number): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(from ?? '');
  const day = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date();
  return addDays(day, -((day.getDay() - startDay + 7) % 7));
}

/** The locale's first day of the week, as `Date.getDay` numbers it; Monday where unknown. */
function weekStart(): number {
  try {
    const locale = new Intl.Locale(formatLocale()) as Intl.Locale & {
      getWeekInfo?(): { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const firstDay = (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay;
    return firstDay ? firstDay % 7 : 1;
  } catch {
    return 1;
  }
}

/** Five weeks, or as many as a short window has room for; a phone's list has five. */
function useDaysShown(): number {
  const grid = useMediaQuery('(min-width: 768px)');
  const tall = useMediaQuery('(min-height: 760px)');
  const medium = useMediaQuery('(min-height: 670px)');
  return (!grid || tall ? 5 : medium ? 4 : 3) * 7;
}

/** `27 Dec – 30 Jan`, with the year where it isn't all this one. */
function rangeLabel(first: Date, last: Date): string {
  const now = new Date().getFullYear();
  const year = first.getFullYear() !== now || last.getFullYear() !== now;
  const short = { day: 'numeric', month: 'short' } as const;
  return [
    dateFormat(short).format(first),
    dateFormat(year ? { ...short, year: 'numeric' } : short).format(last),
  ].join(' – ');
}

function longDay(d: Date): string {
  return dateFormat({ weekday: 'long', day: 'numeric', month: 'long' }).format(
    d
  );
}

/** An episode that aired and wasn't watched; a film's date is the cinema's. */
const isNew = (item: BaseItemDto) =>
  item.Type === 'Episode' && !item.UserData?.Played && isOut(item);

/** What airs of one show in a day, or one film. */
interface Airing {
  items: BaseItemDto[];
  /** The one it opens: the first not watched. */
  next: BaseItemDto;
}

function airings(items: BaseItemDto[]): Airing[] {
  const shows = new Map<string, BaseItemDto[]>();
  for (const item of items) {
    const key = (item.Type === 'Episode' && item.SeriesId) || item.Id!;
    shows.set(key, [...(shows.get(key) ?? []), item]);
  }
  return [...shows.values()].map((all) => {
    const sorted = [...all].sort(
      (a, b) =>
        (a.ParentIndexNumber ?? 0) - (b.ParentIndexNumber ?? 0) ||
        (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0)
    );
    return {
      items: sorted,
      next: sorted.find((i) => !i.UserData?.Played) ?? sorted[0],
    };
  });
}

/** `S03E05`, `S03E05–E06`, or how many where they don't follow each other. */
function airingCode({ items }: Airing): string {
  const [first] = items;
  const last = items[items.length - 1];
  const code = episodeCode(first.ParentIndexNumber, first.IndexNumber);
  if (items.length === 1) return code;
  const follow = items.every(
    (item, i) =>
      item.ParentIndexNumber === first.ParentIndexNumber &&
      item.IndexNumber === (first.IndexNumber ?? NaN) + i
  );
  return follow
    ? `${code}–${episodeCode(null, last.IndexNumber)}`
    : plural(items.length, { one: '# episode', other: '# episodes' });
}

function WatchedMark() {
  return (
    <LuCheck
      data-ui="calendar-watched"
      role="img"
      aria-label={t`Watched`}
      className="size-3.5 flex-none text-brand-300"
    />
  );
}

/** What spoiler blurring goes by; films aren't blurred. */
const entryState = (item: BaseItemDto) => ({
  'data-episode': item.Type === 'Episode' || undefined,
  'data-watched': item.UserData?.Played || undefined,
  'data-in-progress': (progressOf(item) ?? 0) > 0 || undefined,
  'data-out-now': isNew(item) || undefined,
});

function EpisodeRow({
  item,
  onPick,
}: {
  item: BaseItemDto;
  onPick?: () => void;
}) {
  const { client } = useSession();
  const play = usePlayOut();
  const played = !!item.UserData?.Played;
  const subtitle = itemSubtitle(item);
  const time = item.PremiereDate && airTime(item.PremiereDate);
  const row = (
    <Anchor
      href={href(itemPath(item))}
      data-ui="calendar-entry"
      {...entryState(item)}
      data-focus="own"
      onClick={onPick}
      className={cn(
        'flex min-w-0 flex-1 items-center gap-3 rounded-xl p-1 transition-colors hover:bg-white/5 focus-visible:bg-white/10',
        played && 'text-[--muted]'
      )}
    >
      <div className="relative aspect-video w-28 flex-none overflow-hidden rounded-lg bg-gray-900">
        <Artwork
          src={(width) => landscapeUrls(client, item, { maxWidth: width })}
          alt={itemTitle(item)}
        />
      </div>
      <div className="min-w-0">
        <p className="truncate font-medium">{itemTitle(item)}</p>
        <p className="truncate text-sm text-[--muted]">
          {subtitle && (
            <span data-ui="calendar-entry-subtitle">{subtitle}</span>
          )}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 whitespace-nowrap text-sm text-[--muted] empty:hidden">
          {played && <WatchedMark />}
          {time && <span>{time}</span>}
          {isNew(item) && <OutNowBadge />}
          {!played && <PremiereBadge item={item} />}
        </div>
      </div>
    </Anchor>
  );
  return (
    <div className="flex items-center gap-2">
      {row}
      {isOut(item) && (
        <IconButton
          data-ui="calendar-play"
          size="sm"
          intent={played ? 'gray-subtle' : 'white'}
          className="rounded-full"
          icon={<BiPlay className="text-xl" />}
          aria-label={t`Play`}
          onClick={() => {
            onPick?.();
            play(item);
          }}
        />
      )}
    </div>
  );
}

const SHOWN_PER_DAY = 2;

function airingDays(days: Date[], byDay: Map<string, BaseItemDto[]>) {
  const today = dayKey(new Date());
  const shown = days.filter((d) => byDay.has(dayKey(d)));
  const upcoming = shown.findIndex((d) => dayKey(d) >= today);
  return { today, shown, at: upcoming === -1 ? shown.length : upcoming };
}

function DayCell({
  day,
  items,
  named,
  today,
  past,
  start,
  onOpen,
}: {
  day: Date;
  items: BaseItemDto[];
  /** Says its month too. */
  named: boolean;
  today: boolean;
  past: boolean;
  start: boolean;
  onOpen(): void;
}) {
  const { client } = useSession();
  const [hovered, setHovered] = React.useState<string>();
  const all = airings(items);
  const listed = all.slice(0, SHOWN_PER_DAY);
  const shown = (
    listed.find((airing) => airing.next.Id === hovered) ?? listed[0]
  )?.next;
  const extra = all.length - SHOWN_PER_DAY;
  return (
    <div
      data-ui="calendar-day"
      data-today={today || undefined}
      data-past={past || undefined}
      data-nav-start={start || undefined}
      role={items.length ? 'button' : undefined}
      tabIndex={items.length ? 0 : undefined}
      onClick={items.length ? onOpen : undefined}
      onKeyDown={(e) => {
        if (items.length && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onOpen();
        }
      }}
      className={cn(
        'group/day relative flex min-w-0 flex-col justify-between overflow-hidden rounded-lg bg-white/[0.03] p-1.5 transition-colors',
        items.length && 'cursor-pointer hover:bg-white/[0.05]'
      )}
    >
      {shown && (
        // Every listed episode's art is kept, so hovering one fades between them.
        <div aria-hidden className="pointer-events-none absolute inset-0">
          {listed.map(({ next: item }) => (
            <div
              key={item.Id}
              data-ui="calendar-day-art"
              {...entryState(item)}
              className={cn(
                'absolute inset-0 transition-opacity duration-500',
                item !== shown
                  ? 'opacity-0'
                  : today
                    ? 'opacity-85'
                    : 'opacity-50 group-hover/day:opacity-65'
              )}
            >
              <Artwork
                src={(width) =>
                  landscapeUrls(client, item, { maxWidth: width })
                }
                alt=""
              />
            </div>
          ))}
          <div className="absolute inset-0 bg-gradient-to-t from-gray-950 via-gray-950/70 via-35% to-transparent to-70%" />
        </div>
      )}
      <div className="relative flex items-center gap-1">
        <span
          className={cn(
            'relative flex items-center justify-center rounded-full text-sm font-semibold',
            named ? 'h-7 whitespace-nowrap px-2' : 'size-7',
            today
              ? 'bg-brand-500 text-white'
              : 'text-gray-200 [text-shadow:0_1px_3px_rgb(0_0_0/0.8)]'
          )}
        >
          {named
            ? dateFormat({ day: 'numeric', month: 'short' }).format(day)
            : day.getDate()}
        </span>
        {extra > 0 && (
          <span
            data-ui="calendar-more"
            className="whitespace-nowrap text-xs text-gray-200 [text-shadow:0_1px_3px_rgb(0_0_0/0.8)]"
          >
            +{extra} more
          </span>
        )}
      </div>
      <ol className="relative space-y-1">
        {listed.map((airing) => {
          const item = airing.next;
          const watched = !!item.UserData?.Played;
          const out = isNew(item);
          const time = item.PremiereDate && airTime(item.PremiereDate);
          const [first] = airing.items;
          // The tag says which episode it is, which leaves room for the hour.
          const tagged = !watched && isPremiere(first);
          return (
            <li key={item.Id}>
              <Anchor
                href={href(itemPath(item))}
                data-ui="calendar-entry"
                {...entryState(item)}
                data-focus="own"
                onClick={(e) => e.stopPropagation()}
                onPointerEnter={() => setHovered(item.Id)}
                onPointerLeave={() => setHovered(undefined)}
                className="block min-w-0 rounded-md px-1 transition-colors duration-200 hover:bg-white/10 focus-visible:bg-white/20 focus-visible:[&_p]:text-white"
              >
                <p
                  className={cn(
                    'text-sm font-medium',
                    listed.length > 1 ? 'truncate' : 'line-clamp-2',
                    watched ? 'text-[--muted]' : 'text-gray-100'
                  )}
                >
                  {itemTitle(item)}
                </p>
                <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-[--muted]">
                  {tagged ? (
                    <PremiereBadge item={first} />
                  ) : (
                    <span className="flex min-w-0 max-w-full items-center gap-1">
                      {watched && <WatchedMark />}
                      <span className="truncate">{airingCode(airing)}</span>
                    </span>
                  )}
                  {/* Once it is out, the hour says nothing. */}
                  {time && !isOut(item) && (
                    <span className="whitespace-nowrap">{time}</span>
                  )}
                  {out && <OutNowBadge />}
                </p>
              </Anchor>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * The window less the page's header and the bars, so the weeks need no
 * scrolling; most of the page's own room below is taken back.
 */
const FIT_BELOW_HEADER =
  '-mb-12 min-h-[calc(100dvh-var(--nav-bar,0px)-var(--mini-bar,0px)-var(--top-bar,0px)-env(safe-area-inset-top)-6.5rem)] lg:min-h-[calc(100dvh-var(--nav-bar,0px)-var(--mini-bar,0px)-var(--top-bar,0px)-env(safe-area-inset-top)-7.5rem)]';

function WeeksGrid({
  days,
  byDay,
  onOpen,
}: {
  days: Date[];
  byDay: Map<string, BaseItemDto[]>;
  onOpen(day: Date): void;
}) {
  const { today, shown, at } = airingDays(days, byDay);
  const startDay = shown[at] ?? shown[0];
  const weeks = Array.from({ length: days.length / 7 }, (_, i) =>
    days.slice(i * 7, i * 7 + 7)
  );
  return (
    <div
      data-ui="calendar-grid"
      className={cn(
        'flex flex-col gap-2 rounded-xl border border-white/10 bg-gray-950/40 p-2',
        FIT_BELOW_HEADER
      )}
    >
      <div className="grid grid-cols-7 gap-2">
        {days.slice(0, 7).map((d) => (
          <div
            key={d.getDay()}
            className="py-1 text-center text-xs font-semibold uppercase tracking-wide text-[--muted]"
          >
            {dateFormat({ weekday: 'short' }).format(d)}
          </div>
        ))}
      </div>
      {weeks.map((week) => (
        // As tall as each other, but for one whose days need more.
        <div
          key={dayKey(week[0])}
          className="grid shrink-0 grow basis-0 grid-cols-7 gap-2"
        >
          {week.map((d) => (
            <DayCell
              key={dayKey(d)}
              day={d}
              items={byDay.get(dayKey(d)) ?? []}
              named={d === days[0] || d.getDate() === 1}
              today={dayKey(d) === today}
              past={dayKey(d) < today}
              start={d === startDay}
              onOpen={() => onOpen(d)}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

const START =
  'scroll-mt-[calc(var(--top-bar,0px)+env(safe-area-inset-top)+1rem)]';

function Agenda({
  days,
  byDay,
  current,
}: {
  days: Date[];
  byDay: Map<string, BaseItemDto[]>;
  current: boolean;
}) {
  const { today, shown, at } = airingDays(days, byDay);
  const startDay = shown[at] ?? shown[0];
  const airsToday = at < shown.length && dayKey(shown[at]) === today;
  const start = React.useRef<HTMLDivElement>(null);
  const router = useRouter();
  const saved = useElementScrollRestoration({ getElement: () => window });
  // A new visit opens at today; going back keeps the place left.
  React.useEffect(() => {
    if (!current || at === 0 || saved) return;
    const go = () => {
      start.current?.scrollIntoView({ block: 'start' });
    };
    if (router.state.status !== 'pending') return go();
    // The router scrolls to the top once the page it is rendering shows.
    const stop = router.subscribe('onRendered', () => {
      stop();
      go();
    });
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const line = current && shown.length > 0 && !airsToday && (
    <div
      ref={start}
      data-ui="calendar-today-line"
      className={cn('flex items-center gap-2', START)}
    >
      <span className="rounded-full bg-brand-500 px-2.5 py-0.5 text-xs font-semibold text-white">
        <Trans>Today</Trans>
      </span>
      <span className="h-px flex-1 bg-brand-500" />
    </div>
  );
  return (
    <div data-ui="calendar-agenda" className="space-y-5">
      {shown.map((d, i) => (
        <React.Fragment key={dayKey(d)}>
          {i === at && line}
          <section
            ref={i === at && airsToday ? start : undefined}
            data-today={dayKey(d) === today || undefined}
            data-nav-start={d === startDay || undefined}
            className={cn('space-y-2', START)}
          >
            <h2
              className={cn(
                'text-sm font-semibold',
                dayKey(d) === today ? 'text-white' : 'text-[--muted]'
              )}
            >
              {longDay(d)}
            </h2>
            {byDay.get(dayKey(d))!.map((item) => (
              <EpisodeRow key={item.Id} item={item} />
            ))}
          </section>
        </React.Fragment>
      ))}
      {at === shown.length && line}
    </div>
  );
}

export function CalendarPage({ from }: { from?: string }) {
  const startDay = React.useMemo(weekStart, []);
  const shown = useDaysShown();
  const first = firstDay(from, startDay);
  const days = Array.from({ length: shown }, (_, i) => addDays(first, i));
  const [openDay, setOpenDay] = React.useState<Date | null>(null);
  // A day either side, for dates that arrive as midnight UTC.
  const calendar = useCalendar(addDays(first, -1), addDays(first, shown + 1));

  const byDay = new Map<string, BaseItemDto[]>();
  for (const item of calendar.data?.Items ?? []) {
    if (!item.PremiereDate) continue;
    const key = dayKey(airDay(item.PremiereDate));
    byDay.set(key, [...(byDay.get(key) ?? []), item]);
  }
  const any = days.some((d) => byDay.has(dayKey(d)));
  const current = dayKey(first) === dayKey(firstDay(undefined, startDay));
  // The weeks before or after these; this week's own address has no date.
  const go = (offset: number) => {
    const at = dayKey(addDays(first, offset * shown));
    navigate(
      to.calendar(
        at === dayKey(firstDay(undefined, startDay)) ? undefined : at
      ),
      { replace: true }
    );
  };

  return (
    <PageBody>
      <div className="space-y-6">
        <div
          data-ui="page-header"
          className="flex flex-wrap items-center gap-x-4 gap-y-2"
        >
          <h1 data-ui="page-title" className="text-3xl font-bold">
            <Trans>Calendar</Trans>
          </h1>
          <div data-ui="calendar-nav" className="flex items-center gap-1">
            <IconButton
              data-name="previous"
              size="sm"
              intent="gray-subtle"
              className="rounded-full"
              icon={<LuChevronLeft className="rtl:-scale-x-100" />}
              aria-label={t`Previous weeks`}
              onClick={() => go(-1)}
            />
            <IconButton
              data-name="next"
              size="sm"
              intent="gray-subtle"
              className="rounded-full"
              icon={<LuChevronRight className="rtl:-scale-x-100" />}
              aria-label={t`Next weeks`}
              onClick={() => go(1)}
            />
            <span
              data-ui="calendar-month"
              className="ms-2 text-lg font-semibold"
            >
              {rangeLabel(first, days[days.length - 1])}
            </span>
            {calendar.isLoading && (
              <Spinner
                data-ui="calendar-loading"
                className="ms-2 hidden size-5 md:inline"
              />
            )}
          </div>
          {!current && (
            <Button
              data-ui="calendar-today"
              size="sm"
              intent="gray-outline"
              className="rounded-full"
              onClick={() => navigate(to.calendar(), { replace: true })}
            >
              <Trans>Today</Trans>
            </Button>
          )}
        </div>

        {calendar.isError ? (
          <LuffyError title={t`Could not load the calendar`} />
        ) : (
          <>
            <div className="hidden md:block">
              <WeeksGrid days={days} byDay={byDay} onOpen={setOpenDay} />
            </div>
            <div className="md:hidden">
              {calendar.isLoading ? (
                <LoadingSpinner />
              ) : (
                <Agenda
                  key={dayKey(first)}
                  days={days}
                  byDay={byDay}
                  current={current}
                />
              )}
            </div>
            {!calendar.isLoading && !any && (
              <p className="text-[--muted]">
                <Trans>
                  Nothing airs in these weeks from your shows or watchlist.
                </Trans>
              </p>
            )}
          </>
        )}
      </div>
      <Modal
        data-ui="dialog"
        data-name="calendar-day"
        open={!!openDay}
        onOpenChange={(open) => !open && setOpenDay(null)}
        title={openDay ? longDay(openDay) : undefined}
        contentClass="max-w-lg"
      >
        <div className="space-y-1">
          {(openDay ? (byDay.get(dayKey(openDay)) ?? []) : []).map((item) => (
            <EpisodeRow
              key={item.Id}
              item={item}
              onPick={() => setOpenDay(null)}
            />
          ))}
        </div>
      </Modal>
    </PageBody>
  );
}
