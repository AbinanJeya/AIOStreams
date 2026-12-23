import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { BiShuffle } from 'react-icons/bi';
import { Button } from '@aiostreams/ui/button';
import { LuffyError } from '@aiostreams/ui/shared/luffy-error';
import { settings, useSetting } from '@/lib/settings';
import { useSession } from '@/lib/jellyfin/session';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import { useFavouriteTitles } from '@/lib/jellyfin/hearts';
import {
  useWatched,
  useWatchlist,
  type Kind,
} from '@/lib/jellyfin/watched-lists';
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

const WATCHLIST_SORTS: SortKey[] = [
  'added',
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

export function WatchlistPage({ kind: param }: { kind?: string }) {
  const [sort, setSort] = useSortParam(WATCHLIST_SORTS, 'added');
  const kind = kindOf(param);
  return (
    <TitlesPage
      title={t`Watchlist`}
      error={t`Could not load your watchlist`}
      empty={t`Nothing to watch yet. Titles you add to your watchlist, or start watching, show up here.`}
      list={useWatchlist(kind, sort)}
      completion
      kind={kind}
      sorts={WATCHLIST_SORTS}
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
  error,
  empty,
  list: { items, loading, isError },
  kind,
  sorts,
  sort,
  setSort,
  rate,
  completion,
}: {
  title: string;
  error: string;
  empty: string;
  list: ReturnType<typeof useWatchlist>;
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
                    openRandom({
                      kind: 'favourite',
                      types: 'Movie,Series',
                      items,
                    })
                  }
                >
                  <Trans>Random pick</Trans>
                </Button>
              )}
            </>
          }
        />
        <div className="space-y-2">
          <PillTabs
            name="kind"
            options={KINDS.map(anime ? plain : counted)}
            value={anime ? 'anime' : kind}
            onChange={(next) => setKind(next === 'all' ? undefined : next)}
          />
          {anime && (
            <PillTabs
              name="anime-kind"
              options={ANIME_KINDS.map(counted)}
              value={kind}
              onChange={setKind}
            />
          )}
        </div>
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
