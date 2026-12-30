import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { BiSolidBell } from 'react-icons/bi';
import { Skeleton } from '@aiostreams/ui/skeleton';
import { TextInput } from '@aiostreams/ui/text-input';
import { FIT_WINDOW, PAGE_TOP } from '@/components/shell/page';
import {
  ChannelDetails,
  Preview,
} from '@/app/live-tv/_components/channel-details';
import { cn } from '@aiostreams/ui/core/styling';
import { focusOn, useAction, usingKeys } from '@/lib/input';
import { airTime, dayLabel } from '@/lib/format';
import { goBackInApp, navigate, to } from '@/lib/paths';
import { usePageShown } from '@/lib/page-shown';
import { toast } from '@/lib/toast';
import { useSetFavorite } from '@/lib/jellyfin/watch-state';
import {
  canPreview,
  expandPlayback,
  playDocked,
  titleOf,
  usePlayback,
} from '@/lib/playback/session';
import { lastVersions } from '@/lib/playback/sources';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { useVersionPicker } from '@/features/versions/version-picker';
import { eventsOf, type EventSource } from '../events';
import { FindingEvents } from '../finding-events';
import {
  ALL,
  airingAt,
  caughtUp,
  channelsOf,
  endOf,
  foundGroup,
  lastChannelId,
  rememberChannel,
  setLineup,
  startOf,
  totalOf,
  useChannelByNumber,
  useChannelPages,
  useGuideRange,
  useNow,
  useReminders,
  useSchedules,
} from '../live-tv';
import { NumberEntry, useNumberEntry } from '../channel-number';
import { useSelectKey } from '../select-key';
import { BATCH, ChannelList, useRowSchedules } from '../channel-list';
import { KeyHints, colourOf, rowLook } from './look';

const BOX_PAGE = cn(
  'relative z-[1] flex flex-col gap-4 px-4 pb-4 lg:ps-0 lg:pe-10',
  PAGE_TOP,
  FIT_WINDOW
);
/** Pages read to find a channel, or to sort by name. */
const FAR_PAGES = 20;
const DAY_MS = 86_400_000;
const GUIDE_DAYS = 7;

const isSelect = (e: React.KeyboardEvent) => e.key === 'Enter' || e.key === ' ';

function Options({
  title,
  options,
  held,
  onClose,
}: {
  title: string;
  /** Opened by a key still held down. */
  held: boolean;
  options: { label: string; run(): void }[];
  onClose(): void;
}) {
  const [at, setAt] = React.useState(0);
  const box = React.useRef<HTMLDivElement>(null);
  const ready = React.useRef(!held);
  React.useEffect(() => {
    if (box.current) focusOn(box.current);
  }, []);
  useAction('back', onClose);
  const run = (index: number) => {
    onClose();
    options[index].run();
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70">
      <div
        ref={box}
        role="listbox"
        tabIndex={0}
        data-ui="live-options"
        data-focus="own"
        aria-label={title}
        className="w-96 rounded-2xl border border-white/10 bg-gray-950 p-4 outline-none"
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setAt((at + 1) % options.length);
          else if (e.key === 'ArrowUp')
            setAt((at - 1 + options.length) % options.length);
          else if (e.key === 'Escape') onClose();
          else if (isSelect(e)) {
            // The hold that opened this may still be down.
            if (!e.repeat && ready.current) run(at);
          } else if (!e.key.startsWith('Arrow')) return;
          e.preventDefault();
        }}
        onKeyUp={() => {
          ready.current = true;
        }}
      >
        <p className="truncate px-4 pb-3 pt-1 text-lg font-bold">{title}</p>
        {options.map((option, i) => (
          <div key={option.label} className="h-12 p-1">
            <div
              role="option"
              aria-selected={i === at}
              data-focus-frame={i === at || undefined}
              className={cn(rowLook(i === at), 'h-full')}
              onClick={() => run(i)}
            >
              {option.label}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Search({ onClose }: { onClose(): void }) {
  const [typed, setTyped] = React.useState('');
  const box = React.useRef<HTMLFormElement>(null);
  React.useEffect(() => {
    const field = box.current?.querySelector('input');
    if (field) focusOn(field);
  }, []);
  useAction('back', onClose);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 pt-24">
      <form
        ref={box}
        className="w-[32rem] space-y-3 rounded-2xl border border-white/10 bg-gray-950 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          const find = typed.trim();
          onClose();
          if (find) navigate(to.live({ find }));
        }}
      >
        <p className="text-lg font-bold">
          <Trans>Search channels</Trans>
        </p>
        <TextInput
          type="search"
          autoComplete="off"
          enterKeyHint="search"
          aria-label={t`Search channels`}
          value={typed}
          onValueChange={setTyped}
        />
      </form>
    </div>
  );
}

