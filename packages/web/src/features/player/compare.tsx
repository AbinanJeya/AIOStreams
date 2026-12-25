// Fork only: the paused frame with an upscaler and without, on either side of a line to drag.
// Its labels are plain English: upstream's message catalogs don't have them.
/* eslint-disable lingui/no-unlocalized-strings */
import React from 'react';
import { LuCheck, LuMoveHorizontal } from 'react-icons/lu';
import { Button } from '@aiostreams/ui/button';
import { cn } from '@aiostreams/ui/core/styling';
import { LoadingSpinner } from '@aiostreams/ui/loading-spinner';
import { Modal } from '@aiostreams/ui/modal';
import { useComparison } from '@/lib/hosts/shell/upscalers';

/** Past this an AI model is being made ready, which takes minutes once for each video size. */
const LONG_WAIT_MS = 12_000;
const MAX_ZOOM = 4;
const KEY_STEP = 2;

const between = (low: number, value: number, high: number) =>
  Math.min(high, Math.max(low, value));

const PROBLEMS = {
  failed: "This one doesn't work with this video.",
  unchanged: 'This one leaves this video as it is.',
  large: 'This one is too heavy for 4K.',
};

const picture = 'pointer-events-none absolute inset-0 size-full object-contain';
// Below the window's own buttons.
const tag =
  'pointer-events-none absolute top-12 max-w-[45%] truncate rounded-full bg-black/70 px-3 py-1 text-sm font-semibold';

export function CompareUpscalers({ onClose }: { onClose(): void }) {
  const { choices, shown, original, answer, show, end } = useComparison();
  const [split, setSplit] = React.useState(50);
  const [zoom, setZoom] = React.useState({ by: 1, x: 50, y: 50 });
  const [long, setLong] = React.useState(false);
  const [dragging, setDragging] = React.useState(false);
  const stage = React.useRef<HTMLDivElement>(null);
  const label = choices.find((c) => c.id === shown)?.label ?? '';
  const waiting = !answer;
  React.useEffect(() => {
    setLong(false);
    if (!waiting) return;
    const timer = setTimeout(() => setLong(true), LONG_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting, shown]);

  const at = (e: { clientX: number; clientY: number }) => {
    const box = stage.current!.getBoundingClientRect();
    return {
      x: between(0, ((e.clientX - box.left) / box.width) * 100, 100),
      y: between(0, ((e.clientY - box.top) / box.height) * 100, 100),
    };
  };
  const close = (keep: string | null) => {
    end(keep);
    onClose();
  };
  const zoomed: React.CSSProperties = {
    transform: `scale(${zoom.by})`,
    transformOrigin: `${zoom.x}% ${zoom.y}%`,
  };

  return (
    <Modal
      open
      onOpenChange={(open) => !open && close(null)}
      title={<span className="sr-only">Compare upscalers</span>}
      headerClass="sr-only"
      hideCloseButton
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        stage.current
          ?.querySelector<HTMLElement>('[role=slider]')
          ?.focus({ preventScroll: true });
      }}
      contentClass="fixed inset-0 block h-dvh w-screen max-w-none rounded-none border-0 bg-black p-0 sm:rounded-none"
      data-ui="compare-upscalers"
    >
      <div
        ref={stage}
        className="absolute inset-0 cursor-ew-resize touch-none select-none overflow-hidden"
        onPointerDown={(e) => {
          if (e.button) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
          setSplit(at(e).x);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) setSplit(at(e).x);
        }}
        onLostPointerCapture={() => setDragging(false)}
        onWheel={(e) => {
          const point = at(e);
          setZoom((z) => {
            const by = between(1, z.by * (e.deltaY < 0 ? 1.25 : 0.8), MAX_ZOOM);
            // Zooming further keeps the spot it began on.
            return z.by > 1 ? { ...z, by } : { ...point, by };
          });
        }}
      >
        {original && (
          <img
            src={original}
            alt=""
            draggable={false}
            className={picture}
            style={zoomed}
          />
        )}
        {answer?.src && (
          <div
            className="absolute inset-0 overflow-hidden bg-black"
            style={{ clipPath: `inset(0 0 0 ${split}%)` }}
          >
            <img
              src={answer.src}
              alt=""
              draggable={false}
              className={picture}
              style={zoomed}
            />
          </div>
        )}
        <span className={cn(tag, 'left-5')}>Original</span>
        <span className={cn(tag, 'right-5')}>{label}</span>
        <div
          role="slider"
          tabIndex={0}
          aria-label="Original or upscaled"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(split)}
          onKeyDown={(e) => {
            const sign = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
            if (!sign) return;
            e.preventDefault();
            setSplit((s) => between(0, s + sign * KEY_STEP, 100));
          }}
          className="group absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_6px_rgb(0_0_0/0.8)] outline-none"
          style={{ left: `${split}%` }}
        >
          <span className="absolute left-1/2 top-1/2 flex size-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-black shadow-lg group-focus-visible:ring-4 group-focus-visible:ring-brand-500">
            <LuMoveHorizontal className="size-5" />
          </span>
        </div>
        {!answer?.src && (
          <div
            role="status"
            className="pointer-events-none absolute left-3/4 top-1/2 flex w-72 max-w-[45%] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-2 rounded-2xl bg-black/80 p-4 text-center text-sm"
          >
            {answer ? (
              PROBLEMS[answer.problem ?? 'failed']
            ) : (
              <>
                <LoadingSpinner containerClass="size-8" iconClass="me-0" />
                Preparing {label}…
                {long && (
                  <span className="text-gray-300">
                    The first time at this video size can take a few minutes.
                  </span>
                )}
              </>
            )}
          </div>
        )}
      </div>

      <div
        className={cn(
          'pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center gap-3 bg-gradient-to-t from-black/90 to-transparent px-5 pb-6 pt-16 transition-opacity [&_button]:pointer-events-auto',
          // Out of the picture's way.
          dragging && 'opacity-0'
        )}
      >
        <div
          role="group"
          aria-label="Upscaler"
          className="flex flex-wrap justify-center gap-2"
        >
          {choices.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={c.id === shown}
              disabled={c.large}
              onClick={() => c.id !== shown && show(c.id)}
              className={cn(
                'rounded-full px-4 py-1.5 text-sm font-semibold disabled:opacity-60',
                c.id === shown
                  ? 'bg-white text-black'
                  : 'bg-black/70 text-white hover:bg-black/90'
              )}
            >
              {c.label}
              {(c.large || c.slow) && (
                <span className="ms-2 font-normal text-red-400">
                  {c.large ? 'too heavy for 4K' : 'too slow for this video'}
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <Button
            intent="white"
            rounded
            leftIcon={<LuCheck />}
            disabled={!answer?.src}
            onClick={() => close(shown)}
          >
            Use This One
          </Button>
          <Button intent="gray-subtle" rounded onClick={() => close(null)}>
            Close
          </Button>
        </div>
        <p className="text-xs text-gray-400">
          Drag the line to compare. Scroll to zoom in.
        </p>
      </div>
    </Modal>
  );
}
