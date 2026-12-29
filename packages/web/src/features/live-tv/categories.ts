import { i18n } from '@lingui/core';
import { t } from '@lingui/core/macro';
import React from 'react';
import { settings, useSetting } from '@/lib/settings';
import {
  ALL,
  FAVOURITES,
  RECENT,
  eventGroup,
  type ChannelGroup,
} from './live-tv';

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
}

const ALL_GROUPS = 'groups';

/** Fewer groups than this need no categories. */
const SORTED_FROM = 30;

/** Providers' codes, which are often not the standard ones, to the region's own. */
const REGIONS: Record<string, string> = Object.fromEntries(
  (
    'US CA UK:GB GB IE AU NZ FR BE NL DE AT CH LU IT ES PT PL CZ SK HU RO BG GR CY TR ' +
    'SE NO DK FI IS EE LV LT RU UA AL MK SI HR SR:RS RS BH:BA BA CG:ME ME MA:MT MT ' +
    'IL IR AM GE AZ KZ UZ AG:AF AF IN PK JP KR HK TN:TW TW TH VI:VN VN PH ID MY ' +
    'BR MX VE BO CL CO PE SU:SR'
  )
    .split(' ')
    .map((pair) => {
      const [code, region = code] = pair.split(':');
      return [code, region];
    })
);

/** And codes for more than one country, or for a language. */
function areaName(code: string): string | undefined {
  switch (code) {
    case 'AR':
      return t`Arabic`;
    case 'ASIA':
      return t`Asia`;
    case 'AFR':
      return t`Africa`;
    case 'LA':
    case 'LATAM':
      return t`Latin America`;
    case 'CR':
      return t`Caribbean`;
    case 'EXYU':
      return t`Ex-Yugoslavia`;
    case 'KU':
      return t`Kurdish`;
  }
}

let regionNames: { locale: string; names: Intl.DisplayNames } | undefined;

function countryName(code: string): string | undefined {
  const area = areaName(code);
  if (area) return area;
  const region = REGIONS[code];
  if (!region) return undefined;
  try {
    if (regionNames?.locale !== i18n.locale)
      regionNames = {
        locale: i18n.locale,
        names: new Intl.DisplayNames([i18n.locale], {
          type: 'region',
          style: 'short',
        }),
      };
    return regionNames.names.of(region) ?? code;
  } catch {
    return code;
  }
}

/** Plain capitals: providers write qualities in small raised letters, and accents either way. */
const plain = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();

const CODE = /^([A-Z0-9]{2,5}) ?\| ?/;

interface Sport {
  id: string;
  name(): string;
  like: RegExp;
}

const SPORTS: Sport[] = [
  {
    id: 'soccer',
    name: () => t`Soccer`,
    like: /SOCCER|FUTBOL|\bFIFA|\bUEFA|\bMLS\b|\bLIGUE ?1|\bLA ?LIGA|\bLIGA\b|\bSERIE ?A\b|BUNDESLIGA|PREMIER LEAGUE|\bE[PF]L\b|EREDIVISIE|CHAMPIONS LEAGUE|CHAMPIONSHIP PPV|\bCOPA\b|\bRFEF\b|\bFFF\b/,
  },
  {
    id: 'basketball',
    name: () => t`Basketball`,
    like: /\bW?NBA\b|\bNCAAB\b|MARCH MADNESS|BASKET|BALONCESTO|EUROLEAGUE/,
  },
  {
    id: 'football',
    name: () => t`American football`,
    like: /\bNFL\b|\bNCAAF\b|\bCFL\b|COLLEGE FOOTBALL|FLOFOOTBALL/,
  },
  {
    id: 'hockey',
    name: () => t`Hockey`,
    like: /\b(?:NHL|WHL|OHL|QMJHL|AHL|SHL|KHL)\b|HOCKEY|ISHOCKEY/,
  },
  {
    id: 'baseball',
    name: () => t`Baseball`,
    like: /\bMLB\b|\bMILB\b|BASEBALL/,
  },
  {
    id: 'fighting',
    name: () => t`UFC and boxing`,
    like: /\bUFC\b|\bWWE\b|\bAEW\b|\bMMA\b|BOXING|\bBOXEO\b|WRESTL|GRAPPLING|FIGHT/,
  },
  {
    id: 'motorsport',
    name: () => t`Motorsport`,
    like: /\bF1\b|FORMULA ?[1E]\b|MOTO ?GP|NASCAR|INDYCAR|SUPERCROSS|DIRTVISION|FLO ?RACING|MOTORSPORT/,
  },
  {
    id: 'tennis',
    name: () => t`Tennis`,
    like: /TENNIS|\bATP\b|\bWTA\b/,
  },
  {
    id: 'golf',
    name: () => t`Golf`,
    like: /\bGOLF\b|\bPGA\b|THE MASTERS/,
  },
  {
    id: 'cricket',
    name: () => t`Cricket`,
    like: /CRICKET|\bIPL\b|\bWILLOW\b/,
  },
  {
    id: 'rugby',
    name: () => t`Rugby`,
    like: /RUGBY|\bNRL\b|\bAFL\b/,
  },
];