export function BoxChannels({
  group: chosen,
  find,
  title,
  sources,
}: {
  group: string;
  find: string;
  /** The way to the group, from its category in. */
  title: string[];
  sources: EventSource[] | undefined;
}) {
  const group = find ? foundGroup(find) : chosen;
  const pages = useChannelPages(group, { sources });
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = pages;
  const [byName, setByName] = React.useState(false);
  const read = React.useMemo(() => channelsOf(pages.data?.pages), [pages.data]);
  const channels = React.useMemo(
    () => (byName ? sortedByName(read) : read),
    [read, byName]
  );
  const total = Math.max(totalOf(pages.data?.pages), channels.length);
  React.useEffect(() => setLineup(channels), [channels]);
  const now = useNow();
  const playback = titleOf(usePlayback());
  const docked = !!playback?.mini;
  const playingId = docked ? playback.itemId : undefined;
  const picker = useVersionPicker();
  const setFavorite = useSetFavorite();

  const [active, setActive] = React.useState(0);
  const [placed, setPlaced] = React.useState({ row: 0 });
  const place = (row: number) => {
    setActive(row);
    setPlaced({ row });
  };
  const [open, setOpen] = React.useState<'options' | 'search' | 'guide'>();
  const root = React.useRef<HTMLDivElement>(null);
  const shown = usePageShown();
  const listed = channels.length > 0;
  React.useEffect(() => {
    if (!shown || open) return;
    const list = root.current?.querySelector<HTMLElement>(
      '[data-ui=channel-list]'
    );
    if (list) focusOn(list);
  }, [shown, open, listed]);

  const channel = channels[active] as BaseItemDto | undefined;
  const { schedules, onRange, range } = useRowSchedules(channels, {
    pinned: active,
  });
  const programmes = channel && schedules.get(channel.Id!);

  const play = (picked: BaseItemDto) => {
    rememberChannel(picked.Id);
    if (canPreview())
      playDocked({
        itemId: picked.Id!,
        sourceId: lastVersions.get(picked.Id!)?.id ?? '',
        startMs: 0,
      });
    else picker.play(picked);
  };
  const watch = (picked: BaseItemDto) =>
    docked && playingId === picked.Id ? expandPlayback() : play(picked);

  /** The channel's row, reading on to it. */
  const rowOf = async (match: (c: BaseItemDto) => boolean) => {
    let list = channels;
    let more = hasNextPage;
    let at = list.findIndex(match);
    for (let page = 0; at < 0 && more && page < FAR_PAGES; page++) {
      const next = await fetchNextPage();
      list = next.data ? channelsOf(next.data.pages) : list;
      more = next.hasNextPage;
      at = list.findIndex(match);
    }
    return { at, channel: list[at] as BaseItemDto | undefined };
  };
  // Opens on the channel watched last, already playing.
  const opened = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!pages.data || opened.current === group) return;
    const first = opened.current === null;
    opened.current = group;
    const id = playingId ?? lastChannelId();
    if (!id) return place(0);
    void rowOf((c) => c.Id === id).then(({ at, channel }) => {
      place(Math.max(0, at));
      if (first && channel && !docked && canPreview()) play(channel);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once a group
  }, [pages.data, group]);

  // Another one picked while watching is the one to come back to.
  React.useEffect(() => {
    const at = channels.findIndex((c) => c.Id === playingId);
    if (at >= 0) place(at);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as the channel changes
  }, [playingId]);

  React.useEffect(() => {
    if (
      hasNextPage &&
      !isFetchingNextPage &&
      (byName
        ? (pages.data?.pages.length ?? 0) < FAR_PAGES
        : Math.max(range.last, active) >= channels.length - BATCH)
    )
      void fetchNextPage();
  }, [
    range.last,
    active,
    byName,
    channels.length,
    pages.data,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
  ]);

  const byNumber = useChannelByNumber();
  const numbers = useNumberEntry(async (number) => {
    const { at } = await rowOf((c) => c.ChannelNumber === number);
    if (at >= 0) {
      place(at);
      return true;
    }
    if (group === ALL) return false;
    const other = await byNumber(number);
    if (!other) return false;
    rememberChannel(other.Id);
    navigate(to.live({ group: ALL }), { replace: true });
    return true;
  }, toast);

  const favourite = () => {
    if (!channel) return;
    const name = channel.Name ?? '';
    const on = !channel.UserData?.IsFavorite;
    setFavorite.mutate({ itemId: channel.Id!, favorite: on });
    toast(on ? t`${name} is a favourite` : t`${name} is no longer a favourite`);
  };
  const sort = () => {
    const id = channel?.Id;
    const next = !byName;
    setByName(next);
    const list = next ? sortedByName(read) : read;
    place(
      Math.max(
        0,
        list.findIndex((c) => c.Id === id)
      )
    );
  };
  const showGuide = () => {
    if (!channel) return;
    // The list comes back on the row it was left on.
    place(active);
    setOpen('guide');
  };
  const press = {
    red: showGuide,
    green: sort,
    yellow: favourite,
    blue: () => setOpen('search'),
  };
  const leave = () => {
    rememberChannel(channel?.Id);
    goBackInApp(to.live());
  };
  useAction('back', leave, !open);
  useAction('player.jump', (digit) => numbers.type(digit), !open);
  const onKey = (key: string) => {
    const colour = colourOf(key);
    if (colour) press[colour]();
    else if (/^[0-9]$/.test(key)) numbers.type(key);
    else return false;
    return true;
  };

  // In the guide too, as what plays in the corner stops without its place.
  const picture = (
    <Preview
      channel={channel}
      programme={programmes ? airingAt(programmes, now) : undefined}
      playing={docked}
      onPress={() => channel && watch(channel)}
      className="w-[min(100%,72dvh)] flex-none"
    />
  );
  if (open === 'guide' && channel)
    return (
      <BoxGuide
        channel={channel}
        picture={picture}
        onWatch={() => {
          setOpen(undefined);
          watch(channel);
        }}
        onClose={() => setOpen(undefined)}
      />
    );

  const favourited = !!channel?.UserData?.IsFavorite;
  const above = title.slice(0, -1).join(' / ');
  return (
    <div ref={root} data-ui="live-tv" data-view="box" className={BOX_PAGE}>
      {numbers.typed && (
        <NumberEntry typed={numbers.typed} className="fixed z-50" />
      )}
      <div className="flex-none">
        <p className="h-5 truncate text-sm font-semibold text-[--muted]">
          {above}
        </p>
        <h1 data-ui="page-title" className="truncate text-3xl font-bold">
          {title.at(-1)}
        </h1>
      </div>
      <div className="flex min-h-0 flex-1 gap-8">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!listed && (pages.isPending || !hasNextPage) ? (
            // Takes the keys meanwhile, so the page left behind doesn't.
            <div
              role="listbox"
              tabIndex={0}
              data-ui="channel-list"
              data-focus="own"
              aria-label={t`Channels`}
              className="outline-none"
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'Escape') leave();
                else if (!onKey(e.key) && !e.key.startsWith('Arrow')) return;
                e.preventDefault();
              }}
            >
              {pages.isPending ? (
                <div className="space-y-2 p-1">
                  {eventsOf(group) !== undefined && <FindingEvents />}
                  {Array.from({ length: 7 }, (_, i) => (
                    <Skeleton key={i} className="h-[68px] w-full rounded-xl" />
                  ))}
                </div>
              ) : (
                <p className="p-4 text-[--muted]">
                  <Trans>Nothing here right now.</Trans>
                </p>
              )}
            </div>
          ) : (
            <ChannelList
              className="min-h-0 flex-1"
              channels={channels}
              total={total}
              schedules={schedules}
              now={now}
              placed={placed}
              playingId={playingId}
              onActive={setActive}
              onLeaveUp={() => !hasNextPage && place(channels.length - 1)}
              onLeaveLeft={leave}
              onLeaveRight={press.red}
              onMenu={() => setOpen('options')}
              onKey={onKey}
              onPlay={watch}
              onRange={onRange}
            />
          )}
        </div>
        <aside
          data-ui="live-side"
          className="flex min-h-0 w-[45%] flex-none flex-col gap-5"
        >
          {picture}
          {channel && (
            <ChannelDetails
              channel={channel}
              programmes={programmes}
              now={now}
              playing={docked && playingId === channel.Id}
            />
          )}
        </aside>
      </div>
      <KeyHints
        hints={[
          [
            t`OK`,
            docked && playingId === channel?.Id ? t`Full screen` : t`Watch`,
          ],
          ['←', t`Groups`],
          ['→', t`TV guide`],
          [t`Hold OK`, t`Favourite, sort and search`],
        ]}
      />
      {open === 'options' && channel && (
        <Options
          title={channel.Name ?? ''}
          held={usingKeys()}
          options={[
            {
              label: favourited ? t`Remove favourite` : t`Add favourite`,
              run: press.yellow,
            },
            { label: t`TV guide`, run: press.red },
            {
              label: byName ? t`Sort by number` : t`Sort by name`,
              run: press.green,
            },
            { label: t`Search channels`, run: press.blue },
          ]}
          onClose={() => setOpen(undefined)}
        />
      )}
      {open === 'search' && <Search onClose={() => setOpen(undefined)} />}
    </div>
  );
}

