import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { BiShuffle } from 'react-icons/bi';
import { Button } from '@aiostreams/ui/button';
import { LuffyError } from '@aiostreams/ui/shared/luffy-error';
import { useSession } from '@/lib/jellyfin/session';
import { useWatched, useWatchlist } from '@/lib/jellyfin/watched-lists';
import {
  FAVOURITES,
  useChannelPages,
  useLiveTvShown,
  useNow,
  useSchedules,
} from '@/features/live-tv/live-tv';
import { useInView } from '@/hooks/use-in-view';
import { useSearchParam } from '@/hooks/use-search-param';
import { PageBody, PageHeader } from '@/components/shell/page';
import { PillTabs } from '@/components/pill-tabs';
import { MixedGrid } from '@/components/media/mixed-grid';
import { CardGrid } from '@/components/media/card-grid';
import { ChannelCard } from '@/features/live-tv/channel-card';
import { BATCH } from '@/features/live-tv/channel-list';
import { openRandom } from '@/components/media/random-pick';
import {
  SortPicker,
  useSortParam,
  type SortKey,
} from '@/components/media/sort-picker';

const KINDS = [
  {
    value: 'Movie,Series',
    get label() {
      return t`All`;
    },
  },
  {
    value: 'Movie',
    get label() {
      return t`Movies`;
    },
  },
  {
    value: 'Series',
    get label() {
      return t`Shows`;
    },
  },
];

/* eslint-disable-next-line lingui/no-unlocalized-strings -- Jellyfin's item type */
const CHANNELS = 'TvChannel';

/** Fork: what is watched to its end, and what isn't yet. */
const LISTS = [
  {
    value: 'watched',
    get label() {
      return t`Watched`;
    },
  },
  {
    value: 'watchlist',
    get label() {
      return t`Watchlist`;
    },
  },
];

const FAVOURITE_SORTS: SortKey[] = ['added', 'name', 'released', 'rating'];

export function FavouritesPage({
  kind,
  list,
}: {
  kind?: string;
  list?: string;
}) {
  const { client } = useSession();
  const live = useLiveTvShown();
  const watched = list !== 'watchlist';
  const kinds = live
    ? [...KINDS, { value: CHANNELS, label: t`Channels` }]
    : KINDS;
  const types = kinds.find((k) => k.value === kind)?.value ?? KINDS[0].value;
  const channels = types === CHANNELS;
  const [, setKind] = useSearchParam('kind');
  const [, setList] = useSearchParam('list');
  const [sort, setSort] = useSortParam(FAVOURITE_SORTS, 'added');
  const watchedList = useWatched(types, sort, watched && !channels);
  const watchlist = useWatchlist(types, sort, !watched && !channels);
  const { items, loading, isError } = watched ? watchedList : watchlist;

  return (
    <PageBody>
      <div className="space-y-6">
        <PageHeader
          title={<Trans>Favourites</Trans>}
          actions={
            !channels && (
              <>
                <SortPicker
                  keys={FAVOURITE_SORTS}
                  value={sort}
                  onChange={setSort}
                />
                {!!items.length && (
                  <Button
                    data-ui="random-pick"
                    size="sm"
                    intent="gray-subtle"
                    className="rounded-full"
                    leftIcon={<BiShuffle />}
                    onClick={() =>
                      openRandom({ kind: 'favourite', types, items })
                    }
                  >
                    <Trans>Random pick</Trans>
                  </Button>
                )}
              </>
            )
          }
        />
        {!channels && (
          <PillTabs
            name="list"
            options={LISTS.map((l) =>
              (l.value === 'watched') === watched && !loading && !isError
                ? { ...l, note: String(items.length) }
                : l
            )}
            value={watched ? 'watched' : 'watchlist'}
            onChange={(next) => setList(next === 'watched' ? undefined : next)}
          />
        )}
        <PillTabs
          name="kind"
          options={kinds}
          value={types}
          onChange={(next) =>
            setKind(next === KINDS[0].value ? undefined : next)
          }
        />
        {channels ? (
          <FavouriteChannels />
        ) : isError ? (
          <LuffyError title={t`Could not load your favourites`} />
        ) : (
          <>
            <div data-nav-start>
              <MixedGrid
                items={loading ? [] : items}
                client={client}
                loading={loading}
              />
            </div>
            {!loading && !items.length && (
              <p className="text-[--muted]">
                {watched ? (
                  <Trans>Nothing watched to the end yet.</Trans>
                ) : (
                  <Trans>
                    Nothing left to watch. Favourites you haven't finished show
                    up here.
                  </Trans>
                )}
              </p>
            )}
          </>
        )}
      </div>
    </PageBody>
  );
}

function FavouriteChannels() {
  const pages = useChannelPages(FAVOURITES);
  const channels = React.useMemo(
    () => pages.data?.pages.flatMap((p) => p.Items ?? []) ?? [],
    [pages.data]
  );
  const batches = React.useMemo(() => {
    const ids = channels.map((c) => c.Id!);
    return Array.from({ length: Math.ceil(ids.length / BATCH) }, (_, i) =>
      ids.slice(i * BATCH, (i + 1) * BATCH)
    );
  }, [channels]);
  const schedules = useSchedules(batches);
  const now = useNow();
  const sentinel = useInView<HTMLDivElement>(
    () => {
      if (pages.hasNextPage && !pages.isFetchingNextPage)
        void pages.fetchNextPage();
    },
    '800px',
    [channels.length]
  );
  if (pages.isError)
    return <LuffyError title={t`Could not load your favourites`} />;
  return (
    <>
      <div data-nav-start>
        <CardGrid shape="wide">
          {channels.map((channel) => (
            <ChannelCard
              key={channel.Id}
              channel={channel}
              programmes={schedules.get(channel.Id!)}
              now={now}
            />
          ))}
        </CardGrid>
      </div>
      {!pages.isLoading && !channels.length && (
        <p className="text-[--muted]">
          <Trans>No favourite channels yet.</Trans>
        </p>
      )}
      <div ref={sentinel} />
    </>
  );
}
