import { t } from '@lingui/core/macro';
import type { BaseItemDto, BaseItemDtoQueryResult } from '@/lib/jellyfin/types';
import { airTime, dayLabel } from '@/lib/format';
import { isAlwaysOn, isSport, plain, sportOf, type Read } from './words';

/**
 * Fork only. Event channels are named after the match on them, with its time in
 * one of a dozen ways, and most have nothing on. Read together, they make lists
 * of what is on now, later and of each sport.
 */

const GROUP = 'events:';
/** Stands in for a group, holding the events of a day or a sport. */
export const eventsGroup = (id: string) => GROUP + id;
export const eventsOf = (group: string) =>
  group.startsWith(GROUP) ? group.slice(GROUP.length) : undefined;

/** A group of event channels to read. */
export interface EventSource extends Read {
  id: string;
}

export interface EventInfo {
  /** Missing where the name gives no day. */
  start?: number;
  end?: number;
  /** The server's list had it as on, or as over. */
  said?: 'live' | 'over';
  /** The league, or what else the name says. */
  detail?: string;
  sport?: string;
  code?: string;
  group: string;
}

/** An event's channel, named after the event alone. */
export type EventChannel = BaseItemDto & { event?: EventInfo };

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** An event channel with nothing on it. */
const EMPTY =
  /\bno (?:scheduled )?(?:events?|games?|match(?:es)?|fights?|races?|streams?)\b|\bname: *$|^\W*:|\b209\d-/i;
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
const STATUS = /^\W*(?:live|next|upcoming|end|ended|finished|ft) *\|\s*/i;

/** Matches are listed no further ahead than this; providers date empty channels far off. */
const AHEAD_DAYS = 45;
/** How long one is taken to last, where its name gives no end. */
const LASTS: Record<string, number> = {
  cricket: 8 * HOUR,
  golf: 6 * HOUR,
  tennis: 5 * HOUR,
  football: 4 * HOUR,
  darts: 5 * HOUR,
};
const LAST = 3 * HOUR;

/** The hours providers name, from UTC. */
const OFFSETS: Record<string, number> = {
  GMT: 0,
  UTC: 0,
  WET: 0,
  WEST: 1,
  BST: 1,
  CET: 1,
  CEST: 2,
  EET: 2,
  EEST: 3,
  MSK: 3,
  EST: -5,
  EDT: -4,
  CST: -6,
  CDT: -5,
  MST: -7,
  MDT: -6,
  PST: -8,
  PDT: -7,
  AEST: 10,
  AEDT: 11,
};

/* eslint-disable lingui/no-unlocalized-strings -- time zones */
const EASTERN = 'America/New_York';
/** Where a name gives no zone, its country's; all of the Americas' lists keep Eastern time. */
const ZONES: Record<string, string> = Object.fromEntries(
  (
    'UK:Europe/London GB:Europe/London IE:Europe/Dublin FI:Europe/Helsinki ' +
    'IS:Atlantic/Reykjavik PT:Europe/Lisbon AU:Australia/Sydney NZ:Pacific/Auckland ' +
    'AR:Asia/Riyadh ' +
    'FR ES DE AT CH NL BE IT PL SE DK NO HU CZ'
      .split(' ')
      .map((code) => `${code}:Europe/Paris`)
      .join(' ')
  )
    .split(' ')
    .map((pair) => pair.split(':'))
);

const formats = new Map<string, Intl.DateTimeFormat>();

/** The moment a clock in a zone, or so many hours from UTC, shows a time. */
function moment(
  [year, month, date]: number[],
  [hour, minute]: number[],
  zone: string | number
): number {
  const asUtc = Date.UTC(year, month, date, hour, minute);
  if (typeof zone === 'number') return asUtc - zone * HOUR;
  try {
    let format = formats.get(zone);
    if (!format) {
      format = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
      });
      formats.set(zone, format);
    }
    const shown: Record<string, number> = {};
    for (const { type, value } of format.formatToParts(asUtc))
      shown[type] = Number(value);
    const there = Date.UTC(
      shown.year,
      shown.month - 1,
      shown.day,
      shown.hour,
      shown.minute
    );
    return asUtc - (there - asUtc);
  } catch {
    return new Date(year, month, date, hour, minute).getTime();
  }
}
/* eslint-enable lingui/no-unlocalized-strings */

