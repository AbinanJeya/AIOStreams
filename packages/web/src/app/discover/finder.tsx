// Fork only: Discover as a search by what a title is, in place of one catalog after another.
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { BiShuffle } from 'react-icons/bi';
import { LuBookmark, LuBookmarkCheck, LuX } from 'react-icons/lu';
import { Skeleton } from '@aiostreams/ui/skeleton';
import { LuffyError } from '@aiostreams/ui/shared/luffy-error';
import { BarButton, FilterChip, TABS_ROW } from '@/components/filter-bar';
import { MixedGrid } from '@/components/media/mixed-grid';
import { openRandom } from '@/components/media/random-pick';
import type { MenuSection } from '@/components/option-menu';
import { PillTabs } from '@/components/pill-tabs';
import { PageBody, PageHeader } from '@/components/shell/page';
import { TitlePicker } from '@/components/shell/title-picker';
import {
  ANIME,
  GENRES,
  findText,
  isWatched,
  lengthText,
  randomTitles,
  ratingText,
  readFind,
  sortChoices,
  useFound,
  writeFind,
  yearText,
  type Choice,
  type Find,
} from '@/features/finder';
import { useInView } from '@/hooks/use-in-view';
import { genreName } from '@/lib/format';
import { useSession } from '@/lib/jellyfin/session';
import { tagName } from '@/lib/languages';
import { usePageSearch } from '@/lib/page-shown';
import { navigate, to } from '@/lib/paths';
import { settings, useSetting } from '@/lib/settings';
import { toast } from '@/lib/toast';

const RATINGS = ['9', '8.5', '8', '7.5', '7', '6.5', '6', '5'];
const LENGTHS = {
  movie: ['-90', '-120', '120-', '150-', '180-'],
  series: ['-30', '-45', '45-', '60-'],
};
const FIRST_DECADE = 1950;
/** Years offered on their own, the latest first. */
const RECENT_YEARS = 15;

type Option = string | undefined;

const choices = (
  any: string,
  values: string[],
  text: (value: string) => string
): Choice[] => [
  { value: undefined, label: any },
  ...values.map((value) => ({ value, label: text(value) })),
];

function yearSections(): MenuSection<Option>[] {
  const now = new Date().getFullYear();
  const decades: string[] = [];
  for (let d = now - (now % 10); d >= FIRST_DECADE; d -= 10)
    decades.push(`${d}-${d + 9}`);
  const years = Array.from({ length: RECENT_YEARS }, (_, i) => String(now - i));
  return [
    {
      options: choices(
        t`Any year`,
        [...decades, `-${FIRST_DECADE - 1}`],
        yearText
      ),
    },
    {
      title: t`One year`,
      options: years.map((year) => ({ value: year, label: year })),
    },
  ];
}

/** Languages a person can read the name of, by name after the few with the most titles. */
const COMMON_LANGUAGES = 6;

function languageSections(codes: string[]): MenuSection<Option>[] {
  const named = codes.flatMap((value) => {
    const label = tagName(value);
    return label ? [{ value, label }] : [];
  });
  return [
    {
      options: [
        { value: undefined, label: t`Any language` },
        ...named.slice(0, COMMON_LANGUAGES),
        ...named
          .slice(COMMON_LANGUAGES)
          .sort((a, b) => a.label.localeCompare(b.label)),
      ],
    },
  ];
}

const FIND = 'find:';

/** What Discover's title opens: this page, the searches saved on it, and the server's catalogs. */
export function discoverSections(
  finds: string[],
  catalogs: MenuSection<string>[]
): MenuSection<string>[] {
  return [
    { options: [{ value: FIND, label: t`Discover` }] },
    ...(finds.length
      ? [
          {
            title: t`Saved searches`,
            options: finds.map((find) => ({
              value: `${FIND}${find}`,
              label: findText(readFind(find)),
            })),
          },
        ]
      : []),
    ...catalogs.map((section) => ({
      ...section,
      title: section.title ?? t`Catalogs`,
    })),
  ];
}

/** Whether the entry picked was one of this page's own, which is then open. */
export function openFind(value: string): boolean {
  if (!value.startsWith(FIND)) return false;
  navigate(to.find(value.slice(FIND.length)));
  return true;
}

