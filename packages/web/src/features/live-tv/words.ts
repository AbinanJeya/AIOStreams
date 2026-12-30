import { i18n } from '@lingui/core';
import { t } from '@lingui/core/macro';

/**
 * Fork only. What an IPTV provider's names say, of a group (`CA| TSN SPORT`)
 * or of a channel: the country, the language, the kind and the sport.
 */

/** Providers' codes, which are often not the standard ones, to the region's own. */
const REGIONS: Record<string, string> = Object.fromEntries(
  (
    'US CA UK:GB GB IE AU NZ FR BE NL DE AT CH LU IT ES PT PL CZ SK HU RO BG GR CY TR ' +
    'SE NO DK FI IS EE LV LT RU UA AL MK SI HR SR:RS RS BH:BA BA CG:ME ME MA:MT MT ' +
    'IL IR AM GE AZ KZ UZ AG:AF AF IN PK JP KR HK TN:TW TW TH VI:VN VN PH ID MY CN ' +
    'BR MX VE BO CL CO PE SU:SR ARG:AR'
  )
    .split(' ')
    .map((pair) => {
      const [code, region = code] = pair.split(':');
      return [code, region];
    })
);

/** Codes providers use for something else as well, by what follows them. */
const MISCODED: [RegExp, string | undefined][] = [
  [/^UK ?\| ?UKRAIN/, 'UA'],
  [/^MA ?\| ?MALAYSIA/, 'MY'],
  [/^CH ?\| ?CHINA/, 'CN'],
  [/^AR ?\| ?(?:ARGENTINA|FANATIZ)/, 'ARG'],
  [/^HR ?\| ?HORSE/, undefined],
];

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

const displayNames = new Map<string, Intl.DisplayNames>();