const MONTH_STARTS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(
  ' '
);
const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';
const WEEKDAY = '(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?';
const TIME = '(\\d{1,2})(?:[:.](\\d{2}))?(?::\\d{2})? ?([ap]m)?';
const ZONE = '(?:\\(?([a-z]{3,4}|[+-]\\d{2})\\)?)?';

/** A name without a year means the nearest such day. */
function nearest(month: number, date: number, now: number): number[] {
  const year = new Date(now).getFullYear();
  const away = (y: number) => Math.abs(Date.UTC(y, month, date) - now);
  const near = [year - 1, year, year + 1].sort((a, b) => away(a) - away(b))[0];
  return [near, month, date];
}

function clock(hour: string, minute = '0', half = ''): number[] {
  const h = Number(hour);
  const pm = half.toLowerCase() === 'pm';
  // Some write 14:30 PM.
  const whole = half && h <= 12 ? (h % 12) + (pm ? 12 : 0) : h;
  return [whole, Number(minute)];
}

type Found = { start: number; end?: number };
type Written = [
  RegExp,
  (m: RegExpExecArray, zone: string | number, now: number) => Found,
];

const monthOf = (name: string) =>
  MONTH_STARTS.indexOf(name.slice(0, 3).toLowerCase());
const zoneOf = (said: string | undefined, or: string | number) => {
  if (!said) return or;
  const hours = /^[+-]\d+$/.test(said)
    ? Number(said)
    : OFFSETS[said.toUpperCase()];
  return hours ?? or;
};
const ymd = (m: RegExpExecArray, at = 1) => [
  +m[at],
  +m[at + 1] - 1,
  +m[at + 2],
];

/** The ways a day and time are written, the surest first. */
const WRITTEN: Written[] = [
  [
    /@? ?(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)[^ ]*Z/i,
    (m) => ({ start: moment(ymd(m), [+m[4], +m[5]], 0) }),
  ],
  [
    /start: ?(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)\S*(?: stop: ?(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)\S*)?/i,
    (m) => ({
      start: moment(ymd(m), [+m[4], +m[5]], 0),
      end: m[6] ? moment(ymd(m, 6), [+m[9], +m[10]], 0) : undefined,
    }),
  ],
  [
    /(\d{4})-(\d\d)-(\d\d) *\| *(\d\d?):(\d\d) *(?:\((?:GMT|UTC)\))?/i,
    (m) => ({ start: moment(ymd(m), [+m[4], +m[5]], 0) }),
  ],
  [
    /(\d\d)-(\d\d)-(\d{4}) *\| *(\d\d?):(\d\d) *(?:\((?:GMT|UTC)\))?/i,
    (m) => ({ start: moment([+m[3], +m[2] - 1, +m[1]], [+m[4], +m[5]], 0) }),
  ],
  [
    new RegExp(
      // eslint-disable-next-line lingui/no-unlocalized-strings -- a pattern
      `// ?UK (?:${WEEKDAY} )?(\\d{1,2}) ${MONTH} ${TIME}(?: ?//.*)?$`,
      'i'
    ),
    (m, _, now) => ({
      start: moment(
        nearest(monthOf(m[2]), +m[1], now),
        clock(m[3], m[4], m[5]),
        // eslint-disable-next-line lingui/no-unlocalized-strings -- a time zone
        'Europe/London'
      ),
    }),
  ],
  [
    new RegExp(
      `(?:${WEEKDAY} )(\\d{1,2})(?:st|nd|rd|th)? ${MONTH},? ${TIME} ?${ZONE}(?: \\([a-z]{2,4}\\))?`,
      'i'
    ),
    (m, zone, now) => ({
      start: moment(
        nearest(monthOf(m[2]), +m[1], now),
        clock(m[3], m[4], m[5]),
        zoneOf(m[6], zone)
      ),
    }),
  ],
  [
    new RegExp(
      `${WEEKDAY} ${MONTH} (\\d{1,2})(?:st|nd|rd|th)?,? ${TIME} ?${ZONE}`,
      'i'
    ),
    (m, zone, now) => ({
      start: moment(
        nearest(monthOf(m[1]), +m[2], now),
        clock(m[3], m[4], m[5]),
        zoneOf(m[6], zone)
      ),
    }),
  ],
  [
    /\b(\d\d)-(\d\d)-(20\d\d) (\d\d?):(\d\d) ?([ap]m)/i,
    (m, zone) => ({
      start: moment([+m[3], +m[1] - 1, +m[2]], clock(m[4], m[5], m[6]), zone),
    }),
  ],
  [
    /[@(] ?(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)(?::\d\d)?\)?/,
    (m, zone) => ({ start: moment(ymd(m), [+m[4], +m[5]], zone) }),
  ],
  [
    new RegExp(
      `@ ?(?:${WEEKDAY} )?${MONTH} (\\d{1,2})(?:st|nd|rd|th)?,? ${TIME}`,
      'i'
    ),
    (m, zone, now) => ({
      start: moment(
        nearest(monthOf(m[1]), +m[2], now),
        clock(m[3], m[4], m[5]),
        zone
      ),
    }),
  ],
  [
    /(?:- )?\b(\d\d)\/(\d\d) (\d\d?):(\d\d)$/,
    (m, zone, now) => ({
      start: moment(nearest(+m[2] - 1, +m[1], now), [+m[3], +m[4]], zone),
    }),
  ],
];