export function FinderPage({
  languages,
  catalogs,
}: {
  languages: string[];
  catalogs: MenuSection<string>[];
}) {
  const { client, user } = useSession();
  const search = usePageSearch();
  const find = React.useMemo(() => readFind(search), [search]);
  const found = useFound(find);
  const [finds, setFinds] = useSetting(settings.interface.finds);
  const [picking, setPicking] = React.useState(false);

  const asked = writeFind(find);
  const saved = finds.includes(asked);
  const anime = find.genre === ANIME;
  const set = (change: Find) =>
    navigate(to.find(writeFind({ ...find, ...change })), {
      replace: true,
      keepScroll: true,
    });

  const pages = found.data?.pages;
  const total = pages?.at(-1)?.total;
  const items = React.useMemo(() => {
    const all = pages?.flatMap((p) => p.Items) ?? [];
    const seen = new Set<string>();
    return all.filter((item) => {
      if (!item.Id || seen.has(item.Id)) return false;
      seen.add(item.Id);
      return !!find.watched || !isWatched(item);
    });
  }, [pages, find.watched]);

  // By pages rather than titles, as every title of a page may have been watched.
  const sentinel = useInView<HTMLDivElement>(
    () => {
      if (found.hasNextPage && !found.isFetchingNextPage)
        void found.fetchNextPage();
    },
    '1200px',
    [pages?.length, found.isFetchingNextPage, asked]
  );

  const surprise = async () => {
    setPicking(true);
    try {
      const some = await randomTitles(client, user.Id, find, total ?? 0);
      if (some.length)
        openRandom({
          kind: 'favourite',
          types: find.type ? 'Series' : 'Movie',
          items: some,
        });
      else toast.info(t`Nothing here you haven't watched.`);
    } catch {
      toast.error(t`Could not pick a title`);
    } finally {
      setPicking(false);
    }
  };

  const kind = find.type ?? 'movie';
  const searching = found.isLoading || (!items.length && found.hasNextPage);

  return (
    <PageBody>
      <div className="space-y-6">
        <PageHeader
          title={
            finds.length || catalogs.length ? (
              <TitlePicker
                title={t`Discover`}
                label={t`Discover`}
                sections={discoverSections(finds, catalogs)}
                value={saved ? `${FIND}${asked}` : FIND}
                onChange={(value) =>
                  openFind(value) || navigate(to.discover(value))
                }
              />
            ) : (
              t`Discover`
            )
          }
          beside={
            total != null && (
              <span data-ui="discover-count" className="text-[--muted]">
                {plural(total, { one: '# title', other: '# titles' })}
              </span>
            )
          }
          bar={
            <>
              <PillTabs
                pick="press"
                name="kind"
                options={[
                  { value: 'movie', label: t`Movies` },
                  { value: 'series', label: t`Shows` },
                ]}
                value={kind}
                onChange={(next) =>
                  next !== kind &&
                  set({
                    type: next === 'series' ? next : undefined,
                    length: undefined,
                  })
                }
                className={TABS_ROW}
              />
              <Filter
                name="genre"
                label={t`Genre`}
                sections={[
                  {
                    options: choices(
                      t`Any genre`,
                      [ANIME, ...GENRES],
                      genreName
                    ),
                  },
                ]}
                value={find.genre}
                onChange={(genre) =>
                  set({
                    genre,
                    ...(genre === ANIME && { language: undefined }),
                  })
                }
              />
              {!anime && !!languages.length && (
                <Filter
                  name="language"
                  label={t`Language`}
                  sections={languageSections(languages)}
                  value={find.language}
                  onChange={(language) => set({ language })}
                />
              )}
              <Filter
                name="year"
                label={t`Year`}
                sections={yearSections()}
                value={find.year}
                onChange={(year) => set({ year })}
              />
              <Filter
                name="rating"
                label={t`IMDb rating`}
                sections={[
                  { options: choices(t`Any rating`, RATINGS, ratingText) },
                ]}
                value={find.rating}
                onChange={(rating) => set({ rating })}
              />
              <Filter
                name="length"
                label={t`Length`}
                sections={[
                  {
                    options: choices(t`Any length`, LENGTHS[kind], lengthText),
                  },
                ]}
                value={find.length}
                onChange={(length) => set({ length })}
              />
              <Filter
                name="sort"
                label={t`Sort by`}
                sections={[{ options: sortChoices() }]}
                value={find.sort}
                onChange={(sort) => set({ sort })}
              />
              <PillTabs
                pick="press"
                name="filter"
                options={[
                  { value: undefined, label: t`Unwatched` },
                  { value: 'all' as const, label: t`All` },
                ]}
                value={find.watched}
                onChange={(watched) => set({ watched })}
              />
              <BarButton
                data-name="random-pick"
                icon={<BiShuffle />}
                disabled={picking || !total}
                onClick={() => void surprise()}
              >
                <Trans>Surprise me</Trans>
              </BarButton>
              {!!asked && (
                <>
                  <BarButton
                    data-name="save-search"
                    aria-pressed={saved}
                    icon={saved ? <LuBookmarkCheck /> : <LuBookmark />}
                    onClick={() =>
                      setFinds(
                        saved
                          ? finds.filter((f) => f !== asked)
                          : [...finds, asked]
                      )
                    }
                  >
                    {saved ? <Trans>Saved</Trans> : <Trans>Save</Trans>}
                  </BarButton>
                  <BarButton
                    data-name="clear"
                    icon={<LuX />}
                    onClick={(e) => {
                      // It goes away, and a TV's keys need somewhere to go on from.
                      e.currentTarget.parentElement
                        ?.querySelector<HTMLElement>('[data-ui=filter-chip]')
                        ?.focus({ preventScroll: true });
                      navigate(to.find(''), { replace: true });
                    }}
                  >
                    <Trans>Clear</Trans>
                  </BarButton>
                </>
              )}
            </>
          }
        />
        {found.isError && !pages ? (
          <LuffyError title={t`Could not load these titles`} />
        ) : (
          <>
            <div data-nav-start>
              <MixedGrid items={items} client={client} loading={searching} />
            </div>
            {!searching && !items.length && (
              <p className="text-[--muted]">
                {total ? (
                  <Trans>You have watched everything here.</Trans>
                ) : (
                  <Trans>Nothing fits. Try fewer filters.</Trans>
                )}
              </p>
            )}
          </>
        )}
        {!searching && found.isFetchingNextPage && (
          <Skeleton className="h-40 w-full rounded-xl" />
        )}
        <div ref={sentinel} />
      </div>
    </PageBody>
  );
}

/** A filter that is set stands out from those that aren't. */
function Filter(
  props: Omit<React.ComponentProps<typeof FilterChip<Option>>, 'bare'>
) {
  return (
    <FilterChip
      {...props}
      bare
      className={
        props.value === undefined
          ? undefined
          : 'bg-white/[0.2] hover:bg-white/[0.26]'
      }
    />
  );
}
