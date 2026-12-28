/**
 * The fork writes its English labels With Each Word Capitalised, where upstream
 * capitalises the first only. Done to the catalogs as they load, so the source
 * strings and the .po files stay upstream's.
 */

/** Words that stay small inside a label, but not at either end of it. */
const SMALL = new Set(
  'a an and as at but by for from in into nor of on or per the to via with'.split(
    ' '
  )
);

/** Names that are written small. */
const NAMES = new Set(['mpv', 'iOS']);

/** Verbs that take the small word after them: "Sign In Failed". */
const PHRASAL = /\b(?:sign|signed|turn|log)$/i;

/** Text that tells you something, rather than naming it: left as a sentence. */
const SENTENCE = new RegExp(
  [
    // Punctuated as one, or a list spelled out.
    String.raw`[.!?…](?:\s|$)`,
    ', ',
    // Has a subject and what it does.
    String.raw`\b(?:is|are|was|were|has|have|had|did|does|do|could|can|can[’']t|cannot|couldn[’']t|didn[’']t|doesn[’']t|don[’']t match|haven[’']t|will|you[’']ll|refused|closed|restarted|runs?|got|sent|returned|answered|failed: |needs)\b`,
    '^(?:Could not|Nothing was|Press |Enter |Born |Died |No .* (?:here|there|title)$)',
  ].join('|'),
  'i'
);

/** Labels the rule above would take for sentences. */
const LABELS = new Set([
  '% watched',
  '5.1 surround',
  '7.1 surround',
  'Ask if you are still watching',
  "Blur episodes you haven't started",
  'Do nothing',
  'Download needs attention',
  'Enter a code',
  'Needs attention',
  'Press a key',
  "Try the next version when one doesn't start",
  'When the audio is not in my language',
]);

/** And sentences it would take for labels: messages, and what a page holds. */
const SENTENCES = new Set([
  'Already downloaded or on the way',
  'Download added',
  'Language and how subtitles look',
  'Language and navigation',
  'Language and output',
  'Pages and artwork saved on this device',
  'Saved your place at {at}',
  'Scroll up for playback controls',
  'Taken down from the community site',
  'The player and its controls',
  'Versions and links',
]);

function isLabel(text: string): boolean {
  if (LABELS.has(text)) return true;
  if (SENTENCES.has(text)) return false;
  // Pieces of a sentence start small, and counts with their number.
  if (!/^(?:[A-Z]|mpv |iOS )/.test(text)) return false;
  return !SENTENCE.test(text);
}

const raise = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** Every word of a label raised, leaving {placeholders} and <0>tags</0>. */
function raiseWords(label: string): string {
  const words = [...label.matchAll(/\{[^{}]*\}|<[^<>]*>|[\p{L}\p{N}'’.]+/gu)];
  let out = '';
  let from = 0;
  words.forEach((match, i) => {
    const word = match[0];
    const at = match.index;
    const before = label.slice(0, at);
    out += label.slice(from, at);
    from = at + word.length;
    const keep =
      !/^\p{Ll}/u.test(word) ||
      NAMES.has(word) ||
      // "{seconds}s", "{amount} ms"
      (/\}\s?$/.test(before) && /^m?s$/.test(word)) ||
      (SMALL.has(word) &&
        i > 0 &&
        i < words.length - 1 &&
        !/[:(]\s*$/.test(before) &&
        !PHRASAL.test(before.trimEnd()));
    out += keep ? word : raise(word);
  });
  return (out + label.slice(from)).replace(/\bon or Off\b/, 'On or Off');
}

/** One message; a plural has each of its forms done. */
function titled(text: string): string {
  if (/^\{\w+, plural,/.test(text))
    return text.replace(
      /(\b(?:one|two|few|many|other|zero|=\d+) )\{((?:[^{}]|\{[^{}]*\})*)\}/g,
      (_, form: string, body: string) =>
        `${form}{${isLabel(body) ? raiseWords(body) : body}}`
    );
  return isLabel(text) ? raiseWords(text) : text;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Titles each label, and a label's name where a sentence mentions it. */
export function titleCase(messages: string[]): string[] {
  const names = new Map<string, string>();
  const done = messages.map((text) => {
    const out = titled(text);
    if (out !== text && !/[{}<>]/.test(text)) names.set(text, out);
    return out;
  });
  if (!names.size) return done;
  const mention = new RegExp(
    `(?<=[\\p{Ll},] |["“>])(?:${[...names.keys()]
      .sort((a, b) => b.length - a.length)
      .map(escaped)
      .join('|')})(?![\\p{L}\\p{N}])`,
    'gu'
  );
  return done.map((text, i) =>
    text === messages[i]
      ? text.replace(mention, (name) => names.get(name) ?? name)
      : text
  );
}
