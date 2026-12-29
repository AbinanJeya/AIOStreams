import { i18n } from '@lingui/core';
import { t } from '@lingui/core/macro';
import React from 'react';
import { settings, useSetting } from '@/lib/settings';
import { ALL, FAVOURITES, RECENT, type ChannelGroup } from './live-tv';

/**
 * Fork only. The server's groups sorted into categories by what their names
 * say, as an IPTV provider writes them: a country's code, a bar and a name. A
 * group is in every category that suits it, and all of them stay as they were.
 */

/** Where an entry's channels come from: a group, `events` where each is named after its match, or the channels a search finds whose names `like` suits. */
export type Source =
  { group: string; events?: boolean } | { find: string; like: RegExp };

export interface Entry {
  id: string;
  /** Within its category. */
  name: string;
  /** On its own. */
  title: string;
  /** Missing for one of the page's own groups or the server's. */
  sources?: Source[];
}

export interface Category {
  id: string;
  name: string;
  sections: { title?: string; entries: Entry[] }[];
  /** Opens this at once, having nothing to choose from. */
  entry?: Entry;
}

export interface Categories {
  list: Category[];
  find(id: string): Entry | undefined;
}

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
  /** Searched for in every group, as many hold more than one sport. */
  find: string[];
}

const SPORTS: Sport[] = [
  {
    id: 'soccer',
    name: () => t`Soccer`,
    like: /SOCCER|FUTBOL|\bFIFA|\bUEFA|\bMLS\b|\bLIGUE ?1|\bLA ?LIGA|\bLIGA\b|\bSERIE ?A\b|BUNDESLIGA|PREMIER LEAGUE|\bE[PF]L\b|EREDIVISIE|CHAMPIONS LEAGUE|CHAMPIONSHIP PPV|\bCOPA\b|\bRFEF\b|\bFFF\b/,
    // eslint-disable-next-line lingui/no-unlocalized-strings -- what names say
    find: ['soccer', 'premier league', 'MLS'],
  },
  {
    id: 'basketball',
    name: () => t`Basketball`,
    like: /\bW?NBA\b|\bNCAAB\b|MARCH MADNESS|BASKET|BALONCESTO|EUROLEAGUE/,
    find: ['NBA', 'basketball'],
  },
  {
    id: 'football',
    name: () => t`American football`,
    like: /\bNFL\b|\bNCAAF\b|\bCFL\b|COLLEGE FOOTBALL|FLOFOOTBALL/,
    // eslint-disable-next-line lingui/no-unlocalized-strings -- what names say
    find: ['NFL', 'college football'],
  },
  {
    id: 'hockey',
    name: () => t`Hockey`,
    like: /\b(?:NHL|WHL|OHL|QMJHL|AHL|SHL|KHL)\b|HOCKEY|ISHOCKEY/,
    find: ['NHL', 'hockey'],
  },
  {
    id: 'baseball',
    name: () => t`Baseball`,
    like: /\bMLB\b|\bMILB\b|BASEBALL/,
    find: ['MLB', 'baseball'],
  },
  {
    id: 'fighting',
    name: () => t`UFC and boxing`,
    like: /\bUFC\b|\bWWE\b|\bAEW\b|\bMMA\b|BOXING|\bBOXEO\b|WRESTL|GRAPPLING|FIGHT/,
    find: ['UFC', 'WWE', 'boxing'],
  },
  {
    id: 'motorsport',
    name: () => t`Motorsport`,
    like: /\bF1\b|FORMULA ?[1E]\b|MOTO ?GP|NASCAR|INDYCAR|SUPERCROSS|DIRTVISION|FLO ?RACING|MOTORSPORT/,
    find: ['F1', 'NASCAR', 'MotoGP'],
  },
  {
    id: 'tennis',
    name: () => t`Tennis`,
    like: /TENNIS|\bATP\b|\bWTA\b/,
    find: ['tennis'],
  },
  {
    id: 'golf',
    name: () => t`Golf`,
    like: /\bGOLF\b|\bPGA\b|THE MASTERS/,
    find: ['golf', 'PGA'],
  },
  {
    id: 'cricket',
    name: () => t`Cricket`,
    like: /CRICKET|\bIPL\b|\bWILLOW\b/,
    find: ['cricket', 'willow'],
  },
  {
    id: 'rugby',
    name: () => t`Rugby`,
    like: /RUGBY|\bNRL\b|\bAFL\b/,
    find: ['rugby', 'NRL'],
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

const from = (g: { id: string; text: string }): Source => ({
  group: g.id,
  events: EVENTS.test(g.text),
});

const COUNTRY = 'country:';
const EVENT = 'event:';
const ALWAYS = 'always:';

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
  const own = new Map(groups.map((g) => [g.id, g]));
  const known = groups
    .filter((g) => g.id !== FAVOURITES && g.id !== RECENT && g.id !== ALL)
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
  const found = new Map<string, Entry>();
  const entry = (made: Entry) => {
    if (!found.has(made.id)) found.set(made.id, made);
    return found.get(made.id)!;
  };
  const whole = (g: ChannelGroup, name = g.name) =>
    entry({ id: g.id, name, title: g.name });
  const tidied = (prefix: string, g: Sorted) =>
    entry({
      id: prefix + g.id,
      name: g.name,
      title: g.name,
      sources: [from(g)],
    });
  const byCountry = (id: string, name: string, list: Sorted[]) => {
    const codes = [...new Set(list.map((g) => g.code))];
    return codes.map((code) => {
      const country = code ? countryName(code)! : t`Other`;
      return entry({
        id: `${id}:${code ?? ''}`,
        name: country,
        title: `${name} · ${country}`,
        sources: list.filter((g) => g.code === code).map(from),
      });
    });
  };

  const sportOf = (g: Sorted) =>
    SPORTS.find((s) => s.like.test(g.text))?.id ??
    // Football is the American kind only over there.
    (/\bFOOTBALL\b/.test(g.text)
      ? g.code === 'US' || g.code === 'CA'
        ? 'football'
        : 'soccer'
      : undefined);
  const films = (g: Sorted) => FILMS.test(g.text);
  const sports = SPORTS.map((sport) =>
    entry({
      id: `sport:${sport.id}`,
      name: sport.name(),
      title: sport.name(),
      sources: [
        ...ranked.filter((g) => sportOf(g) === sport.id).map(from),
        ...sport.find.map((find) => ({ find, like: sport.like })),
      ],
    })
  );
  const mixed = ranked.filter(
    (g) => !EVENTS.test(g.text) && !films(g) && SPORTY.test(g.text)
  );
  const events = ranked.filter((g) => EVENTS.test(g.text) && !films(g));
  const always = ranked.filter((g) => ALWAYS_ON.test(g.text));

  const countryCategory = (code: string): Category => {
    const name = countryName(code)!;
    const inside = known.filter((g) => g.code === code);
    return {
      id: COUNTRY + code,
      name,
      sections: [
        {
          entries: [
            entry({
              id: COUNTRY + code,
              name: t`All channels`,
              title: name,
              sources: inside.map(from),
            }),
            ...inside.map((g) => ({ ...whole(g), name: g.short })),
          ],
        },
      ],
    };
  };
  const codes = [...new Set(known.flatMap((g) => g.code ?? []))];
  const mine = pinned.filter((code) => codes.includes(code));
  const others = codes
    .filter((code) => !pinned.includes(code))
    .map((code) => countryCategory(code).sections[0].entries[0])
    .map((e) => ({ ...e, name: e.title }))
    .sort((a, b) => a.name.localeCompare(b.name, i18n.locale));

  const straight = (e: Entry): Category => ({
    id: `pin:${e.id}`,
    name: e.title,
    sections: [],
    entry: e,
  });
  const category = (
    id: string,
    name: string,
    ...sections: Category['sections']
  ): Category[] => {
    const filled = sections.filter((s) => s.entries.length);
    return filled.length ? [{ id, name, sections: filled }] : [];
  };

  const topics = [
    ...category(
      'sports',
      t`Sports`,
      { title: t`By sport`, entries: sports },
      {
        title: t`Channels by country`,
        entries: byCountry('sports', t`Sports`, mixed),
      }
    ),
    ...category('events', t`Events`, {
      entries: events.map((g) => tidied(EVENT, g)),
    }),
    ...TOPICS.flatMap((topic) =>
      category(topic.id, topic.name(), {
        entries: byCountry(
          topic.id,
          topic.name(),
          ranked.filter((g) => topic.like.test(g.text))
        ),
      })
    ),
    ...category('always', t`24/7`, {
      entries: always.map((g) => tidied(ALWAYS, g)),
    }),
  ];
  const countries = [
    ...mine.map(countryCategory),
    ...category('countries', t`Other countries`, { entries: others }),
  ];
  const everything = category(ALL, t`All groups`, {
    entries: [ALL, ...known.map((g) => g.id)].flatMap((id) => {
      const group = own.get(id);
      return group ? [whole(group)] : [];
    }),
  });
  const first = [FAVOURITES, RECENT].flatMap((id) => {
    const group = own.get(id);
    return group ? [{ ...straight(whole(group)), id }] : [];
  });
  const picked = pins.flatMap((id) => {
    const e = id.startsWith(COUNTRY) ? undefined : found.get(id);
    return e ? [straight(e)] : [];
  });
  return {
    list: [...first, ...picked, ...topics, ...countries, ...everything],
    find: (id) => found.get(id),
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

/** For a menu: what is sorted, without the groups themselves, which it lists below. */
export function sortedSections(
  categories: Categories | undefined,
  pins: string[]
): { title: string; entries: Entry[] }[] {
  if (!categories) return [];
  const { list, find } = categories;
  const seen = new Set<string>();
  const fresh = (entries: Entry[]) =>
    entries.filter((e) => e.sources && !seen.has(e.id) && seen.add(e.id));
  return [
    { title: t`Pinned`, entries: fresh(pins.flatMap((id) => find(id) ?? [])) },
    ...list
      .filter((c) => c.id !== 'events' && c.id !== 'always')
      .filter((c) => !c.id.startsWith(COUNTRY))
      .map((c) => ({
        title: c.name,
        entries: fresh(c.sections.flatMap((s) => s.entries)),
      })),
  ].filter((s) => s.entries.length);
}

const isIn = (category: Category, id: string) =>
  category.entry
    ? category.entry.id === id
    : category.sections.some((s) => s.entries.some((e) => e.id === id));

/** The category to show an entry in: the one it was opened from, if it is there, else the first with it. */
export const categoryOf = (
  { list }: Categories,
  id: string,
  from: string | null
): Category =>
  list.find((c) => c.id === from && isIn(c, id)) ??
  list.find((c) => isIn(c, id)) ??
  list[0];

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

/** Whether a channel in a category is worth showing, and where: `live` first, `over` last. */
export function standing(
  name: string,
  now: number,
  events = false
): 'live' | 'on' | 'over' | 'empty' {
  if (EMPTY.test(name)) return 'empty';
  const day = eventDay(name, now);
  if (day !== undefined && day > now + AHEAD_DAYS * DAY_MS) return 'empty';
  if (
    ENDED.test(name) ||
    (day !== undefined && day + OVER_AFTER_MS < now) ||
    (events && unnamed(name))
  )
    return 'over';
  return LIVE.test(name) ? 'live' : 'on';
}

export const suits = (name: string, like: RegExp) => like.test(plain(name));
