import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import type { IconType } from 'react-icons';
import {
  LuBaby,
  LuBookOpen,
  LuCalendarClock,
  LuChevronDown,
  LuChevronRight,
  LuChevronUp,
  LuClapperboard,
  LuFilm,
  LuGlobe,
  LuInfinity,
  LuLanguages,
  LuListTree,
  LuMonitorPlay,
  LuMoon,
  LuMusic,
  LuNewspaper,
  LuRadio,
  LuSparkles,
  LuTrophy,
  LuTv,
} from 'react-icons/lu';
import { cn } from '@aiostreams/ui/core/styling';
import { focusOn, runAction, useAction } from '@/lib/input';
import { useSelectKey } from '../select-key';
import { airTime, dateFormat } from '@/lib/format';
import { posterUrl } from '@/lib/artwork/urls';
import { useSession } from '@/lib/jellyfin/session';
import { CachedImage } from '@/components/cached-image';
import { FIT_WINDOW, PAGE_TOP } from '@/components/shell/page';
import { navigate, to } from '@/lib/paths';
import { usePageShown } from '@/lib/page-shown';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import {
  ALL,
  FAVOURITES,
  RECENT,
  airingAt,
  lastCategory,
  lastGroup,
  rememberCategory,
  rememberGroup,
  startOf,
  useChannelPages,
  useNow,
  useSchedules,
  type ChannelGroup,
} from '../live-tv';
import {
  openedAt,
  placeOf,
  placeText,
  type Categories,
  type Entry,
} from '../categories';
import { rowLook } from './look';

const TV = 'live:tv';

/** A card's picture, by its category. */
const ICONS: Record<string, IconType> = {
  [TV]: LuTv,
  events: LuCalendarClock,
  sports: LuTrophy,
  movies: LuFilm,
  kids: LuBaby,
  series: LuClapperboard,
  news: LuNewspaper,
  documentaries: LuBookOpen,
  music: LuMusic,
  always: LuInfinity,
  services: LuMonitorPlay,
  languages: LuLanguages,
  countries: LuGlobe,
  radio: LuRadio,
  religion: LuSparkles,
  relax: LuMoon,
  sharp: LuTv,
  groups: LuListTree,
};
const COUNTRY = 'country:';

/** Rows of the list above the card, of which the keys' own stays third. */
const ROWS = 6;
const AT = 2;
/** The cards shown, around the keys' own. */
const OFFSETS = [-2, -1, 0, 1, 2];

function Card({ entry, selected }: { entry: Entry; selected?: boolean }) {
  const country = entry.id.startsWith(COUNTRY)
    ? entry.id.slice(COUNTRY.length)
    : undefined;
  const Icon = ICONS[entry.id] ?? LuTv;
  return (
    <div
      data-ui="live-card"
      data-active={selected || undefined}
      className={cn(
        'flex flex-col items-center justify-center gap-3 rounded-2xl',
        selected
          ? 'h-44 w-72 bg-white/10 text-white'
          : 'h-36 w-56 bg-white/5 text-[--muted]'
      )}
    >
      {country && country.length <= 4 ? (
        <span
          className={cn(
            'font-bold leading-none',
            selected ? 'text-6xl' : 'text-4xl'
          )}
        >
          {country}
        </span>
      ) : (
        <Icon className={selected ? 'text-6xl' : 'text-4xl'} />
      )}
      <span
        className={cn(
          'max-w-[90%] truncate font-semibold',
          selected ? 'text-xl' : 'text-base'
        )}
      >
        {entry.name}
      </span>
    </div>
  );
}

