import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { BiSolidStar, BiSolidStarHalf, BiStar } from 'react-icons/bi';
import { Button, IconButton } from '@aiostreams/ui/button';
import { Popover } from '@aiostreams/ui/popover';
import { Tooltip } from '@aiostreams/ui/tooltip';
import { pageRtl } from '@/lib/direction';
import { offersHeart, useNoteRating } from '@/lib/jellyfin/hearts';
import { useSetRating } from '@/lib/jellyfin/watch-state';
import type { BaseItemDto } from '@/lib/jellyfin/types';

const STARS = 10;
const STEP = 0.5;

function formatRating(value: number): string {
  return String(Number(value.toFixed(1)));
}

function Star({ fill }: { fill: number }) {
  if (fill >= 1) return <BiSolidStar className="text-brand-500" />;
  if (fill >= STEP)
    return <BiSolidStarHalf className="text-brand-500 rtl:-scale-x-100" />;
  return <BiStar className="text-white/30" />;
}

/** Fork: how to open the picker of each poster on screen, by its title's id. */
const openers = new Map<string, () => void>();

/** Opens a poster's picker from its menu, once the menu has given focus back. */
export const openRating = (itemId: string) =>
  window.setTimeout(() => openers.get(itemId)?.(), 50);

/**
 * Fork: the picker in a poster's corner. Keys and remotes pass over it, so each
 * poster stays one step, and open it from the poster's menu.
 */
export function PosterRating({ item }: { item: BaseItemDto }) {
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    // The picker's events reach the card too, which would open its menu or preview.
    <span
      className="absolute start-2 top-2 z-[2] inline-flex"
      onPointerDown={stop}
      onPointerMove={stop}
      onContextMenu={stop}
      onFocus={stop}
    >
      <RatingButton item={item} poster />
    </span>
  );
}