/** The provider's own name for the channel, whatever is on it: `US: SOCCER PPV 4`. */
const OWN_NAME = /^\W*[A-Z]{2,5}: .*\d+$/;
/** `(FLSP 214)`, `US (ESPN+ 001)`: which channel it is, not what is on. */
const LABEL =
  /^(?:(?:\([\w+ .]{1,14}\) ?)+\d*|[A-Z]{2,3} \([\w+ .]+\)|[\w+/ ]+ EVENTO? \d+|(?:boxing|NFL|PSF|UEFA|NIFL|[A-Z]{2,3} \| )\W*\d*)$/i;
const LETTERS = /^[A-Z]{2,3}$/;
/** And before a match: `AFL TV 02 | Gws vs Hawthorn`. */
const NUMBERED = /^[\w+/ ]+ \d{1,3}$/;
const NOT_DETAIL =
  /^(?:all|sports|GAME REPLAYS|8K EXCLUSIVE|[48]K|HD|UPCOMING|\W*)$/i;
/** `Matchroom Event 13: `, `EPL 01: `, `Rugby 2 : ` before a name, and ` :NBA 04` after one. */
const BEFORE =
  /^(?:\W*[\w+&() .]{0,24}?\b\d{1,3} ?(?:\([A-Z]\))? ?: ?(?!\d\d)(?:name: ?)?|(?:UEFA - )\d+ |\d\d - |ESPN\+: )/i;
const AFTER = /(?:^| ):(?=\S)[\w+&(). ]{1,24} \d{1,3}$/;
const RAISED =
  /[\u00b2\u00b3\u00b9\u02b0-\u02ff\u1d2c-\u1d7f\u1d9b-\u1dbf\u2070-\u209f]+/g;
/** Said twice, as `ESPN+: Union vs. Miami (Union vs. Miami)`. */
const TWICE = /^(.*?)([^:()]{6,}(?:\([^()]*\))?[^:()]*) \(\2\)$/;

const SHORT =
  /^(?:NEW|LOS|LAS|SAN|DE|DEL|LA|LE|EL|THE|AND|OF|MAN|CUP|ST|DAY|PRO|DER|II?I?)$/;
const LEFT =
  /^(?:II?I?|ESPN|W?NBA|SPFL|IIHF|DAZN|NCAA[A-Z]?|UEFA|FIFA|NASCAR|ELITE16)$/;

/** Names in capitals alone are hard to read; short words are left, as they may be a club's letters. */
function calmed(name: string): string {
  if (/[a-zß-ÿ]/.test(name.replace(/\([^)]*\)/g, ''))) return name;
  return name.replace(/\p{Lu}[\p{Lu}\p{M}'’]+/gu, (word) => {
    if (word === 'VS' || word === 'AT') return word.toLowerCase();
    if (LEFT.test(word) || (word.length < 4 && !SHORT.test(word))) return word;
    return word[0] + word.slice(1).toLocaleLowerCase();
  });
}

