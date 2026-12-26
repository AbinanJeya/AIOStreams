import { t } from '@lingui/core/macro';
import React from 'react';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { toast } from '@/lib/toast';
import type { Sort } from '@/components/media/sort-picker';
import { settings, useSetting } from '@/lib/settings';
import { useKey } from './queries';
import { useSession } from './session';
import type { BaseItemDto } from './types';
import {
  isKind,
  names,
  once,
  sorted,
  unique,
  useLookup,
  useTitles,
  type Kind,
} from './watched-lists';

/**
 * Fork only. Favourites the user picked themselves, by the heart or by a high
 * rating. The server's own favourites also hold what a tracker's watchlist lists,
 * and don't say which is which, so these are kept apart, in the user's display
 * preferences under this id.
 */
const PREFS_ID = 'aiostreams-web-favourites';

/**
 * `added` by the heart, whatever the rating; `rated`, a favourite while its rating
 * is high enough; or `removed` by the heart, which a high rating doesn't undo.
 */
const STATES = ['added', 'rated', 'removed'] as const;
type State = (typeof STATES)[number];
interface Mark {
  state: State;
  at: number;
}
/** What is known of each title, by its id. */
type Marks = Record<string, Mark>;

const useMarksKey = () => [...useKey(), 'hearts'] as const;

function useFetchMarks() {
  const { client, user } = useSession();
  return async (): Promise<Marks> => {
    const prefs = await client.get<{
      CustomPrefs?: Record<string, string | null>;
    }>(`/DisplayPreferences/${PREFS_ID}`, {
      client: PREFS_ID,
      userId: user.Id,
    });
    // Servers add preferences of their own, which name no state.
    return Object.fromEntries(
      Object.entries(prefs.CustomPrefs ?? {}).flatMap(([id, value]) => {
        const [name, at] = (value ?? '').split('|');
        const state = STATES.find((s) => s === name);
        return state && at ? [[id, { state, at: Number(at) }]] : [];
      })
    );
  };
}

function useMarks() {
  const fetchMarks = useFetchMarks();
  return useQuery({
    queryKey: useMarksKey(),
    meta: { cache: 'account' },
    queryFn: fetchMarks,
    staleTime: 5 * 60_000,
  });
}

interface Change {
  itemId: string;
  /** The title's next state from its last, or none to forget it. */
  next: (last: State | undefined) => State | undefined;
}

function changed(marks: Marks, { itemId, next }: Change): Marks {
  const last = marks[itemId];
  const state = next(last?.state);
  if (state === last?.state) return marks;
  const { [itemId]: _, ...rest } = marks;
  return state ? { ...rest, [itemId]: { state, at: Date.now() } } : rest;
}