function displayName(type: 'region' | 'language', code: string): string {
  try {
    const key = type + i18n.locale;
    let names = displayNames.get(key);
    if (!names) {
      names = new Intl.DisplayNames([i18n.locale], { type, style: 'short' });
      displayNames.set(key, names);
    }
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

export function countryName(code: string): string | undefined {
  const area = areaName(code);
  if (area) return area;
  const region = REGIONS[code];
  return region && displayName('region', region);
}

/** Plain capitals: providers write qualities in small raised letters, and accents either way. */
export const plain = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();

const CODE = /^([A-Z0-9]{2,5}) ?\| ?/;

export interface Read {
  /** Plain, and without its country. */
  text: string;
  code?: string;
}

export function read(name: string): Read {
  const whole = plain(name);
  const other = MISCODED.find(([like]) => like.test(whole));
  const code = other ? other[1] : CODE.exec(whole)?.[1];
  return {
    text: whole.replace(CODE, ''),
    code: code && countryName(code) ? code : undefined,
  };
}

/** What a kind of channel is known by, in names. */
export interface Theme {
  id: string;
  name(): string;
  like: RegExp;
  /** What its channels in other groups are searched for; none where only its own have any. */
  terms: string[];
}

/* eslint-disable lingui/no-unlocalized-strings -- what channels are named */
export const SPORTS: Theme[] = [
  {
    id: 'soccer',
    name: () => t`Soccer`,
    like: /SOCCER|FUTBOL(?! AMERICANO)|FOTBOLL|PROFESSIONAL FOOTBALL LEAGUE|FUSSBALL|\bFIFA|\bUEFA|\bMLS\b|\bLIGUE ?[12]|\bLA ?LIGA|\bLIGA\b(?! (?:ACB|ENDESA))|\bSERIE [ABC]\b|\bSERIE A\/|SERIE BKT|BUNDESLIGA|PREMIER LEAGUE|\bE[PF]L\b|EREDIVISIE|CHAMPIONS LEAGUE|CHAMPIONSHIP PPV|NATIONAL LEAGUE|LEAGUE (?:ONE|TWO)\b|\bCOPA\b|\bRFEF\b|\bFFF\b|\bSPFL\b|SCOTTISH (?:CUP|PREM)|FA PLAYER|\bFA CUP|\bLOI\b|\bNIFL\b|CYMRU|FEYENOORD|HUB PREMIER|\bSFL PPV|LEAGUES FOOTBALL|LIVE FOOTBALL|\bOPTUS\b/,
    terms: ['soccer', 'futbol', 'premier league', 'champions league', 'liga'],
  },
  {
    id: 'basketball',
    name: () => t`Basketball`,
    like: /\bW?NBA\b|\bNCAA[BMW]\b|MARCH MADNESS|BASKET|BALONCESTO|EUROLEAGUE|\bLNP\b|LIGA (?:ACB|ENDESA)|BETCLIC/,
    terms: ['nba', 'basket', 'euroleague'],
  },
  {
    id: 'football',
    name: () => t`American football`,
    like: /\bNFL\b|\bNCAAF\b|\bCFL\b|\bSNF\b|\bMNF\b|\bTNF\b|COLLEGE FOOTBALL|FLOFOOTBALL|RED ?ZONE|AMERICAN FOOTBALL|FUTBOL AMERICANO/,
    terms: ['nfl', 'ncaaf', 'cfl', 'college football'],
  },
  {
    id: 'hockey',
    name: () => t`Hockey`,
    like: /\b(?:NHL|WHL|OHL|QMJHL|AHL|SHL|KHL|IIHF|CHL)\b|HOCKEY|WORLD JUNIOR CH/,
    terms: ['nhl', 'hockey', 'ohl', 'whl'],
  },
  {
    id: 'baseball',
    name: () => t`Baseball`,
    like: /\bMLB\b|\bMILB\b|BASEBALL/,
    terms: ['mlb', 'milb', 'baseball'],
  },
  {
    id: 'boxing',
    name: () => t`Boxing`,
    like: /(?<!KICK ?)\bBOXING(?! DAY)|\bBOXEO?\b|MATCHROOM|\bBKFC\b/,
    terms: ['boxing', 'boxe', 'matchroom'],
  },
  {
    id: 'wrestling',
    name: () => t`Wrestling`,
    like: /\bWWE\b|\bAEW\b|WRESTL|\bTNA\b/,
    terms: ['wwe', 'aew', 'wrestling'],
  },
  {
    id: 'fighting',
    name: () => t`UFC and MMA`,
    like: /\bUFC\b|\bMMA\b|GRAPPLING|KICK ?BOXING|\bFIGHT|\bGLORY\b.*(?:PPV|UFC)/,
    terms: ['ufc', 'mma', 'fight', 'kickboxing', 'grappling'],
  },
  {
    id: 'motorsport',
    name: () => t`Motorsport`,
    like: /\bF1\b|FORMULA ?[1E2]\b|MOTO ?GP|NASCAR|INDYCAR|SUPERCROSS|DIRTVISION|FLO ?RACING|MOTORSPORT|\bRALLY\b|\bMXGP\b|\bTT RACES|\bDTM\b|SUPERBIKE|\bGRAND PRIX\b(?!.*(?:SKAT|JUDO|HORSE))/,
    terms: ['f1', 'formula', 'motogp', 'nascar', 'indycar', 'motorsport'],
  },
  {
    id: 'tennis',
    name: () => t`Tennis`,
    like: /(?<!TABLE )TENNIS|\bATP\b|\bWTA\b|\bITF\b/,
    terms: ['tennis', 'atp', 'wta'],
  },
  {
    id: 'golf',
    name: () => t`Golf`,
    like: /\bGOLF\b|\bPGA\b|\bTGL\b|THE MASTERS/,
    terms: ['golf', 'pga'],
  },
  {
    id: 'cricket',
    name: () => t`Cricket`,
    like: /CRICKET|\bIPL\b|\bWILLOW\b|BIG BASH|\bBBL\b|\bT20I?S?\b|\bODIS?\b|\b(?:1ST|2ND|3RD|[45]TH) TEST\b/,
    terms: ['cricket', 'willow', 'ipl'],
  },
  {
    id: 'rugby',
    name: () => t`Rugby and Aussie rules`,
    like: /RUGBY|\bNRL\b|\bAFL\b|SUPER LEAGUE PLUS/,
    terms: ['rugby', 'nrl', 'afl'],
  },
  {
    id: 'darts',
    name: () => t`Darts, snooker and pool`,
    like: /\bPDC\b|\bDARTS?\b|SNOOKER|\bPOOL (?:PPV|CHAMP)|ULTIMATE POOL|BILLIARD/,
    terms: ['darts', 'snooker', 'pdc', 'billiard'],
  },
  {
    id: 'gaelic',
    name: () => t`Gaelic games`,
    like: /\bGAA(?:GO|TV)?\b|\bGAATV|HURLING|CLUBBER|CAMOGIE/,
    terms: [],
  },
  {
    id: 'horses',
    name: () => t`Horse racing and riding`,
    like: /\bHORSES?\b|CLIPMYHORSE|RIKSTOTO|EQUESTR|\bRACING TV|GRAND NATIONAL|AT THE RACES|SHOW ?JUMPING/,
    terms: ['horse', 'racing tv', 'equestrian'],
  },
  {
    id: 'volleyball',
    name: () => t`Volleyball and handball`,
    like: /VOLLEY|HANDBAL|HANDBOL|INNEBANDY|FLOORBALL|\bFIVB\b|\bDYN PPV/,
    terms: ['volley', 'handball', 'handbal'],
  },
  {
    id: 'winter',
    name: () => t`Winter sports`,
    like: /SLALOM|SUPER_?G\b|\bSKI\b|SKIING|SKI JUMP|BIATHLON|FOUR HILLS|CURLING|SKATING|\bISU\b|BOBSLE|SNOWBOARD|\bLUGE\b/,
    terms: ['ski', 'biathlon', 'curling', 'skating'],
  },
  {
    id: 'cycling',
    name: () => t`Cycling`,
    like: /CYCLING|CYCLO|CYKELCROSS|CYKLECROSS|VELDRIJ|CICLISMO|\bUCI\b|TOUR DE FRANCE|\bGIRO D|\bVUELTA\b/,
    terms: ['cycling', 'cyclocross', 'uci'],
  },
];

const FILMS =
  /MOVIE|\bCINEMA|\bCINE\b|\bFILM|\bFIMLER|SINEMA|\bKINO\b|BOX OFFICE|BOLLYWOOD|ESTRENOS|\bACTORS\b|SKY STORE/;
const ALWAYS_ON = /24[/-]7/;
/** Groups of numbered channels, each for one match or show. */
const EVENTS = /\bPPV\b|\bEVENTS?\b|\bREPLAY\b|MARCH MADNESS/;
const SPORTY =
  /SPORT|\bSPOR\b|DESPORTO|DEPORTES|\bESPN|\bTSN\b|\bBEIN\b(?!.*(?:ENTERTAINMENT|OD PLAT))|\bDAZN\b|\bEUROSPORT|\bARENA\b|AL-KASS|THMANYAH|L'EQUIPE|SETANTA|M\+ VAMOS/;

type Topic = Omit<Theme, 'terms'>;

/** In the order the first that fits is a group's kind within a country. */
export const TOPICS: Topic[] = [
  { id: 'movies', name: () => t`Movies`, like: FILMS },
  {
    id: 'kids',
    name: () => t`Kids`,
    like: /\bKIDS?\b|ENFANTS|CARTOON|CHILDREN|KINDER|BAMBINI|INFANTIL|JUNIOR|\bCOCUK|CRIANCAS|DZIECI|FEMIJE/,
  },
  {
    id: 'series',
    name: () => t`Series and shows`,
    like: /\bSERIES?\b|SERIALE|DIZILER|TV SHOWS?|SHOW TV|\bSHOWS\b|\bDRAMA\b|\bCOMEDY\b|\bHUMOR\b|SDAROT|\bREALITY\b/,
  },
  {
    id: 'news',
    name: () => t`News`,
    like: /\bNEWS\b|\bINFO\b|NACHRICHTEN|NOTICIAS|\bHABER\b|INFORMACYJNE|\bLAJME\b/,
  },
  {
    id: 'documentaries',
    name: () => t`Documentaries`,
    like: /DOCU|\bDOCS\b|DOKU|DISCOVERY|BELGESEL/,
  },
  {
    id: 'music',
    name: () => t`Music`,
    like: /MUSI[CKQ]|MUZI|MUZYCZNE|\bMC VIDEO|SPOTIFY|ANGHAMI|\bSINGER\b/,
  },
];

const RADIO: Topic = { id: 'radio', name: () => t`Radio`, like: /\bRADIO\b/ };
const RELIGION: Topic = {
  id: 'religion',
  name: () => t`Religion`,
  like: /ISLAM|QURAN|CHRISTIAN|CHRISTEM|MUSLIM|FETARE|AL-MAJD/,
};
/** Kinds with too few groups for the first column. */
export const SMALL_TOPICS: Topic[] = [
  RADIO,
  RELIGION,
  {
    id: 'relax',
    name: () => t`Relaxing and seasonal`,
    like: /\bRELAX|CHRISTMAS|SWIATECZNIE/,
  },
  {
    id: 'sharp',
    name: () => t`4K and 8K`,
    like: /\b[48]K\b|\bUHD\b|3840P/,
  },
];

/** Streaming services, by what the groups of their channels are named. */
export const SERVICES: Topic[] = [
  { id: 'netflix', name: () => 'Netflix', like: /NETFLIX/ },
  {
    id: 'prime',
    name: () => 'Prime Video',
    like: /PRIME (?:VIDEO|PPV|RAW|ORIGINAL)|AMAZON/,
  },
  { id: 'disney', name: () => 'Disney+', like: /DISNEY\+/ },
  { id: 'max', name: () => 'HBO Max', like: /\bHBO\b|\bMAX (?:PPV|24)/ },
  { id: 'apple', name: () => 'Apple TV+', like: /APPLE ?(?:TV|\+)/ },
  { id: 'paramount', name: () => 'Paramount+', like: /PARAMOUNT/ },
  { id: 'peacock', name: () => 'Peacock', like: /PEACOCK/ },
  { id: 'hulu', name: () => 'Hulu', like: /\bHULU\b/ },
  { id: 'espn', name: () => 'ESPN+', like: /ESPN ?(?:\+|PLAY|PPV)/ },
  { id: 'dazn', name: () => 'DAZN', like: /\bDAZN\b/ },
  { id: 'viaplay', name: () => 'Viaplay', like: /VIAPLAY/ },
  { id: 'discovery', name: () => 'Discovery+', like: /DISCOVERY\+|\bDPLUS/ },
  { id: 'roku', name: () => 'Roku', like: /\bROKU\b/ },
  { id: 'tubi', name: () => 'Tubi', like: /\bTUBI\b/ },
  { id: 'sky', name: () => 'Sky and NOW', like: /\bSKY\b|\bNOW TV|\bWOW\b/ },
  { id: 'canal', name: () => 'Canal+', like: /CANAL\+/ },
  { id: 'movistar', name: () => 'Movistar+', like: /MOVISTAR|\bM\+ / },
  { id: 'shahid', name: () => 'Shahid', like: /SHAHID/ },
  { id: 'osn', name: () => 'OSN', like: /\bOSN\b/ },
  { id: 'bbc', name: () => 'BBC iPlayer', like: /IPLAYER/ },
];

/** A language's groups by their names, or by their country. */
interface Language {
  /** Its standard code. */
  id: string;
  like?: RegExp;
  codes?: string[];
  terms?: string[];
}

const LANGUAGES: Language[] = [
  {
    id: 'en',
    like: /\bENGLISH\b|\bEN$/,
    codes: 'US CA UK GB IE AU NZ'.split(' '),
  },
  { id: 'fr', like: /\bFR$/, codes: ['FR'] },
  {
    id: 'es',
    like: /\bLATIN\b|TELEMUNDO|ESPANA/,
    codes: 'ES MX LA LATAM ARG BO CL CO PE VE'.split(' '),
  },
  { id: 'ta', like: /\bTAMIL\b/, terms: ['tamil'] },
  { id: 'hi', like: /\bHINDI\b|BOLLYWOOD|\bINDIAN?\b/, terms: ['hindi'] },
  { id: 'pa', like: /PUNJABI/, terms: ['punjabi'] },
  { id: 'ml', like: /MALAYALAM/, terms: ['malayalam'] },
  { id: 'te', like: /TELUGU|TELEGU/, terms: ['telugu'] },
  { id: 'kn', like: /KANNADA/, terms: ['kannada'] },
  { id: 'bn', like: /BENGALI|BANGAL|BANGLA/, terms: ['bengali', 'bangla'] },
  { id: 'mr', like: /MARATHI/, terms: ['marathi'] },
  { id: 'gu', like: /GUJARATI/, terms: ['gujarati'] },
  { id: 'or', like: /ODISHA|\bODIA\b/, terms: ['odia'] },
  { id: 'ur', like: /PAKISTAN|\bURDU\b/, codes: ['PK'], terms: ['urdu'] },
  { id: 'si', like: /SINHALA/ },
  { id: 'ne', like: /\bNEPAL/ },
  { id: 'ar', codes: ['AR'] },
  { id: 'pt', codes: ['PT', 'BR'] },
  { id: 'de', like: /GERMANY/, codes: ['DE', 'AT'] },
  { id: 'nl', codes: ['NL'] },
  { id: 'it', codes: ['IT'] },
  { id: 'pl', codes: ['PL'] },
  { id: 'tr', codes: ['TR'] },
  { id: 'el', codes: ['GR', 'CY'] },
  { id: 'ru', codes: ['RU'] },
  { id: 'uk', codes: ['UA'] },
  { id: 'he', like: /HEBREW/, codes: ['IL'] },
  { id: 'fa', codes: ['IR'] },
  { id: 'sq', codes: ['AL'] },
  { id: 'sv', codes: ['SE'] },
  { id: 'da', codes: ['DK'] },
  { id: 'no', codes: ['NO'] },
  { id: 'fi', codes: ['FI'] },
  { id: 'is', codes: ['IS'] },
  { id: 'hu', codes: ['HU'] },
  { id: 'ro', codes: ['RO'] },
  { id: 'bg', codes: ['BG'] },
  { id: 'cs', codes: ['CZ'] },
  { id: 'lv', codes: ['LV'] },
  { id: 'lt', codes: ['LT'] },
  { id: 'sr', codes: ['SR', 'RS'] },
  { id: 'bs', codes: ['BH', 'BA'] },
  { id: 'hr', codes: ['HR'] },
  { id: 'mk', codes: ['MK'] },
  { id: 'sl', codes: ['SI'] },
  { id: 'ku', like: /\bKURD/, codes: ['KU'] },
  { id: 'so', like: /\bSOMALI|\bSOM IPTV/ },
  { id: 'am', like: /ETHI?OPIA/ },
  { id: 'hy', codes: ['AM'] },
  { id: 'ka', codes: ['GE'] },
  { id: 'az', codes: ['AZ'] },
  { id: 'kk', codes: ['KZ'] },
  { id: 'uz', codes: ['UZ'] },
  { id: 'th', codes: ['TH'] },
  { id: 'id', codes: ['ID'] },
  { id: 'ms', codes: ['MY'] },
  { id: 'vi', codes: ['VI', 'VN'] },
  { id: 'fil', codes: ['PH'] },
  { id: 'ko', codes: ['KR'] },
  { id: 'ja', codes: ['JP'] },
  { id: 'zh', codes: ['CN', 'TN', 'TW', 'HK'] },
];
/* eslint-enable lingui/no-unlocalized-strings */

/** Every language, as its name is written here. */
export const languages = () =>
  LANGUAGES.map((l) => ({ ...l, name: displayName('language', l.id) }));

/** The languages of a group: the ones it names, or else its country's. */
export function languagesOf({ text, code }: Read): string[] {
  const named = LANGUAGES.filter((l) => l.like?.test(text));
  const said = named.length
    ? named
    : LANGUAGES.filter((l) => !!code && l.codes?.includes(code));
  return said.map((l) => l.id);
}

/** What is searched for beyond its own groups: a sport, or a language with a word for it. */
export function themeOf(id: string): Theme | undefined {
  const sport = SPORTS.find((s) => s.id === id);
  if (sport) return sport;
  const spoken = LANGUAGES.find((l) => l.id === id);
  return spoken?.terms && spoken.like
    ? {
        id,
        name: () => displayName('language', id),
        like: spoken.like,
        terms: spoken.terms,
      }
    : undefined;
}

export const isSport = (id: string) => SPORTS.some((s) => s.id === id);

export const sportOf = ({ text, code }: Read) =>
  SPORTS.find((s) => s.like.test(text))?.id ??
  // Football is the American kind only over there.
  (/\bFOOTBALL\b/.test(text)
    ? code === 'US' || code === 'CA'
      ? 'football'
      : 'soccer'
    : undefined);

export const isAlwaysOn = ({ text }: Read) => ALWAYS_ON.test(text);
/** Its channels are for one match or show each. Films kept on all day are not, whatever they are sold as. */
export const isEvents = (said: Read) =>
  EVENTS.test(said.text) && !isAlwaysOn(said);
export const isSporty = ({ text }: Read) => SPORTY.test(text);

/** The one kind a group is of, for a list sorted by kinds. */
export type Kind = { id: string; name(): string };

const EVENT_KIND: Kind = { id: 'events', name: () => t`Events` };
const SPORT_KIND: Kind = { id: 'sports', name: () => t`Sports` };
const ALWAYS_KIND: Kind = { id: 'always', name: () => t`24/7` };
const GENERAL_KIND: Kind = { id: 'general', name: () => t`General` };

export const KINDS: Kind[] = [
  GENERAL_KIND,
  EVENT_KIND,
  SPORT_KIND,
  ...TOPICS,
  ALWAYS_KIND,
  RADIO,
  RELIGION,
];

export function kindOf(said: Read): Kind {
  if (isAlwaysOn(said)) return ALWAYS_KIND;
  if (isEvents(said)) return EVENT_KIND;
  if (isSporty(said) || sportOf(said)) return SPORT_KIND;
  return (
    [RADIO, RELIGION, ...TOPICS].find((topic) => topic.like.test(said.text)) ??
    GENERAL_KIND
  );
}