/** Clubs, by the league they are only in together. */
const LEAGUES: [sport: string, RegExp][] = [
  [
    'football',
    /49ERS|\b(?:BEARS|BENGALS|BILLS|BRONCOS|BROWNS|BUCCANEERS|CARDINALS|CHARGERS|CHIEFS|COLTS|COMMANDERS|COWBOYS|DOLPHINS|EAGLES|FALCONS|GIANTS|JAGUARS|JETS|LIONS|PACKERS|PANTHERS|PATRIOTS|RAIDERS|RAMS|RAVENS|SAINTS|SEAHAWKS|STEELERS|TEXANS|TITANS|VIKINGS)\b/,
  ],
  [
    'basketball',
    /76ERS|\b(?:HAWKS|CELTICS|NETS|HORNETS|BULLS|CAVALIERS|MAVERICKS|NUGGETS|PISTONS|WARRIORS|ROCKETS|PACERS|CLIPPERS|LAKERS|GRIZZLIES|HEAT|BUCKS|TIMBERWOLVES|PELICANS|KNICKS|THUNDER|MAGIC|SUNS|TRAIL ?BLAZERS|KINGS|SPURS|RAPTORS(?: 905)?|JAZZ|WIZARDS)\b/,
  ],
  [
    'hockey',
    /\b(?:DUCKS|BRUINS|SABRES|FLAMES|HURRICANES|BLACKHAWKS|AVALANCHE|BLUE JACKETS|STARS|RED WINGS|OILERS|PANTHERS|KINGS|WILD|CANADIENS|PREDATORS|DEVILS|ISLANDERS|RANGERS|SENATORS|FLYERS|PENGUINS|SHARKS|KRAKEN|BLUES|LIGHTNING|MAPLE LEAFS|MAMMOTH|CANUCKS|GOLDEN KNIGHTS|CAPITALS|JETS)\b/,
  ],
  [
    'baseball',
    /\b(?:DIAMONDBACKS|BRAVES|ORIOLES|RED SOX|CUBS|WHITE SOX|REDS|GUARDIANS|ROCKIES|TIGERS|ASTROS|ROYALS|ANGELS|DODGERS|MARLINS|BREWERS|TWINS|METS|YANKEES|ATHLETICS|PHILLIES|PIRATES|PADRES|MARINERS|CARDINALS|RAYS|BLUE JAYS|NATIONALS|GIANTS)\b/,
  ],
];
const CLUBS =
  /\b(?:ARSENAL|CHELSEA|LIVERPOOL|MANCHESTER|MAN (?:UTD|CITY|UNITED)|TOTTENHAM|NEWCASTLE|EVERTON|VILLA|WEST HAM|BRIGHTON|BRENTFORD|FULHAM|PALACE|WOLVES|BOURNEMOUTH|NOTTINGHAM|COVENTRY|LEEDS|BURNLEY|SUNDERLAND|REAL MADRID|BARCELONA|ATLETICO|SEVILLA|BETIS|VALENCIA|VILLARREAL|GETAFE|JUVENTUS|INTER|MILAN|NAPOLI|ROMA|LAZIO|ATALANTA|FIORENTINA|SAMPDORIA|BAYERN|DORTMUND|LEVERKUSEN|LEIPZIG|PSG|PARIS SAINT|MARSEILLE|LYON|MONACO|AJAX|FEYENOORD|PSV|CELTIC|HIBERNIAN|BENFICA|FC PORTO|FC|CF|AFC|SV|HOTSPUR|WANDERERS|ANDERLECHT)\b/;
const VERSUS = / (?:VS?\.?|@|AT|X|-) /;

function sportOfEvent(title: string, whole: string, group: Read) {
  const own = sportOf(group);
  // Only these are filled with other sports as well.
  if (own && own !== 'soccer' && own !== 'boxing') return own;
  const name = plain(title);
  const said =
    sportOf({ text: name, code: group.code }) ??
    sportOf({ text: plain(whole), code: group.code });
  if (said) return said;
  const sides = name.split(VERSUS);
  if (sides.length === 2) {
    const league = LEAGUES.find(([, like]) => sides.every((s) => like.test(s)));
    if (league) return league[0];
    if (sides.some((s) => CLUBS.test(s))) return 'soccer';
  }
  return own;
}

