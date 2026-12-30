import React from 'react';
import { LoadingSpinner } from '@aiostreams/ui/loading-spinner';
import {
  ALL,
  lastCategory,
  useChannelGroups,
  useEventsAhead,
} from '../live-tv';
import { openedAt, placeOf, useCategories } from '../categories';
import { BoxChannels } from './channels';
import { BoxMenu } from './menu';

export { useBoxLook } from './look';

/** Fork only. Live TV's page as a set-top box has it: the menu, or a group's channels. */
export function LiveBox({
  group: asked,
  find,
}: {
  group?: string;
  find: string;
}) {
  const { groups, isLoading } = useChannelGroups();
  const categories = useCategories(groups);
  useEventsAhead(categories?.sources);
  // One the server no longer has shows all channels instead.
  const group =
    !asked ||
    isLoading ||
    groups.some((g) => g.id === asked) ||
    categories?.find(asked)
      ? asked
      : ALL;
  const title = React.useMemo(() => {
    if (find) return [`“${find}”`];
    if (!group) return [];
    // None where it was opened from the first card, whose groups are of no category.
    const from = lastCategory();
    const opened =
      categories && from
        ? openedAt(categories, placeOf(categories, group, from))
        : [];
    const above = opened.filter((e) => e.inside);
    // Without its country where what holds it says it.
    const name =
      above.at(-1)?.inside?.find((e) => e.id === group)?.name ??
      groups.find((g) => g.id === group)?.name ??
      categories?.find(group)?.title ??
      '';
    return [...above.map((e) => e.name), name];
  }, [group, find, groups, categories]);
  if (!group && !find)
    return isLoading ? (
      <div className="flex h-dvh items-center justify-center">
        <LoadingSpinner />
      </div>
    ) : (
      <BoxMenu groups={groups} categories={categories} />
    );
  return (
    <BoxChannels
      group={group ?? ''}
      find={find}
      title={title}
      sources={categories?.sources}
    />
  );
}