function useChangeMark() {
  const { client, user } = useSession();
  const queryClient = useQueryClient();
  const queryKey = useMarksKey();
  const fetchMarks = useFetchMarks();
  return useMutation({
    // One at a time, as each saves the whole list.
    scope: { id: PREFS_ID },
    mutationFn: async (change: Change) => {
      // From the server, as another device may have added to it since.
      const last = await fetchMarks();
      const next = changed(last, change);
      if (next === last) return;
      await client.post(
        `/DisplayPreferences/${PREFS_ID}`,
        {
          Id: PREFS_ID,
          Client: PREFS_ID,
          CustomPrefs: {
            // A server may keep a key it is not sent.
            [change.itemId]: '',
            ...Object.fromEntries(
              Object.entries(next).map(([id, m]) => [id, `${m.state}|${m.at}`])
            ),
          },
        },
        { client: PREFS_ID, userId: user.Id }
      );
    },
    onMutate: async (change) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<Marks>(queryKey, (old) =>
        changed(old ?? {}, change)
      );
    },
    onError: () => {
      toast.error(t`Could not save your favourites`);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
}

export const offersHeart = (type: BaseItemDto['Type']) =>
  type === 'Movie' || type === 'Series';

/** Whether a rating makes a favourite; a limit of 0 turns that off. */
const isHigh = (rating: number | null | undefined, limit: number) =>
  !!limit && rating != null && rating >= limit;

const isHearted = (
  state: State | undefined,
  rating: number | null | undefined,
  limit: number
) => state === 'added' || (state !== 'removed' && isHigh(rating, limit));

export function useHeart(itemId: string, rating: number | null | undefined) {
  const [limit] = useSetting(settings.interface.favouriteRating);
  const { data } = useMarks();
  const { mutate } = useChangeMark();
  const hearted = isHearted(data?.[itemId]?.state, rating, limit);
  const toggle = () =>
    mutate({
      itemId,
      // One that is rated says so, or the rating could bring it back.
      next: () =>
        hearted ? (rating != null ? 'removed' : undefined) : 'added',
    });
  return { hearted, toggle };
}

/** Notes a rating being saved, so a title rated high joins the favourites. */
export function useNoteRating(itemId: string, before: number | null) {
  const [limit] = useSetting(settings.interface.favouriteRating);
  const { data } = useMarks();
  const { mutate } = useChangeMark();
  return (rating: number | null) => {
    const state = data?.[itemId]?.state;
    const was = isHearted(state, before, limit);
    const is = isHearted(state, rating, limit);
    if (is && !was) toast.success(t`Added to Favourites`);
    if (was && !is) toast.info(t`Removed from Favourites`);
    mutate({
      itemId,
      next: (last) =>
        last === 'added' || (last === 'removed' && isHigh(rating, limit))
          ? last
          : rating == null
            ? undefined
            : 'rated',
    });
  };
}

/** The user's favourites, watched or not, last added first. */
export function useFavouriteTitles(kind: Kind, sort: Sort) {
  const [limit] = useSetting(settings.interface.favouriteRating);
  const marks = useMarks();
  const ids = React.useMemo(
    () =>
      Object.entries(marks.data ?? {})
        .sort(([, a], [, b]) => b.at - a.at)
        .map(([id]) => id),
    [marks.data]
  );
  const lookup = useLookup();
  const found = useQuery({
    // In one order, so what was only taken off and added again isn't asked for.
    queryKey: [...useKey(), 'favourite-titles', [...ids].sort()],
    meta: { cache: 'home' },
    queryFn: once(() => lookup(ids)),
    enabled: !!ids.length,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
  });
  // What was rated before this, or in another app, is only known from the lists,
  // which also hold what the server fails to look up.
  const titles = useTitles();
  const items = React.useMemo(() => {
    const at = new Map(ids.map((id, i) => [id, i]));
    const marked = (found.data ?? [])
      .filter((i) => at.has(i.Id!))
      .sort((a, b) => at.get(a.Id!)! - at.get(b.Id!)!);
    const stateOf = (i: BaseItemDto) => marks.data?.[i.Id!]?.state;
    // A title may be listed by several ids, of which only one was rated or
    // removed, so its copies are told apart before one is kept.
    const removed = new Set(
      marked.filter((i) => stateOf(i) === 'removed').flatMap(names)
    );
    const hearted = [
      ...marked,
      ...titles.played,
      ...(titles.shows ?? []),
      ...(titles.started ?? []),
      ...titles.added,
    ].filter(
      (i) =>
        offersHeart(i.Type) &&
        isHearted(stateOf(i), i.UserData?.Rating, limit) &&
        (stateOf(i) === 'added' || !names(i).some((name) => removed.has(name)))
    );
    // After, as copies of a title may not all say that it is anime.
    return sorted(
      unique(hearted).filter((i) => isKind(i, kind)),
      sort
    );
  }, [
    ids,
    marks.data,
    found.data,
    titles.played,
    titles.shows,
    titles.started,
    titles.added,
    limit,
    kind,
    sort.key,
    sort.descending,
  ]);
  return {
    items,
    loading:
      marks.isPending ||
      (!items.length && ((!!ids.length && found.isPending) || titles.loading)),
    isError: marks.isError || (!items.length && !!ids.length && found.isError),
  };
}
