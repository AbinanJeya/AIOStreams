import { i18n } from '@lingui/core';
import { t } from '@lingui/core/macro';
import React from 'react';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { settings, useSetting } from '@/lib/settings';
import {
  ALL,
  FAVOURITES,
  RECENT,
  eventGroup,
  themeGroup,
  type ChannelGroup,
} from './live-tv';
import { eventsGroup, standing, type EventSource } from './events';
import {
  KINDS,
  SERVICES,
  SMALL_TOPICS,
  SPORTS,
  TOPICS,
  countryName,
  isAlwaysOn,
  isEvents,
  isSporty,
  kindOf,
  languages,
  languagesOf,
  plain,
  read,
  sportOf,
  themeOf,
  isSport,
  type Read,
} from './words';

/**
 * Fork only. The server's groups sorted into categories by what their names
 * say, as an IPTV provider writes them: a country's code, a bar and a name. A
 * group is in every category that suits it, and all of them stay as they were.
 */

export interface Entry {
  id: string;
  /** Within what holds it. */
  name: string;
  /** On its own. */
  title: string;
  /** The entries of a category, or of one inside it; missing for a group. */
  inside?: Entry[];
}

export interface Categories {
  list: Entry[];
  /** A group by its id here. */
  find(id: string): Entry | undefined;
  /** The groups the events lists are read from. */
  sources: EventSource[];
}

const ALL_GROUPS = 'groups';
const EVENTS = 'events';

/** Fewer groups than this need no categories. */
const SORTED_FROM = 30;
/** And a list of more than this is sorted further. */
const LONG_LIST = 12;

const COUNTRY = 'country:';

/** Your own countries, first to last, and then all the others alike. */
export function ranking(pins: string[]) {
  const pinned = pins
    .filter((id) => id.startsWith(COUNTRY))
    .map((id) => id.slice(COUNTRY.length));
  return {
    pinned,
    rank(code?: string) {
      const at = code ? pinned.indexOf(code) : -1;
      return at < 0 ? pinned.length : at;
    },
  };
}

interface Sorted extends ChannelGroup, Read {
  /** Without its country. */
  short: string;
}

/** The ways a long list is sorted further. */
type Way = 'country' | 'kind' | 'sport';

