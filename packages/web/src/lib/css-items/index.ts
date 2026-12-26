import { storage } from '@/lib/storage';
import {
  checkCommunity,
  communityPayload,
  countInstall,
  type CommunityCard,
} from '@/lib/community';
import type { CssItem } from '@/lib/settings';

const PREFIX = 'aiostreams-web-css:';
/** Fork: what an address served last, for those that update by themselves. */
const LINK_PREFIX = 'aiostreams-web-css-link:';

/** Tells an address's CSS apart from what was applied; community items carry the site's sha256. */
export function textHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return `t${hex(h2)}${hex(h1)}`;
}

export function storedCss(hash: string): string | null {
  return storage.get<string>(PREFIX + hash);
}

function keep(hash: string, text: string): void {
  storage.set(PREFIX + hash, text);
}

export function pruneStoredCss(items: CssItem[]): void {
  const used = new Set(
    items.flatMap((item) => [PREFIX + item.hash, LINK_PREFIX + item.ref])
  );
  try {
    for (const key of Object.keys(localStorage)) {
      if (
        (key.startsWith(PREFIX) || key.startsWith(LINK_PREFIX)) &&
        !used.has(key)
      )
        localStorage.removeItem(key);
    }
  } catch {}
}

async function fetchCss(url: string): Promise<string> {
  const response = await fetch(url, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`${response.status}`);
  return response.text();
}

/**
 * The CSS an item applied, for a device that doesn't have it yet; null when
 * its address now serves something else, which waits as an update instead.
 */
export async function loadCss(
  item: CssItem,
  community: string | null
): Promise<string | null> {
  const stored = storedCss(item.hash);
  if (stored !== null) return stored;
  if (item.kind === 'community') {
    if (!community) return null;
    const text = await communityPayload(community, item.hash);
    keep(item.hash, text);
    return text;
  }
  const text = await fetchCss(item.ref);
  if (textHash(text) !== item.hash) return null;
  keep(item.hash, text);
  return text;
}

/**
 * Fork: a link's newest CSS this device has. Each device keeps its own, as a
 * host's servers can still hand another one the version before.
 */
export function linkCss(item: CssItem): string | null {
  return storage.get<string>(LINK_PREFIX + item.ref) ?? storedCss(item.hash);
}

export async function refreshLinkCss(item: CssItem): Promise<string> {
  const text = await fetchCss(item.ref);
  // A sign-in or error page in the file's place would take the look away.
  if (!text.trim() || /^\s*</.test(text)) throw new Error('not CSS');
  storage.set(LINK_PREFIX + item.ref, text);
  return text;
}

/** Fork: the link as this device shows it, to stay that way until it is updated by hand. */
export function pinned(item: CssItem): CssItem {
  const text = item.kind === 'url' ? linkCss(item) : null;
  if (text === null) return item;
  const hash = textHash(text);
  keep(hash, text);
  return { ...item, hash };
}

/** A community item at the newest version this app can run. */
export async function communityCssItem(
  base: string,
  card: Pick<CommunityCard, 'id'> & { name?: string },
  tag: string | null
): Promise<CssItem> {
  const [result] = await checkCommunity(base, [{ id: card.id }], tag);
  if (!result?.latest) throw new Error(result?.status ?? 'missing');
  keep(
    result.latest.payload,
    await communityPayload(base, result.latest.payload)
  );
  countInstall(base, card.id);
  return {
    kind: 'community',
    ref: card.id,
    name: card.name ?? result.name ?? card.id,
    version: result.latest.version,
    hash: result.latest.payload,
    on: true,
  };
}

export async function urlCssItem(url: string): Promise<CssItem> {
  const text = await fetchCss(url);
  const hash = textHash(text);
  keep(hash, text);
  const { hostname, pathname } = new URL(url);
  const file = pathname.split('/').filter(Boolean).pop();
  return { kind: 'url', ref: url, name: file ?? hostname, hash, on: true };
}

export type CssUpdate =
  | { kind: 'update'; next: CssItem; changelog?: string; major?: boolean }
  | { kind: 'removed' };

/** What changed since each item was applied, by its `ref`. */
export async function checkCssItems(
  items: CssItem[],
  community: string | null,
  tag: string | null
): Promise<Map<string, CssUpdate>> {
  const updates = new Map<string, CssUpdate>();
  const fromSite = items.filter((item) => item.kind === 'community');
  if (community && fromSite.length) {
    const results = await checkCommunity(
      community,
      fromSite.map((item) => ({ id: item.ref, version: item.version })),
      tag
    );
    for (const result of results) {
      const item = fromSite.find((i) => i.ref === result.id);
      if (!item) continue;
      if (result.status === 'removed')
        updates.set(item.ref, { kind: 'removed' });
      else if (result.status === 'update' && result.latest)
        updates.set(item.ref, {
          kind: 'update',
          next: {
            ...item,
            version: result.latest.version,
            hash: result.latest.payload,
          },
          changelog: result.latest.changelog,
          major: result.major,
        });
    }
  }
  await Promise.all(
    items
      .filter((item) => item.kind === 'url')
      .map(async (item) => {
        const text = await fetchCss(item.ref).catch(() => null);
        if (text === null) return;
        const hash = textHash(text);
        if (hash === item.hash) return;
        keep(hash, text);
        updates.set(item.ref, { kind: 'update', next: { ...item, hash } });
      })
  );
  return updates;
}

/** Keeps an update's CSS on this device before the item points at it. */
export async function fetchUpdate(
  next: CssItem,
  community: string | null
): Promise<CssItem> {
  if (next.kind === 'community' && community && storedCss(next.hash) === null)
    keep(next.hash, await communityPayload(community, next.hash));
  return next;
}