/** What an event channel's name says; nothing where nothing is on it. */
export function readEvent(
  name: string,
  group: Read,
  now: number
): { title: string; info: Omit<EventInfo, 'group'> } | undefined {
  if (EMPTY.test(name) || unnamed(name)) return undefined;
  const said = LIVE.test(name) ? 'live' : ENDED.test(name) ? 'over' : undefined;
  let text = name
    .replace(RAISED, '')
    .replace(/[\u24d0-\u24e9]/g, '')
    .replace(/[–—]/g, '-')
    .replace(STATUS, '')
    .trim();
  // Lists shared between countries start with the one whose time they keep: `AU (STAN 01)`.
  const code = /^\(?([A-Z]{2})\)? \(/.exec(text)?.[1] ?? group.code;
  const zone = (code && ZONES[code]) ?? EASTERN;
  let when: Found | undefined;
  for (const [like, at] of WRITTEN) {
    const found = like.exec(text);
    if (!found) continue;
    when = at(found, zone, now);
    text = text.replace(found[0], ' ');
    break;
  }
  if (when && !(when.start < now + AHEAD_DAYS * DAY)) return undefined;
  const raw = text
    .split(/ *\|+ */)
    .map((part) => part.trim())
    .filter((part) => !OWN_NAME.test(part));
  const parts = raw
    .map((part) =>
      part.replace(AFTER, '').replace(BEFORE, '').replace(TWICE, '$1$2')
    )
    .map((part) =>
      part.replace(/ _ /g, ', ').replace(/_/g, '-').replace(/\s+/g, ' ').trim()
    )
    .map((part) => part.replace(/^[-•:/ ]+|[-•:/@ ]+$/g, ''))
    .filter(
      (part) =>
        part &&
        !NOT_DETAIL.test(part) &&
        !LABEL.test(part) &&
        !LETTERS.test(part)
    );
  if (!parts.length) return undefined;
  // `National League 11 | Scunthorpe vs Altrincham`: the match itself first.
  const match = parts.findIndex((part) => VERSUS.test(plain(part)));
  if (match > 0)
    parts.unshift(
      ...parts.splice(match, 1),
      ...parts.splice(0, match).filter((part) => !NUMBERED.test(part))
    );
  const title = calmed(parts[0]);
  const detail = parts.slice(1).map(calmed).join(' · ') || undefined;
  const sport = sportOfEvent(parts[0], raw.join(' '), group);
  return {
    title,
    info: {
      ...(when && {
        start: when.start,
        end: when.end ?? when.start + ((sport && LASTS[sport]) || LAST),
      }),
      said,
      detail,
      sport,
      code,
    },
  };
}

/** Whether an event group's channel is worth showing, and where: `live` first, `over` last. */
export function standing(
  name: string,
  now: number,
  group: Read = { text: '' }
): 'live' | 'on' | 'over' | 'empty' {
  if (EMPTY.test(name)) return 'empty';
  const read = readEvent(name, group, now);
  // Named after the channel, not a match: kept, but after the others.
  if (!read) return /\b209\d\b/.test(name) ? 'empty' : 'over';
  const { start, end, said } = read.info;
  if (start !== undefined)
    return end! < now ? 'over' : start <= now ? 'live' : 'on';
  return said ?? 'on';
}

/** The ones with a match, whatever the group: kept repeats and a team's own channel have none. */
const SCHEDULED = (source: EventSource) =>
  !/\bREPLAY\b|\bTEAM PPV\b/.test(source.text) && !isAlwaysOn(source);

const FIRST_PAGE = 40;
const NEXT_PAGES = 100;
const MOST = 1000;
const AT_ONCE = 6;
/** A week ahead is as far as the lists go. */
const AHEAD = 7 * DAY;

export interface EventIndex {
  events: EventChannel[];
  /** The latest the server's own list can be from, by the matches it has as on or over. */
  takenAt?: number;
}

type Page = (
  group: string,
  start: number,
  limit: number
) => Promise<BaseItemDtoQueryResult>;

/** Every event in the groups, read a few groups at a time. */
export async function readEvents(
  sources: EventSource[],
  page: Page
): Promise<EventIndex> {
  const now = Date.now();
  const found = new Map<string, EventChannel>();
  let takenAt: number | undefined;
  const waiting = sources.filter(SCHEDULED);
  let failed = 0;
  const readGroup = async (source: EventSource) => {
    for (let start = 0; start < MOST;) {
      const limit = start ? NEXT_PAGES : FIRST_PAGE;
      const items = (await page(source.id, start, limit)).Items ?? [];
      let named = 0;
      for (const channel of items) {
        const event = readEvent(channel.Name ?? '', source, now);
        if (!event) continue;
        named++;
        const { info } = event;
        if (info.said && info.start && info.start <= now)
          takenAt = Math.max(takenAt ?? 0, info.start);
        if (
          info.start === undefined
            ? info.said === 'over'
            : info.end! < now || info.start > now + AHEAD
        )
          continue;
        found.set(channel.Id!, {
          ...channel,
          Name: event.title,
          event: { ...info, group: channel.Genres?.[0] ?? '' },
        });
      }
      // The ones in use come first.
      if (items.length < limit || named < items.length / 5) return;
      start += limit;
    }
  };
  const work = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift())
      await readGroup(next).catch(() => failed++);
  };
  const all = waiting.length;
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  // eslint-disable-next-line lingui/no-unlocalized-strings -- not shown
  if (all && failed === all) throw new Error('No event group could be read');
  return { events: [...found.values()], takenAt };
}