/** Ten stars in half steps, on the 0 to 10 scale Jellyfin keeps. */
export const RatingButton = React.memo(function RatingButton({
  item,
  label = t`Rate`,
  inline,
  poster,
}: {
  item: BaseItemDto;
  label?: string;
  inline?: boolean;
  poster?: boolean;
}) {
  const setRating = useSetRating();
  const [open, setOpen] = React.useState(false);
  const [draft, setDraft] = React.useState<number | null>(null);
  // On a poster, what was just picked shows while the lists are read again.
  const rating =
    (poster && setRating.isPending
      ? setRating.variables.rating
      : item.UserData?.Rating) ?? null;
  const slider = React.useRef<HTMLDivElement>(null);
  const corner = React.useRef<HTMLButtonElement>(null);
  const itemId = item.Id!;
  React.useEffect(() => {
    if (!poster) return;
    const opener = () => setOpen(true);
    openers.set(itemId, opener);
    return () => {
      if (openers.get(itemId) === opener) openers.delete(itemId);
    };
  }, [poster, itemId]);
  const shown = draft ?? rating ?? 0;

  const noteRating = useNoteRating(item.Id!, rating);
  const choose = (value: number | null) => {
    setRating.mutate(
      { itemId: item.Id!, rating: value },
      { onSuccess: () => offersHeart(item.Type) && noteRating(value) }
    );
    setDraft(null);
    setOpen(false);
  };
  const valueAt = (e: React.PointerEvent | React.MouseEvent, star: number) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const into = pageRtl() ? rect.right - e.clientX : e.clientX - rect.left;
    return star + (into < rect.width / 2 ? STEP : 1);
  };
  const onKey = (e: React.KeyboardEvent) => {
    // The stars fill from the right, right to left.
    const [more, less] = pageRtl()
      ? ['ArrowLeft', 'ArrowRight']
      : ['ArrowRight', 'ArrowLeft'];
    const step =
      e.key === more || e.key === 'ArrowUp'
        ? STEP
        : e.key === less || e.key === 'ArrowDown'
          ? -STEP
          : 0;
    if (step) {
      e.preventDefault();
      setDraft(Math.min(STARS, Math.max(STEP, shown + step)));
    } else if ((e.key === 'Enter' || e.key === ' ') && draft != null) {
      e.preventDefault();
      choose(draft);
    }
  };

  const picker = (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setDraft(null);
      }}
      align="start"
      data-ui="rating-picker"
      {...(poster && {
        onOpenAutoFocus: (e: Event) => {
          e.preventDefault();
          slider.current?.focus({ preventScroll: true });
        },
        // Back to the poster, as keys can't move on from its corner.
        onCloseAutoFocus: (e: Event) => {
          e.preventDefault();
          corner.current
            ?.closest('[data-ui=poster-cell]')
            ?.querySelector('a')
            ?.focus({ preventScroll: true });
        },
      })}
      className="w-auto rounded-xl bg-[--paper] p-3"
      trigger={
        poster ? (
          <button
            ref={corner}
            type="button"
            tabIndex={-1}
            data-ui="own-rating"
            data-active={rating != null || undefined}
            aria-label={rating != null ? t`Your rating` : label}
            className="flex h-7 items-center gap-1 rounded-full bg-black/70 px-2.5 text-xs font-semibold text-white shadow transition-colors hover:bg-black"
          >
            {rating != null ? (
              <BiSolidStar className="text-brand-500" />
            ) : (
              <BiStar />
            )}
            {rating != null ? formatRating(rating) : label}
          </button>
        ) : inline ? (
          <button
            type="button"
            data-ui="inline-rating"
            data-active={rating != null || undefined}
            className="inline-flex items-center gap-1 transition-colors hover:text-white data-[active]:text-white"
          >
            {rating != null ? (
              <BiSolidStar className="text-brand-500" />
            ) : (
              <BiStar />
            )}
            {rating != null ? formatRating(rating) : label}
          </button>
        ) : rating != null ? (
          <Button
            data-ui="item-action"
            data-name="rating"
            data-active
            intent="primary-subtle"
            className="rounded-full px-3"
            leftIcon={<BiSolidStar className="text-lg" />}
            loading={setRating.isPending}
          >
            {formatRating(rating)}
          </Button>
        ) : (
          <IconButton
            data-ui="item-action"
            data-name="rating"
            intent="gray-subtle"
            className="rounded-full"
            icon={<BiStar />}
            aria-label={label}
            loading={setRating.isPending}
          />
        )
      }
    >
      <div className="space-y-3">
        <p className="text-sm font-semibold">
          {draft != null || rating != null
            ? `${formatRating(shown)} / 10`
            : t`Your rating`}
        </p>
        <div
          ref={slider}
          role="slider"
          tabIndex={0}
          aria-label={t`Your rating`}
          aria-valuemin={0}
          aria-valuemax={STARS}
          aria-valuenow={shown}
          className="flex rounded-md text-2xl"
          onKeyDown={onKey}
          onPointerLeave={() => setDraft(null)}
        >
          {Array.from({ length: STARS }, (_, star) => (
            <button
              key={star}
              type="button"
              tabIndex={-1}
              aria-hidden
              className="p-0.5"
              onPointerMove={(e) => setDraft(valueAt(e, star))}
              onClick={(e) => choose(valueAt(e, star))}
            >
              <Star fill={shown - star} />
            </button>
          ))}
        </div>
        {rating != null && (
          <Button
            size="sm"
            intent="gray-subtle"
            className="w-full rounded-full"
            onClick={() => choose(null)}
          >
            <Trans>Clear rating</Trans>
          </Button>
        )}
      </div>
    </Popover>
  );
  if (inline || poster) return picker;
  return (
    // Popover hands a trigger's props to its content, so the tooltip gets a span.
    <Tooltip trigger={<span className="inline-flex">{picker}</span>}>
      {rating != null ? t`Your rating` : label}
    </Tooltip>
  );
});
