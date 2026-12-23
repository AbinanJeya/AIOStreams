import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { BiShuffle } from 'react-icons/bi';
import { Button } from '@aiostreams/ui/button';
import { LuffyError } from '@aiostreams/ui/shared/luffy-error';
import { settings, useSetting } from '@/lib/settings';
import { useSession } from '@/lib/jellyfin/session';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { useFavouriteTitles } from '@/lib/jellyfin/hearts';
import { useWatched, useWatchlist } from '@/lib/jellyfin/watched-lists';
import { useSearchParam } from '@/hooks/use-search-param';
import { openRating, PosterRating } from '@/app/item/_components/rating';
import { PageBody, PageHeader } from '@/components/shell/page';
import { PillTabs } from '@/components/pill-tabs';
import { MixedGrid } from '@/components/media/mixed-grid';
import { openRandom } from '@/components/media/random-pick';
import {
  SortPicker,
  useSortParam,
  type Sort,
  type SortKey,
} from '@/components/media/sort-picker';

/* Fork only. Watchlist, Watched and the user's own favourites. */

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

const ADDED_SORTS: SortKey[] = ['added', 'name', 'released', 'rating'];
const FAVOURITE_SORTS: SortKey[] = [
  'added',
  'mine',
  'name',
  'released',
  'rating',
];
const WATCHED_SORTS: SortKey[] = [
  'watched',
  'mine',
  'name',
  'released',
  'rating',
];

const RATE = {
  corner: (item: BaseItemDto) => <PosterRating item={item} />,
  open: openRating,
};

const typesOf = (kind?: string) =>
  KINDS.find((k) => k.value === kind)?.value ?? KINDS[0].value;

export function FavouritesPage({ kind }: { kind?: string }) {
  const [sort, setSort] = useSortParam(FAVOURITE_SORTS, 'added');
  const [limit] = useSetting(settings.interface.favouriteRating);
  const types = typesOf(kind);
  return (
    <TitlesPage
      title={t`Favourites`}
      error={t`Could not load your favourites`}
      empty={
        limit
          ? t`Nothing here yet. Press the heart on a movie or show, or rate it ${limit} or higher, to add it.`
          : t`Nothing here yet. Press the heart on a movie or show to add it.`
      }
      list={useFavouriteTitles(types, sort)}
      types={types}
      sorts={FAVOURITE_SORTS}
      sort={sort}
      setSort={setSort}
    />
  );
}

export function WatchlistPage({ kind }: { kind?: string }) {
  const [sort, setSort] = useSortParam(ADDED_SORTS, 'added');
  const types = typesOf(kind);
  return (
    <TitlesPage
      title={t`Watchlist`}
      error={t`Could not load your watchlist`}
      empty={t`Nothing to watch yet. Titles you add to your watchlist, or start watching, show up here.`}
      list={useWatchlist(types, sort)}
      types={types}
      sorts={ADDED_SORTS}
      sort={sort}
      setSort={setSort}
    />
  );
}

export function WatchedPage({ kind }: { kind?: string }) {
  const [sort, setSort] = useSortParam(WATCHED_SORTS, 'watched');
  const types = typesOf(kind);
  return (
    <TitlesPage
      title={t`Watched`}
      error={t`Could not load what you have watched`}
      empty={t`Nothing watched to the end yet.`}
      list={useWatched(types, sort)}
      types={types}
      sorts={WATCHED_SORTS}
      rate={RATE}
      sort={sort}
      setSort={setSort}
    />
  );
}

function TitlesPage({
  title,
  error,
  empty,
  list: { items, loading, isError },
  types,
  sorts,
  sort,
  setSort,
  rate,
}: {
  title: string;
  error: string;
  empty: string;
  list: ReturnType<typeof useWatchlist>;
  types: string;
  sorts: SortKey[];
  sort: Sort;
  setSort: (next: Sort) => void;
  /** Lets titles be rated here, in place of only showing their ratings. */
  rate?: typeof RATE;
}) {
  const { client } = useSession();
  const [, setKind] = useSearchParam('kind');
  return (
    <PageBody>
      <div className="space-y-6">
        <PageHeader
          title={title}
          actions={
            <>
              <SortPicker keys={sorts} value={sort} onChange={setSort} />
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
          }
        />
        <PillTabs
          name="kind"
          options={KINDS.map((k) => ({
            value: k.value,
            label: k.label,
            ...(k.value === types &&
              !loading &&
              !isError && { note: String(items.length) }),
          }))}
          value={types}
          onChange={(next) =>
            setKind(next === KINDS[0].value ? undefined : next)
          }
        />
        {isError ? (
          <LuffyError title={error} />
        ) : (
          <>
            <div data-nav-start>
              <MixedGrid
                items={loading ? [] : items}
                client={client}
                ratings={!rate}
                rate={rate}
                loading={loading}
              />
            </div>
            {!loading && !items.length && (
              <p className="text-[--muted]">{empty}</p>
            )}
          </>
        )}
      </div>
    </PageBody>
  );
}