const SOON = 10 * 60_000;
/** A match with no time that was on when the list was made is taken to still be, this long. */
const STILL_ON = 3 * HOUR;

/** The events of a day (`now`, `today`, `tomorrow`, `later`), a sport, or neither (`other`). */
export function eventsFor(
  id: string,
  { events, takenAt }: EventIndex,
  rank: (code?: string) => number,
  now: number
): EventChannel[] {
  const day = (offset: number) => {
    const at = new Date(now);
    return new Date(
      at.getFullYear(),
      at.getMonth(),
      at.getDate() + offset
    ).getTime();
  };
  const fits = (name: string, info: EventInfo): boolean => {
    const { start, end, said, sport } = info;
    if (start !== undefined && end! < now) return false;
    // One without a time may be a channel's own name instead.
    const match = VERSUS.test(plain(name));
    const between = (from: number, to: number) =>
      start !== undefined && start >= from && start < to;
    switch (id) {
      case 'now':
        return start === undefined
          ? said === 'live' && !!takenAt && now - takenAt < STILL_ON
          : start <= now + SOON;
      case 'today':
        return between(-Infinity, day(1));
      case 'tomorrow':
        return between(day(1), day(2));
      case 'later':
        return between(day(2), Infinity);
      case 'other':
        return !sport && start !== undefined;
      default:
        return isSport(id) && sport === id && (start !== undefined || match);
    }
  };
  const at = (e: EventChannel) => e.event!.start ?? Infinity;
  return events
    .filter((e) => fits(e.Name ?? '', e.event!))
    .sort(
      (a, b) =>
        (at(a) === at(b) ? 0 : at(a) - at(b)) ||
        rank(a.event!.code) - rank(b.event!.code) ||
        (a.Name ?? '').localeCompare(b.Name ?? '')
    );
}

/** When it is on: `On now, since 7:00 PM`, a time today, or a day and a time. */
export function eventTime(
  { start, end }: EventInfo,
  now: number,
  /** Without since when. */
  brief = false
) {
  if (start === undefined) return undefined;
  const iso = new Date(start).toISOString();
  const time = airTime(iso) ?? '';
  if (start <= now && now < end!)
    return brief ? t`On now` : t`On now, since ${time}`;
  return new Date(start).toDateString() === new Date(now).toDateString()
    ? time
    : `${dayLabel(iso)}, ${time}`;
}

export const eventOf = (channel: BaseItemDto): EventInfo | undefined =>
  (channel as EventChannel).event;