function sort(groups: ChannelGroup[], pins: string[]): Categories {
  const { pinned, rank } = ranking(pins);
  const own = groups.filter((g) => [FAVOURITES, RECENT, ALL].includes(g.id));
  const known = groups
    .filter((g) => !own.includes(g))
    .map((g): Sorted => {
      const said = read(g.name);
      return {
        ...g,
        ...said,
        short: said.code
          ? g.name.slice(g.name.indexOf('|') + 1).trim()
          : g.name,
      };
    });
  // Your own countries come first in every list; sorting keeps the provider's order otherwise.
  const ranked = [...known].sort((a, b) => rank(a.code) - rank(b.code));

  const every = new Map<string, Entry>();
  const entry = (made: Entry): Entry => {
    if (!every.has(made.id)) every.set(made.id, made);
    return made;
  };
  const whole = (g: ChannelGroup) =>
    entry({ id: g.id, name: g.name, title: g.name });
  const group = (g: Sorted) =>
    isEvents(g)
      ? entry({ id: eventGroup(g.id), name: g.name, title: g.name })
      : whole(g);
  const folder = (
    id: string,
    name: string,
    inside: Entry[],
    title = name
  ): Entry[] => (inside.length ? [entry({ id, name, title, inside })] : []);

  const byName = (a: { name: string }, b: { name: string }) =>
    a.name.localeCompare(b.name, i18n.locale);

  /** The parts of a list one way, in the order they show; what fits none comes last, as it is. */
  const partsOf = (list: Sorted[], way: Way) => {
    const part = (id: string, name: string, of: (g: Sorted) => boolean) => ({
      id,
      name,
      groups: list.filter(of),
    });
    const parts =
      way === 'kind'
        ? KINDS.map((k) => part(k.id, k.name(), (g) => kindOf(g) === k))
        : way === 'sport'
          ? SPORTS.map((s) => part(s.id, s.name(), (g) => sportOf(g) === s.id))
          : [...new Set(list.flatMap((g) => g.code ?? []))]
              .map((code) =>
                part(code, countryName(code)!, (g) => g.code === code)
              )
              .sort((a, b) => rank(a.id) - rank(b.id) || byName(a, b));
    const filled = parts.filter((p) => p.groups.length);
    return {
      parts: filled,
      rest: list.filter((g) => !filled.some((p) => p.groups.includes(g))),
    };
  };

  /** A list's groups, in folders where there are many. */
  const arranged = (id: string, list: Sorted[], ways: Way[]): Entry[] => {
    const alike = !!list[0]?.code && list.every((g) => g.code === list[0].code);
    const plainly = (some: Sorted[]) =>
      some.map((g) => (alike ? { ...group(g), name: g.short } : group(g)));
    const [way, ...others] = ways;
    if (list.length <= LONG_LIST || !way) return plainly(list);
    const { parts, rest } = partsOf(list, way);
    if (parts.length + rest.length < 2) return arranged(id, list, others);
    return [
      ...parts.flatMap((p) =>
        p.groups.length === 1
          ? plainly(p.groups)
          : folder(
              `${id}/${p.id}`,
              p.name,
              arranged(`${id}/${p.id}`, p.groups, others)
            )
      ),
      ...plainly(rest),
    ];
  };

  const country = (code: string) =>
    folder(
      COUNTRY + code,
      countryName(code)!,
      arranged(
        `in:${code}`,
        known.filter((g) => g.code === code),
        ['kind', 'sport']
      )
    );
  const codes = [...new Set(known.flatMap((g) => g.code ?? []))];
  const away = codes
    .filter((code) => !pinned.includes(code))
    .map((code) => ({ code, name: countryName(code)! }))
    .sort(byName);

  /** What is found by a theme's words in the groups of others. */
  const more = (id: string) => {
    const name = themeOf(id)!.name();
    const title = t`More ${name}`;
    return entry({ id: themeGroup(id), name: title, title });
  };
  const events = ranked.filter(isEvents);
  const happening = (id: string, name: string, title = name) =>
    entry({ id: eventsGroup(id), name, title });

  const sorted = [
    ...(events.length
      ? folder(EVENTS, t`Events`, [
          happening('now', t`On now`),
          happening('today', t`Today`, t`Events today`),
          happening('tomorrow', t`Tomorrow`, t`Events tomorrow`),
          happening('later', t`Later this week`),
          ...SPORTS.map((s) => {
            const name = s.name();
            return happening(s.id, name, t`${name} events`);
          }),
          happening('other', t`Everything else`),
          ...folder(
            'event-groups',
            t`Event groups`,
            arranged('event-groups', events, ['country', 'sport'])
          ),
        ])
      : []),
    ...folder('sports', t`Sports`, [
      ...SPORTS.flatMap((sport) => {
        const name = sport.name();
        const inside = ranked.filter((g) => sportOf(g) === sport.id);
        const id = `sport:${sport.id}`;
        return folder(id, name, [
          ...(events.length ? [happening(sport.id, t`${name} events`)] : []),
          ...arranged(id, inside, ['country']),
          ...(sport.terms.length ? [more(sport.id)] : []),
        ]);
      }),
      ...folder(
        'sport:channels',
        t`Sports channels`,
        arranged(
          'sport:channels',
          ranked.filter((g) => !sportOf(g) && !isEvents(g) && isSporty(g)),
          ['country']
        )
      ),
    ]),
    ...TOPICS.flatMap((topic) =>
      folder(
        topic.id,
        topic.name(),
        arranged(
          topic.id,
          ranked.filter(
            (g) => topic.like.test(g.text) && !sportOf(g) && !isEvents(g)
          ),
          ['country']
        )
      )
    ),
    ...folder(
      'always',
      t`24/7`,
      arranged('always', ranked.filter(isAlwaysOn), ['country'])
    ),
    ...folder(
      'services',
      t`Streaming services`,
      SERVICES.flatMap((service) =>
        folder(
          `service:${service.id}`,
          service.name(),
          arranged(
            `service:${service.id}`,
            ranked.filter((g) => service.like.test(g.text)),
            ['country']
          )
        )
      )
    ),
    ...folder(
      'languages',
      t`Languages`,
      languages()
        .map((l) => ({
          ...l,
          groups: ranked.filter((g) => languagesOf(g).includes(l.id)),
        }))
        .filter((l) => l.groups.length)
        // The ones spoken in your own countries' groups first.
        .sort(
          (a, b) =>
            Number(rank(a.groups[0].code) === pinned.length) -
              Number(rank(b.groups[0].code) === pinned.length) || byName(a, b)
        )
        .flatMap((l) =>
          folder(`language:${l.id}`, l.name, [
            ...arranged(`language:${l.id}`, l.groups, [
              'country',
              'kind',
              'sport',
            ]),
            ...(themeOf(l.id) ? [more(l.id)] : []),
          ])
        )
    ),
    ...pinned.filter((code) => codes.includes(code)).flatMap(country),
    ...folder(
      'countries',
      t`Other countries`,
      away.flatMap(({ code }) => country(code))
    ),
    ...SMALL_TOPICS.flatMap((topic) =>
      folder(
        topic.id,
        topic.name(),
        arranged(
          topic.id,
          ranked.filter((g) => topic.like.test(g.text)),
          ['country']
        )
      )
    ),
    ...folder(ALL_GROUPS, t`All groups`, [
      ...own.filter((g) => g.id === ALL).map(whole),
      ...known.map(whole),
    ]),
  ];
  return {
    list: [
      ...own.filter((g) => g.id !== ALL).map(whole),
      ...pins.flatMap((id) =>
        id.startsWith(COUNTRY) ? [] : (every.get(id) ?? [])
      ),
      ...sorted,
    ],
    find: (id) => {
      const found = every.get(id);
      return found?.inside ? undefined : found;
    },
    sources: events
      .filter((g) => !pinned.length || rank(g.code) < pinned.length)
      .map(({ id, text, code }) => ({ id, text, code })),
  };
}