const FILMS = /MOVIE|\bCINEMA|\bCINE\b|\bFILM|\bKINO\b|BOX OFFICE/;
const ALWAYS_ON = /24[/-]7/;
/** Groups of numbered channels, each for one match or show. */
const EVENTS = /\bPPV\b|\bEVENTS?\b|\bREPLAY\b/;
const SPORTY =
  /SPORT|\bSPOR\b|DESPORTO|\bESPN|\bTSN\b|\bBEIN\b|\bDAZN\b|\bEUROSPORT|\bARENA\b|HORSE RACING/;

interface Topic {
  id: string;
  name(): string;
  like: RegExp;
}

const TOPICS: Topic[] = [
  { id: 'movies', name: () => t`Movies`, like: FILMS },
  {
    id: 'kids',
    name: () => t`Kids`,
    like: /\bKIDS?\b|ENFANTS|CARTOON|CHILDREN|KINDER|BAMBINI|INFANTIL|JUNIOR|\bCOCUK\b/,
  },
  {
    id: 'news',
    name: () => t`News`,
    like: /\bNEWS\b|\bINFO\b|NACHRICHTEN|NOTICIAS|\bHABER\b/,
  },
  { id: 'music', name: () => t`Music`, like: /MUSI[CKQ]|MUZIK|\bRADIO\b/ },
  {
    id: 'documentaries',
    name: () => t`Documentaries`,
    like: /DOCU|\bDOCS\b|DOKU|DISCOVERY|BELGESEL/,
  },
];

const COUNTRY = 'country:';

interface Sorted extends ChannelGroup {
  text: string;
  code?: string;
  /** Without its country. */
  short: string;
}

