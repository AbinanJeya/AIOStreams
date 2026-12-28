import React from 'react';
import { Skeleton } from '@aiostreams/ui/skeleton';
import type { JellyfinClient } from '@/lib/jellyfin/client';
import { cardImages, cardShape, animatedPosterOf } from '@/lib/artwork/urls';
import { completionOf, itemSubtitle, progressOf } from '@/lib/format';
import { href, itemPath } from '@/lib/paths';
import type { BaseItemDto } from '@/lib/jellyfin/types';
import type { Rewatches } from '@/lib/jellyfin/watched-lists';
import { PosterCard } from './cards';
import { ItemMenu } from './item-menu';
import { CardPreviewHost } from './card-preview';
import { CardGrid } from './card-grid';
import { fadeIn } from './fade-in';
import { NearCell } from './near-cell';

const FIRST_DRAWN = 30;

/** Cards in the shape their art was made for; collections may be landscape. */
export function MixedGrid({
  items,
  client,
  loading,
  ratings,
  completion,
  rewatches,
  rate,
}: {
  items: BaseItemDto[];
  client: JellyfinClient;
  loading?: boolean;
  /** Fork: shows the user's own ratings. */
  ratings?: boolean;
  /** Fork: says how much of each started show was watched. */
  completion?: boolean;
  /** Fork: how often those being watched again were watched before. */
  rewatches?: Rewatches;
  /** Fork: rates a title from its poster's corner, and from its menu. */
  rate?: {
    corner: (item: BaseItemDto) => React.ReactNode;
    open: (itemId: string) => void;
  };
}) {
  const height = React.useRef(0);
  const landscape =
    items.length > 0 &&
    items.filter((i) => cardShape(i) === 'landscape').length > items.length / 2;
  return (
    <CardPreviewHost tvOnly={!!rate}>
      <CardGrid shape={landscape ? 'wide' : 'poster'}>
        {loading &&
          Array.from({ length: 12 }, (_, i) => (
            <Skeleton
              key={i}
              className="aspect-[2/3] h-auto w-full rounded-lg"
            />
          ))}
        {items.map((child, i) => (
          <NearCell
            key={child.Id}
            first={i < FIRST_DRAWN}
            height={height}
            estimate={landscape ? 'aspect-video' : 'aspect-[2/3]'}
            {...fadeIn(i)}
          >
            <ItemMenu
              item={child}
              onRate={rate && (() => rate.open(child.Id!))}
            >
              <div data-ui="poster-cell" className="relative">
                <PosterCard
                  href={href(itemPath(child))}
                  shape={landscape ? 'landscape' : cardShape(child)}
                  image={(width) =>
                    cardImages(
                      client,
                      child,
                      landscape ? 'landscape' : cardShape(child),
                      { maxWidth: width }
                    )
                  }
                  animated={animatedPosterOf(child)}
                  title={child.Name ?? ''}
                  subtitle={itemSubtitle(child)}
                  itemType={child.Type}
                  // The mark would lie under the rating, where all are watched.
                  watched={!rate && child.UserData?.Played}
                  favourite={child.UserData?.IsFavorite}
                  unwatched={child.UserData?.UnplayedItemCount ?? undefined}
                  progress={progressOf(child)}
                  completion={
                    completion
                      ? completionOf(child, rewatches?.get(child.Id!))
                      : undefined
                  }
                  rating={ratings ? child.UserData?.Rating : undefined}
                />
                {rate?.corner(child)}
              </div>
            </ItemMenu>
          </NearCell>
        ))}
      </CardGrid>
    </CardPreviewHost>
  );
}