const sortedByName = (list: BaseItemDto[]) =>
  [...list].sort((a, b) => (a.Name ?? '').localeCompare(b.Name ?? ''));

const GUIDE_ROWS = 8;
const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
const dayAfter = (start: number, days: number) =>
  new Date(start).setDate(new Date(start).getDate() + days);

/** One channel's programmes, a day at a time. */
function BoxGuide({
  channel,
  picture,
  onWatch,
  onClose,
}: {
  channel: BaseItemDto;
  picture: React.ReactNode;
  onWatch(): void;
  onClose(): void;
}) {
  const now = useNow();
  const today = midnight(now);
  const range = useGuideRange().data;
  const reminders = useReminders();
  const picker = useVersionPicker();
  const ahead =
    range && range.to > now
      ? Math.max(1, Math.ceil((range.to - today) / DAY_MS))
      : GUIDE_DAYS;
  const days = Math.min(GUIDE_DAYS, ahead);
  const [day, setDay] = React.useState(0);
  const [onDays, setOnDays] = React.useState(false);
  const start = dayAfter(today, day);
  const batch = React.useMemo(() => [[channel]], [channel]);
  const schedules = useSchedules(batch, {
    from: start,
    to: dayAfter(today, day + 1),
  });
  const programmes = React.useMemo(
    () => schedules.get(channel.Id!) ?? [],
    [schedules, channel.Id]
  );
  const [picked, setPicked] = React.useState<{ day: number; at: number }>();
  const airing = programmes.findIndex(
    (p) => startOf(p) <= now && now < endOf(p)
  );
  const at = Math.min(
    picked?.day === day ? picked.at : Math.max(0, day ? 0 : airing),
    Math.max(0, programmes.length - 1)
  );
  const programme = programmes[at] as BaseItemDto | undefined;

  const root = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (root.current) focusOn(root.current);
  }, []);
  useAction('back', onClose);

  const later = !!programme && startOf(programme) > now;
  const replay = !!programme && caughtUp(programme);
  const remind = () => {
    if (!programme || !later) return;
    const time = airTime(programme.StartDate!) ?? '';
    if (reminders.toggle(programme))
      toast.success(t`You'll be reminded at ${time}`);
    else toast(t`Reminder removed`);
  };
  const fromStart = () => {
    if (!programme || !replay) return;
    if (canPreview())
      playDocked({ itemId: programme.Id!, sourceId: '', startMs: 0 });
    else picker.play(programme);
    onClose();
  };
  const select = useSelectKey(() => {
    if (onDays) setOnDays(false);
    else if (later) remind();
    else if (programme && endOf(programme) <= now) fromStart();
    else onWatch();
  });
  const move = (sign: number) => {
    if (onDays) setDay(Math.max(0, Math.min(days - 1, day + sign)));
    else if (programmes[at + sign]) setPicked({ day, at: at + sign });
    // A day still being read has no end yet.
    else if (!programmes.length) return;
    // On past a day's end to the next one.
    else if (sign > 0 && day < days - 1) {
      setPicked({ day: day + 1, at: 0 });
      setDay(day + 1);
    } else if (sign < 0 && day > 0) {
      setPicked({ day: day - 1, at: Infinity });
      setDay(day - 1);
    }
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const colour = colourOf(e.key);
    if (colour === 'red') onWatch();
    else if (colour === 'green') remind();
    else if (colour === 'yellow') fromStart();
    else if (colour === 'blue') onClose();
    else if (isSelect(e)) select.down(e);
    else if (e.key === 'ArrowDown') move(1);
    else if (e.key === 'ArrowUp') move(-1);
    else if (e.key === 'ArrowLeft') {
      if (onDays) onClose();
      else setOnDays(true);
    } else if (e.key === 'ArrowRight') setOnDays(false);
    else if (e.key === 'Escape') onClose();
    else return;
    e.preventDefault();
  };

  const from = Math.floor(at / GUIDE_ROWS) * GUIDE_ROWS;
  const shownTime = programme
    ? [programme.StartDate, programme.EndDate]
        .map((iso) => iso && airTime(iso))
        .join(' - ')
    : '';
  return (
    <div
      ref={root}
      role="listbox"
      tabIndex={0}
      data-ui="live-guide-one"
      data-focus="own"
      aria-label={t`TV guide`}
      className={cn(BOX_PAGE, 'outline-none')}
      onKeyDown={onKeyDown}
      onKeyUp={select.up}
      onBlur={select.drop}
    >
      <div className="flex-none">
        <p className="h-5 truncate text-sm font-semibold text-[--muted]">
          <Trans>TV guide</Trans>
        </p>
        <h1 data-ui="page-title" className="truncate text-3xl font-bold">
          {channel.Name}
        </h1>
      </div>
      <div className="flex min-h-0 flex-1 gap-6">
        <div className="w-40 flex-none">
          {Array.from({ length: days }, (_, i) => (
            <div key={i} className="h-12 p-1">
              <div
                role="option"
                aria-selected={i === day}
                data-focus-frame={(i === day && onDays) || undefined}
                className={cn(rowLook(i === day), 'h-full')}
                onClick={() => setDay(i)}
              >
                {i === 0
                  ? t`Today`
                  : i === 1
                    ? t`Tomorrow`
                    : dayLabel(new Date(dayAfter(today, i)).toISOString())}
              </div>
            </div>
          ))}
        </div>
        <div className="min-w-0 flex-1 overflow-hidden">
          {programmes.slice(from, from + GUIDE_ROWS).map((p, i) => {
            const on = from + i === at;
            const airs = startOf(p) <= now && now < endOf(p);
            return (
              <div key={p.Id} className="h-14 p-1">
                <div
                  role="option"
                  aria-selected={on}
                  data-focus-frame={(on && !onDays) || undefined}
                  className={cn(rowLook(on, endOf(p) <= now), 'h-full')}
                  onClick={() => setPicked({ day, at: from + i })}
                >
                  <span className="w-20 flex-none text-sm tabular-nums text-[--muted]">
                    {p.StartDate && airTime(p.StartDate)}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{p.Name}</span>
                  {airs && (
                    <span className="flex-none rounded-md bg-red-600 px-2 py-0.5 text-xs font-bold uppercase text-white">
                      <Trans>Live</Trans>
                    </span>
                  )}
                  {reminders.has(p.Id) && (
                    <BiSolidBell
                      aria-label={t`Reminder set`}
                      className="flex-none"
                    />
                  )}
                </div>
              </div>
            );
          })}
          {!programmes.length && (
            <p className="p-4 text-[--muted]">
              <Trans>No guide for this channel.</Trans>
            </p>
          )}
        </div>
        <div className="w-[36%] flex-none space-y-2">
          <div className="!mb-5">{picture}</div>
          {programme && (
            <>
              <p className="text-sm font-semibold tabular-nums text-[--muted]">
                {shownTime}
              </p>
              <h2 className="line-clamp-3 text-2xl font-bold">
                {programme.Name}
              </h2>
              {programme.Overview && (
                <p className="line-clamp-6 text-sm text-gray-300">
                  {programme.Overview}
                </p>
              )}
            </>
          )}
        </div>
      </div>
      <KeyHints
        hints={[
          [
            t`OK`,
            onDays
              ? t`Programmes`
              : later
                ? reminders.has(programme.Id)
                  ? t`Remove reminder`
                  : t`Remind me`
                : programme && endOf(programme) <= now && replay
                  ? t`From the start`
                  : t`Watch`,
          ],
          ['←', onDays ? t`Channels` : t`Days`],
          [t`Back`, t`Channels`],
        ]}
      />
    </div>
  );
}