/** What was watched last, beside the groups. */
function LastChannel({ channel }: { channel: BaseItemDto }) {
  const { client } = useSession();
  const now = useNow();
  const batch = React.useMemo(() => [[channel]], [channel]);
  const programmes = useSchedules(batch).get(channel.Id!) ?? [];
  const current = airingAt(programmes, now);
  const next = programmes.find((p) => startOf(p) > now);
  const logo = posterUrl(client, channel, { maxWidth: 240 });
  return (
    <div data-ui="live-last" className="w-full max-w-64 space-y-1 text-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-[--muted]">
        <Trans>Last watched</Trans>
      </p>
      {logo && (
        <div className="!my-3 flex h-20 w-36 items-center justify-center rounded-xl bg-white/5 p-2">
          <CachedImage
            src={logo}
            alt=""
            className="h-full w-full object-contain"
          />
        </div>
      )}
      <p className="line-clamp-2 text-base font-semibold">{channel.Name}</p>
      {current && (
        <p className="truncate text-gray-300">
          <Trans>Now</Trans>: {current.Name}
        </p>
      )}
      {next && (
        <p className="truncate text-[--muted]">
          <Trans>Next</Trans>: {next.Name}
        </p>
      )}
    </div>
  );
}

/** The first card: what a box's own TV entry holds, before the categories. */
function cardsOf(
  groups: ChannelGroup[],
  categories: Categories | undefined
): Entry[] {
  const own = (id: string) => {
    const group = groups.find((g) => g.id === id);
    return group ? [{ id, name: group.name, title: group.name }] : [];
  };
  const listed = categories?.list ?? [];
  const tv: Entry = {
    id: TV,
    name: t`TV`,
    title: t`TV`,
    inside: [
      ...own(ALL),
      ...own(FAVOURITES),
      ...own(RECENT),
      // Pinned groups stand among the categories by themselves.
      ...listed.filter(
        (e) => !e.inside && ![ALL, FAVOURITES, RECENT].includes(e.id)
      ),
      ...(categories
        ? []
        : groups
            .filter((g) => ![ALL, FAVOURITES, RECENT].includes(g.id))
            .map((g) => ({ id: g.id, name: g.name, title: g.name }))),
    ],
  };
  return [tv, ...listed.filter((e) => e.inside)];
}