function sort(groups: ChannelGroup[], pins: string[]): Categories {
  const pinned = pins
    .filter((id) => id.startsWith(COUNTRY))
    .map((id) => id.slice(COUNTRY.length));
  const rank = (code?: string) => {
    const at = code ? pinned.indexOf(code) : -1;
    return at < 0 ? pinned.length : at;
  };
  const own = groups.filter((g) => [FAVOURITES, RECENT, ALL].includes(g.id));
  const known = groups
    .filter((g) => !own.includes(g))
    .map((g): Sorted => {
      const text = plain(g.name);
      const code = CODE.exec(text)?.[1];
      const known = code && countryName(code) ? code : undefined;
      return {
        ...g,
        text: text.replace(CODE, ''),
        code: known,
        short: known ? g.name.slice(g.name.indexOf('|') + 1).trim() : g.name,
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
    EVENTS.test(g.text)
      ? entry({ id: eventGroup(g.id), name: g.name, title: g.name })
      : whole(g);
  const folder = (id: string, name: string, inside: Entry[]): Entry[] =>
    inside.length ? [entry({ id, name, title: name, inside })] : [];

  const sportOf = (g: Sorted) =>
    SPORTS.find((s) => s.like.test(g.text))?.id ??
    // Football is the American kind only over there.
    (/\bFOOTBALL\b/.test(g.text)
      ? g.code === 'US' || g.code === 'CA'
        ? 'football'
        : 'soccer'
      : undefined);
  const mixed = ranked.filter((g) => !sportOf(g) && !FILMS.test(g.text));
  const country = (code: string) =>
    folder(
      COUNTRY + code,
      countryName(code)!,
      known
        .filter((g) => g.code === code)
        .map((g) => ({ ...group(g), name: g.short }))
    );
  const codes = [...new Set(known.flatMap((g) => g.code ?? []))];

  const sorted = [
    ...folder('sports', t`Sports`, [
      ...SPORTS.flatMap((sport) =>
        folder(
          `sport:${sport.id}`,
          sport.name(),
          ranked.filter((g) => sportOf(g) === sport.id).map(group)
        )
      ),
      ...folder(
        'sport:channels',
        t`Sports channels`,
        mixed
          .filter((g) => !EVENTS.test(g.text) && SPORTY.test(g.text))
          .map(group)
      ),
      ...folder(
        'sport:events',
        t`Other events`,
        mixed.filter((g) => EVENTS.test(g.text)).map(group)
      ),
    ]),
    ...TOPICS.flatMap((topic) =>
      folder(
        topic.id,
        topic.name(),
        ranked.filter((g) => topic.like.test(g.text)).map(group)
      )
    ),
    ...folder(
      'always',
      t`24/7`,
      ranked.filter((g) => ALWAYS_ON.test(g.text)).map(group)
    ),
    ...pinned.filter((code) => codes.includes(code)).flatMap(country),
    ...folder(
      'countries',
      t`Other countries`,
      codes
        .filter((code) => !pinned.includes(code))
        .flatMap(country)
        .sort((a, b) => a.name.localeCompare(b.name, i18n.locale))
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

/** What is open in the columns: a category, and one inside it where that is. */
export type Place = [category: string, inside?: string];

export const placeText = (place: Place) => place.join('>');

/** The place's own entries; nothing for a group or a place that is gone. */
export function openedAt({ list }: Categories, [category, inside]: Place) {
  const outer = list.find((c) => c.id === category);
  const inner = inside
    ? outer?.inside?.find((e) => e.id === inside && e.inside)
    : undefined;
  return { outer, inner };
}

/** Where to show a group: the place it was opened from, if it is still there, else the first with it. */
export function placeOf(
  categories: Categories,
  id: string,
  from: string | null
): Place {
  const places = categories.list.flatMap((c): Place[] => [
    ...(c.id === id || c.inside?.some((e) => e.id === id)
      ? [[c.id] as Place]
      : []),
    ...(c.inside ?? [])
      .filter((e) => e.inside?.some((g) => g.id === id))
      .map((e): Place => [c.id, e.id]),
  ]);
  return (
    places.find((place) => placeText(place) === from) ??
    places[0] ?? [categories.list[0].id]
  );
}

/** An event channel with nothing on it. */
const EMPTY =
  /\bno (?:scheduled )?(?:events?|games?|match(?:es)?|fights?|races?|streams?)\b|\bname: *$/i;
const QUALITY = /\b(?:SD|HD|FHD|UHD|HEVC|RAW|VIP|4K|8K|BK|\d+FPS)\b|\([A-Z]\)/g;
/** Or only its number, as `NHL | 07 HD -`. */
const unnamed = (name: string) => {
  const text = plain(name);
  return (
    /[:|-]$/.test(text) ||
    /^\D*\d+X?$/.test(text.replace(QUALITY, ' ').replace(/[ :|()-]+$/, ''))
  );
};
/** How some providers start a match's name. */
const LIVE = /^\W*live *\|/i;
const ENDED = /^\W*(?:end|ended|finished|ft) *\|/i;

const DAY_MS = 86_400_000;
/** From its day's start, long enough for a late match elsewhere. */
const OVER_AFTER_MS = 1.5 * DAY_MS;
/** Matches are listed no further ahead than this; providers date empty channels far off. */
const AHEAD_DAYS = 45;

const MONTHS =
  /\b(?:(\d{1,2})(?:st|nd|rd|th)? )?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?: (\d{1,2})(?:st|nd|rd|th)?(?![:\d]))?/i;
const MONTH_STARTS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(
  ' '
);

/** When the match a channel is named after is, to the day. */
function eventDay(name: string, now: number): number | undefined {
  const full = /\b(20\d\d)-(\d\d)-(\d\d)\b/.exec(name);
  if (full) return new Date(+full[1], +full[2] - 1, +full[3]).getTime();
  const turned = /\b(\d\d)[-/.](\d\d)[-/.](20\d\d)\b/.exec(name);
  if (turned) return new Date(+turned[3], +turned[2] - 1, +turned[1]).getTime();
  const spoken = MONTHS.exec(name);
  const date = spoken?.[1] ?? spoken?.[3];
  if (!spoken || !date) return undefined;
  const month = MONTH_STARTS.indexOf(spoken[2].slice(0, 3).toLowerCase());
  const year = new Date(now).getFullYear();
  // Without a year, the last such day that isn't too far ahead.
  return [year + 1, year, year - 1]
    .map((y) => new Date(y, month, +date).getTime())
    .find((day) => day < now + AHEAD_DAYS * DAY_MS);
}

/** Whether an event group's channel is worth showing, and where: `live` first, `over` last. */
export function standing(
  name: string,
  now: number
): 'live' | 'on' | 'over' | 'empty' {
  if (EMPTY.test(name)) return 'empty';
  const day = eventDay(name, now);
  if (day !== undefined && day > now + AHEAD_DAYS * DAY_MS) return 'empty';
  if (
    ENDED.test(name) ||
    (day !== undefined && day + OVER_AFTER_MS < now) ||
    unnamed(name)
  )
    return 'over';
  return LIVE.test(name) ? 'live' : 'on';
}
