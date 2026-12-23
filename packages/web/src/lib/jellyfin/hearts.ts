import { t } from '@lingui/core/macro';
import React from 'react';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import type { Sort } from '@/components/media/sort-picker';
import { useKey } from './queries';
import { useSession } from './session';
import type { BaseItemDto } from './types';
import { sorted, useLookup } from './watched-lists';

/**
 * Fork only. Favourites the user picked themselves. The server's own favourites
 * also hold what a tracker's watchlist lists, and don't say which is which, so
 * these are kept apart, in the user's display preferences under this id.
 */
const PREFS_ID = 'aiostreams-web-favourites';
/** `added|` and when, as servers add preferences of their own. */
const MARK = 'added|';

/** When each title was added, by its id. */
type Hearts = Record<string, number>;

const useHeartsKey = () => [...useKey(), 'hearts'] as const;

function useFetchHearts() {
  const { client, user } = useSession();
  return async (): Promise<Hearts> => {
    const prefs = await client.get<{
      CustomPrefs?: Record<string, string | null>;
    }>(`/DisplayPreferences/${PREFS_ID}`, {
      client: PREFS_ID,
      userId: user.Id,
    });
    return Object.fromEntries(
      Object.entries(prefs.CustomPrefs ?? {}).flatMap(([id, value]) =>
        value?.startsWith(MARK) ? [[id, Number(value.slice(MARK.length))]] : []
      )
    );
  };
}

function useHearts() {
  const fetchHearts = useFetchHearts();
  return useQuery({
    queryKey: useHeartsKey(),
    meta: { cache: 'account' },
    queryFn: fetchHearts,
    staleTime: 5 * 60_000,
  });
}

export const offersHeart = (type: BaseItemDto['Type']) =>
  type === 'Movie' || type === 'Series';

export function useHeart(itemId: string) {
  const { client, user } = useSession();
  const queryClient = useQueryClient();
  const queryKey = useHeartsKey();
  const fetchHearts = useFetchHearts();
  const { data } = useHearts();
  const hearted = data?.[itemId] != null;

  const change = (hearts: Hearts, on: boolean): Hearts => {
    const { [itemId]: _, ...rest } = hearts;
    return on ? { ...rest, [itemId]: Date.now() } : rest;
  };
  const { mutate, isPending } = useMutation({
    // One at a time, as each saves the whole list.
    scope: { id: PREFS_ID },
    mutationFn: async (on: boolean) => {
      // From the server, as another device may have added to it since.
      const next = change(await fetchHearts(), on);
      await client.post(
        `/DisplayPreferences/${PREFS_ID}`,
        {
          Id: PREFS_ID,
          Client: PREFS_ID,
          CustomPrefs: {
            ...Object.fromEntries(
              Object.entries(next).map(([id, at]) => [id, `${MARK}${at}`])
            ),
            // A server may keep a key it is not sent.
            ...(!on && { [itemId]: '' }),
          },
        },
        { client: PREFS_ID, userId: user.Id }
      );
    },
    onMutate: async (on) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<Hearts>(queryKey, (old) =>
        change(old ?? {}, on)
      );
    },
    onError: () => {
      toast.error(t`Could not save your favourites`);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
  return { hearted, toggle: () => mutate(!hearted), isPending };
}

/** Everything the user added to favourites, watched or not, last added first. */
export function useFavouriteTitles(types: string, sort: Sort) {
  const hearts = useHearts();
  const ids = React.useMemo(
    () =>
      Object.entries(hearts.data ?? {})
        .sort(([, a], [, b]) => b - a)
        .map(([id]) => id),
    [hearts.data]
  );
  const lookup = useLookup();
  const found = useQuery({
    // In one order, so what was only taken off and added again isn't asked for.
    queryKey: [...useKey(), 'favourite-titles', [...ids].sort()],
    meta: { cache: 'home' },
    queryFn: () => lookup(ids),
    enabled: !!ids.length,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
  });
  const items = React.useMemo(() => {
    const at = new Map(ids.map((id, i) => [id, i]));
    return sorted(
      (found.data ?? [])
        .filter((i) => at.has(i.Id!) && types.split(',').includes(i.Type ?? ''))
        .sort((a, b) => at.get(a.Id!)! - at.get(b.Id!)!),
      sort
    );
  }, [ids, found.data, types, sort.key, sort.descending]);
  return {
    items,
    loading: hearts.isPending || (!!ids.length && found.isPending),
    isError: hearts.isError || (!!ids.length && found.isError),
  };
}