export function BoxMenu({
  groups,
  categories,
}: {
  groups: ChannelGroup[];
  categories: Categories | undefined;
}) {
  const cards = React.useMemo(
    () => cardsOf(groups, categories),
    [groups, categories]
  );
  /** The folders open in the card's list, and the row in each, outermost first. */
  const [place, setPlace] = React.useState<{ card: number; rows: number[] }>(
    () => {
      const group = lastGroup();
      const inTv = cards[0].inside!.findIndex((e) => e.id === group);
      const from = categories && placeOf(categories, group, lastCategory());
      const opened = categories && from ? openedAt(categories, from) : [];
      const card = cards.findIndex((c) => c.id === opened[0]?.id);
      if (card < 1 || (inTv >= 0 && !lastCategory()))
        return { card: 0, rows: [Math.max(0, inTv)] };
      const ids = [...opened.slice(1).map((e) => e.id), group];
      let entries = cards[card].inside!;
      const rows = ids.map((id) => {
        const at = Math.max(
          0,
          entries.findIndex((e) => e.id === id)
        );
        entries = entries[at]?.inside ?? entries;
        return at;
      });
      return { card, rows };
    }
  );
  const card = Math.min(place.card, cards.length - 1);
  // Each folder open, from the card's own list in.
  const lists: Entry[][] = [cards[card].inside!];
  for (const row of place.rows.slice(0, -1)) {
    const inside = lists.at(-1)![row]?.inside;
    if (!inside) break;
    lists.push(inside);
  }
  const rows = place.rows.slice(0, lists.length);
  const list = lists.at(-1)!;
  const row = Math.min(rows.at(-1) ?? 0, list.length - 1);
  const folder = lists.length > 1 ? lists.at(-2)![rows.at(-2)!] : undefined;

  const root = React.useRef<HTMLDivElement>(null);
  const shown = usePageShown();
  React.useEffect(() => {
    if (shown && root.current) focusOn(root.current);
  }, [shown]);

  const setRow = (next: number) =>
    setPlace({ card, rows: [...rows.slice(0, -1), next] });
  const step = (sign: number) =>
    // Around and around, as the list has no ends.
    setRow((row + sign + list.length) % list.length);
  const turn = (sign: number) =>
    setPlace({
      card: (card + sign + cards.length) % cards.length,
      rows: [0],
    });
  const pick = () => {
    const entry = list[row];
    if (!entry) return;
    if (entry.inside) {
      setPlace({ card, rows: [...rows.slice(0, -1), row, 0] });
      return;
    }
    const names = [
      cards[card],
      ...lists.slice(1).map((_, i) => lists[i][rows[i]]),
    ];
    rememberCategory(
      card === 0 ? '' : placeText(names.map((e) => e.id) as [string])
    );
    rememberGroup(entry.id);
    navigate(to.live({ group: entry.id }));
  };
  // From the outermost, Back leaves as from any page.
  useAction(
    'back',
    () => setPlace({ card, rows: rows.slice(0, -1) }),
    rows.length > 1
  );

  const select = useSelectKey(pick);
  const onKeyDown = (e: React.KeyboardEvent) => {
    switch (e.key) {
      case 'ArrowDown':
        step(1);
        break;
      case 'ArrowUp':
        step(-1);
        break;
      case 'ArrowLeft':
        turn(-1);
        break;
      case 'ArrowRight':
        turn(1);
        break;
      case 'Enter':
      case ' ':
        select.down(e);
        break;
      case 'Escape':
        runAction('back');
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const recent = useChannelPages(RECENT).data?.pages[0]?.Items?.[0];
  const now = useNow();
  const around = list.length >= ROWS;
  const beside = (offset: number) =>
    cards[(card + offset + cards.length) % cards.length];
  return (
    <div
      ref={root}
      role="listbox"
      tabIndex={0}
      data-ui="live-menu"
      data-focus="own"
      data-nav-start
      aria-label={t`Live TV`}
      className={cn(
        'relative z-[1] flex flex-col gap-6 overflow-hidden px-4 pb-6 outline-none lg:ps-0 lg:pe-10',
        PAGE_TOP,
        FIT_WINDOW
      )}
      onKeyDown={onKeyDown}
      onKeyUp={select.up}
      onBlur={select.drop}
    >
      <div className="flex flex-none items-baseline justify-between">
        <h1 data-ui="page-title" className="text-3xl font-bold">
          <Trans>Live TV</Trans>
        </h1>
        <p className="text-sm font-semibold text-[--muted]">
          {dateFormat({
            weekday: 'long',
            month: 'long',
            day: 'numeric',
          }).format(now)}
          <span className="ms-3 tabular-nums text-white">
            {airTime(new Date(now).toISOString())}
          </span>
        </p>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[1fr_24rem_1fr] items-center gap-8">
        <span />
        <div className="flex h-full min-h-0 flex-col items-center justify-center">
          <p
            className={cn(
              'h-6 max-w-full truncate text-sm font-semibold text-[--muted]',
              !folder && 'invisible'
            )}
          >
            {folder?.name ?? '-'}
          </p>
          <div
            data-ui="live-menu-list"
            className="flex w-full flex-col items-center rounded-3xl bg-black/50 px-2 py-1.5"
          >
            <LuChevronUp className="flex-none text-2xl text-[--muted]" />
            <div className="w-full">
              {Array.from({ length: ROWS }, (_, i) => {
                const at = row + i - AT;
                const entry = around
                  ? list[(at + list.length) % list.length]
                  : list[at];
                return (
                  <div key={i} className="h-12 p-1">
                    {entry && (
                      <div
                        role="option"
                        aria-selected={i === AT}
                        data-ui="live-menu-row"
                        data-active={i === AT || undefined}
                        data-focus-frame={i === AT || undefined}
                        className={cn(rowLook(i === AT), 'h-full')}
                        onClick={() => (i === AT ? pick() : step(i - AT))}
                      >
                        <span className="min-w-0 flex-1 truncate">
                          {entry.name}
                        </span>
                        {entry.inside && (
                          <LuChevronRight className="flex-none text-[--muted] rtl:-scale-x-100" />
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <LuChevronDown className="flex-none text-2xl text-[--muted]" />
          </div>
        </div>
        {recent ? <LastChannel channel={recent} /> : <span />}
      </div>

      <div className="flex flex-none items-center justify-center gap-5">
        {OFFSETS.map((offset) => (
          <div
            key={offset}
            className="flex-none"
            onClick={() => (offset ? turn(offset) : pick())}
          >
            <Card entry={beside(offset)} selected={!offset} />
          </div>
        ))}
      </div>
    </div>
  );
}
