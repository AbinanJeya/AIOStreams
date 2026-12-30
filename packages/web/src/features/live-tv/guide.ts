import type { BaseItemDto } from '@/lib/jellyfin/types';
import type { JellyfinClient } from '@/lib/jellyfin/client';
import { imdbService } from '@/lib/imdb';
import { isAlwaysOn, isEvents, read } from './words';

/**
 * Fork only. A provider has no guide for many of its channels, and gives the
 * wrong hours for others. The service beside the server
 * (`packages/imdb-ratings/guide.py`) finds many of them in a public guide, by
 * their names.
 */

type Listed = [start: number, end: number, title: string, about: string];

const WAIT_MS = 5000;
const RETRY_MS = 5 * 60_000;
/** When a service that didn't answer is asked again: never, where it has no guide. */
const askAgain = new Map<string, number>();

/** One match or show at a time, or the same one all day: no guide has them. */
const unlisted = (channel: BaseItemDto) => {
  const group = read(channel.Genres?.[0] ?? '');
  return !group.code || isEvents(group) || isAlwaysOn(group);
};

const startAt = (p: BaseItemDto) => Date.parse(p.StartDate ?? '');
const endAt = (p: BaseItemDto) => Date.parse(p.EndDate ?? '');
const iso = (ms: number) => new Date(ms).toISOString();

/** The public guide's programmes between two times, by channel. None where it can't be asked. */
export async function publicGuide(
  client: JellyfinClient,
  channels: BaseItemDto[],
  from: number,
  to: number
): Promise<Map<string, BaseItemDto[]>> {
  const none = new Map<string, BaseItemDto[]>();
  const service = imdbService(client);
  const asked = channels.filter((c) => c.Name && !unlisted(c));
  if (!service || !asked.length || Date.now() < (askAgain.get(service) ?? 0))
    return none;
  try {
    const res = await fetch(`${service}/guide`, {
      method: 'POST',
      headers: { Authorization: client.authorization },
      body: JSON.stringify({
        from: Math.floor(from / 1000),
        to: Math.floor(to / 1000),
        channels: asked.map((c) => [c.Name, c.Genres?.[0]]),
      }),
      signal: AbortSignal.timeout(WAIT_MS),
    });
    if (!res.ok) {
      const never = res.status === 404 || res.status === 501;
      askAgain.set(service, never ? Infinity : Date.now() + RETRY_MS);
      return none;
    }
    const { channels: found } = (await res.json()) as { channels: Listed[][] };
    return new Map(
      asked.map((channel, i) => [
        channel.Id!,
        (found[i] ?? []).map(([start, end, title, about]): BaseItemDto => ({
          Id: `listed-${channel.Id}-${start}`,
          Type: 'Program',
          Name: title,
          Overview: about || undefined,
          ChannelId: channel.Id,
          ChannelName: channel.Name,
          StartDate: iso(start * 1000),
          EndDate: iso(end * 1000),
        })),
      ])
    );
  } catch {
    // Down, or an older one, whose refusal a browser doesn't let through.
    askAgain.set(service, Date.now() + RETRY_MS);
    return none;
  }
}

const HALF_HOUR_MS = 30 * 60_000;
/** How far the provider's hours are taken to be off at most. */
export const FAR_MS = 3 * 60 * 60_000;

/** A title as both guides would have it. */
const alike = (p: BaseItemDto) =>
  (p.Name ?? '')
    .toLowerCase()
    .replace(/^live:? /, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .slice(0, 14);

/** How much later the provider has the same programmes; 0 unless most say the same. */
function lateness(own: BaseItemDto[], listed: BaseItemDto[]): number {
  const counts = new Map<number, number>();
  let known = 0;
  for (const p of own) {
    const aways = new Set(
      listed
        .filter((l) => alike(l) === alike(p))
        .map(
          (l) =>
            Math.round((startAt(p) - startAt(l)) / HALF_HOUR_MS) * HALF_HOUR_MS
        )
        .filter((away) => Math.abs(away) <= FAR_MS)
    );
    if (aways.size) known++;
    for (const away of aways) counts.set(away, (counts.get(away) ?? 0) + 1);
  }
  const [away, times] = [...counts].sort(
    (a, b) => b[1] - a[1] || Math.abs(a[0]) - Math.abs(b[0])
  )[0] ?? [0, 0];
  return times >= 2 && times > known / 2 ? away : 0;
}

const replays = (p: BaseItemDto) =>
  !!(p as { aiostreams?: { catchup?: boolean } }).aiostreams?.catchup;

/**
 * A channel's programmes from both: the public guide's, whose hours are right,
 * and the provider's before and after them. One that can play earlier
 * programmes keeps the provider's, which are what it plays, at the right hours.
 */
export function bothGuides(
  own: BaseItemDto[],
  listed: BaseItemDto[],
  from: number,
  to: number
): BaseItemDto[] {
  if (!listed.length) return own.filter((p) => startAt(p) < to);
  const late = lateness(own, listed);
  const right = late
    ? own.map((p) => ({
        ...p,
        StartDate: iso(startAt(p) - late),
        EndDate: iso(endAt(p) - late),
      }))
    : own;
  const first = startAt(listed[0]);
  const last = endAt(listed.at(-1)!);
  const all = own.some(replays)
    ? right
    : [
        ...right.filter((p) => endAt(p) <= first),
        ...listed,
        ...right.filter((p) => startAt(p) >= last),
      ];
  return all.filter((p) => endAt(p) > from && startAt(p) < to);
}
