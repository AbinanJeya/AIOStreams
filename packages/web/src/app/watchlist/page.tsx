import React from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { BiShuffle } from 'react-icons/bi';
import { LuffyError } from '@aiostreams/ui/shared/luffy-error';
import { settings, useSetting } from '@/lib/settings';
import { useSession } from '@/lib/jellyfin/session';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { useFavouriteTitles } from '@/lib/jellyfin/hearts';
import {
  useWatched,
  useWatchlist,
  type Kind,
  type Rewatches,
} from '@/lib/jellyfin/watched-lists';
import { useSearchParam } from '@/hooks/use-search-param';
import { openRating, PosterRating } from '@/app/item/_components/rating';
import { PageBody, PageHeader } from '@/components/shell/page';
import { BarButton } from '@/components/filter-bar';
import { PillTabs } from '@/components/pill-tabs';
import { MixedGrid } from '@/components/media/mixed-grid';
import { openRandom } from '@/components/media/random-pick';
import {
  SortPicker,
  useSortParam,
  type Sort,
  type SortKey,
} from '@/components/media/sort-picker';

/* Fork only. Watchlist with Watching, Watched and the user's own favourites. */

interface KindTab {
  value: Kind;
  readonly label: string;
}

const KINDS: KindTab[] = [
  {
    value: 'all',
    get label() {
      return t`All`;
    },
  },
  {
    value: 'movies',
    get label() {
      return t`Movies`;
    },
  },
  {
    value: 'shows',
    get label() {
      return t`Shows`;
    },
  },
  {
    value: 'anime',
    get label() {
      return t`Anime`;
    },
  },
];

/** Under the Anime tab. */
const ANIME_KINDS: KindTab[] = [
  {
    value: 'anime',
    get label() {
      return t`All`;
    },
  },
  {
    value: 'anime-films',
    get label() {
      return t`Films`;
    },
  },
  {
    value: 'anime-series',
    get label() {
      return t`Series`;
    },
  },
];

const WATCHLIST_SORTS: SortKey[] = ['added', 'name', 'released', 'rating'];
const WATCHING_SORTS: SortKey[] = [
  'watched',
  'progress',
  'name',
  'released',
  'rating',
];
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

const kindOf = (kind?: string): Kind =>
  [...KINDS, ...ANIME_KINDS].find((k) => k.value === kind)?.value ?? 'all';

export function FavouritesPage({ kind: param }: { kind?: string }) {
  const [sort, setSort] = useSortParam(FAVOURITE_SORTS, 'added');
  const [limit] = useSetting(settings.interface.favouriteRating);
  const kind = kindOf(param);
  return (
    <TitlesPage
      title={t`Favourites`}
      error={t`Could not load your favourites`}
      empty={
        limit
          ? t`Nothing here yet. Press the heart on a movie or show, or rate it ${limit} or higher, to add it.`
          : t`Nothing here yet. Press the heart on a movie or show to add it.`
      }
      list={useFavouriteTitles(kind, sort)}
      kind={kind}
      sorts={FAVOURITE_SORTS}
      sort={sort}
      setSort={setSort}
    />
  );
}

const WATCHING = 'watching';

/** What was added and, once started, what is being watched, each title in one of them. */
export function WatchlistPage({
  kind: param,
  list,
}: {
  kind?: string;
  list?: string;
}) {
  const [, setList] = useSearchParam('list');
  const watching = list === WATCHING;
  const sorts = watching ? WATCHING_SORTS : WATCHLIST_SORTS;
  const [sort, setSort] = useSortParam(sorts, watching ? 'watched' : 'added');
  const kind = kindOf(param);
  return (
    <TitlesPage
      title={watching ? t`Watching` : t`Watchlist`}
      lists={
        <PillTabs
          pick="press"
          name="list"
          options={[
            { value: false, label: t`Watchlist` },
            { value: true, label: t`Watching` },
          ]}
          value={watching}
          onChange={(next) => setList(next ? WATCHING : undefined)}
        />
      }
      error={t`Could not load your watchlist`}
      empty={
        watching
          ? t`Nothing started yet. Movies and shows you start move here from your watchlist, until you finish them.`
          : t`Nothing to watch yet. Titles you add to your watchlist show up here until you start them.`
      }
      list={useWatchlist(watching, kind, sort)}
      completion={watching}
      kind={kind}
      sorts={sorts}
      sort={sort}
      setSort={setSort}
    />
  );
}

export function WatchedPage({ kind: param }: { kind?: string }) {
  const [sort, setSort] = useSortParam(WATCHED_SORTS, 'watched');
  const kind = kindOf(param);
  return (
    <TitlesPage
      title={t`Watched`}
      error={t`Could not load what you have watched`}
      empty={t`Nothing watched to the end yet.`}
      list={useWatched(kind, sort)}
      kind={kind}
      sorts={WATCHED_SORTS}
      rate={RATE}
      sort={sort}
      setSort={setSort}
    />
  );
}

function TitlesPage({
  title,
  lists,
  error,
  empty,
  list: { items, rewatches, loading, isError },
  kind,
  sorts,
  sort,
  setSort,
  rate,
  completion,
}: {
  title: string;
  /** Picks between lists that share a page. */
  lists?: React.ReactNode;
  error: string;
  empty: string;
  list: Omit<ReturnType<typeof useWatchlist>, 'rewatches'> & {
    rewatches?: Rewatches;
  };
  kind: Kind;
  sorts: SortKey[];
  sort: Sort;
  setSort: (next: Sort) => void;
  /** Lets titles be rated here, in place of only showing their ratings. */
  rate?: typeof RATE;
  completion?: boolean;
}) {
  const { client } = useSession();
  const [, setKind] = useSearchParam('kind');
  const anime = ANIME_KINDS.some((k) => k.value === kind);
  const plain = ({ value, label }: KindTab) => ({ value, label });
  const counted = (tab: KindTab) => ({
    ...plain(tab),
    ...(tab.value === kind &&
      !loading &&
      !isError && { note: String(items.length) }),
  });
  return (
    <PageBody>
      <div className="space-y-6">
        <PageHeader
          title={title}
          bar={
            <>
              {lists}
              <PillTabs
                pick="press"
                name="kind"
                options={KINDS.map(anime ? plain : counted)}
                value={anime ? 'anime' : kind}
                onChange={(next) => setKind(next === 'all' ? undefined : next)}
              />
              <SortPicker keys={sorts} value={sort} onChange={setSort} />
              {!!items.length && (
                <BarButton
                  data-name="random-pick"
                  icon={<BiShuffle />}
                  onClick={() =>
                    openRandom({
                      kind: 'favourite',
                      types: 'Movie,Series',
                      items,
                    })
                  }
                >
                  <Trans>Random pick</Trans>
                </BarButton>
              )}
            </>
          }
        />
        {anime && (
          <PillTabs
            pick="press"
            name="anime-kind"
            options={ANIME_KINDS.map(counted)}
            value={kind}
            onChange={setKind}
          />
        )}
        {isError ? (
          <LuffyError title={error} />
        ) : (
          <>
            <div data-nav-start>
              <MixedGrid
                items={loading ? [] : items}
                client={client}
                ratings={!rate}
                completion={completion}
                rewatches={rewatches}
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