/** Nothing where the server has too few groups to sort. */
export function useCategories(groups: ChannelGroup[]): Categories | undefined {
  const [pins] = useSetting(settings.interface.livePins);
  return React.useMemo(
    () => (groups.length < SORTED_FROM ? undefined : sort(groups, pins)),
    [groups, pins]
  );
}

/** What is open in the columns: a category, and what is open inside it. */
export type Place = [category: string, ...inside: string[]];

export const placeText = (place: Place) => place.join('>');

/** What is open at a place, from the category in; less where it is gone. */
export function openedAt({ list }: Categories, place: Place): Entry[] {
  const opened: Entry[] = [];
  let entries: Entry[] | undefined = list;
  for (const id of place) {
    const next: Entry | undefined = entries?.find((e) => e.id === id);
    if (!next || (opened.length && !next.inside)) break;
    opened.push(next);
    entries = next.inside;
  }
  return opened;
}

/** Where to show a group: the place it was opened from, if it is still there, else the first with it. */
export function placeOf(
  categories: Categories,
  id: string,
  from: string | null
): Place {
  if (from) {
    // eslint-disable-next-line lingui/no-unlocalized-strings -- between ids
    const place = from.split('>') as unknown as Place;
    const opened = openedAt(categories, place);
    const last = opened.at(-1);
    if (
      opened.length === place.length &&
      (last?.id === id || last?.inside?.some((e) => e.id === id))
    )
      return place;
  }
  const search = (entries: Entry[], above: string[]): string[] | undefined => {
    for (const e of entries) {
      if (e.id === id) return above.length ? above : [e.id];
      const found = e.inside && search(e.inside, [...above, e.id]);
      if (found) return found;
    }
  };
  return (search(categories.list, []) ?? [categories.list[0].id]) as Place;
}

/** Shows and films with a sport's word in their name. */
const NOT_SPORT = /^24[/-]7|LIGHT FIGHT|CHRISTMAS|\bXMAS\b/;

/** A sport's or a language's channels among those its terms found, without the ones in its own groups. */
export function themeChannels(
  id: string,
  found: BaseItemDto[],
  pins: string[],
  now: number
): BaseItemDto[] {
  const { rank } = ranking(pins);
  const theme = themeOf(id);
  const order = { live: 0, on: 0, over: 1, empty: 2 };
  return [...new Map(found.map((c) => [c.Id, c])).values()]
    .flatMap((channel) => {
      const group = read(channel.Genres?.[0] ?? '');
      const name = plain(channel.Name ?? '');
      if (isSport(id)) {
        if (sportOf(group) === id || NOT_SPORT.test(name)) return [];
        if (sportOf({ text: name, code: group.code }) !== id) return [];
      } else if (languagesOf(group).includes(id) || !theme?.like.test(name))
        return [];
      const last = isEvents(group)
        ? order[standing(channel.Name ?? '', now)]
        : 0;
      return last === order.empty
        ? []
        : [{ channel, last, country: rank(group.code) }];
    })
    .sort((a, b) => a.last - b.last || a.country - b.country)
    .map(({ channel }) => channel);
}
