import { t } from '@lingui/core/macro';
import React from 'react';
import { flushSync } from 'react-dom';
import { LuChevronLeft, LuChevronRight, LuPin } from 'react-icons/lu';
import { cn } from '@aiostreams/ui/core/styling';
import { focusOn, move, pressAndHold, runAction } from '@/lib/input';
import { settings, useSetting } from '@/lib/settings';
import { toast } from '@/lib/toast';
import {
  openedAt,
  placeText,
  type Categories,
  type Entry,
  type Place,
} from '@/features/live-tv/categories';

/** Fork only: Live TV's first two columns, the categories and what is in one. */

const ROW = 48;
/** Rows drawn past each edge. */
const OVERSCAN = 8;
const EDGE_ROWS = 2;

interface Row {
  id: string;
  name: string;
  /** Goes back out of what the rows below are in. */
  back?: boolean;
  /** Has rows of its own. */
  opens?: boolean;
  pinned?: boolean;
}

function NameList({
  name,
  label,
  rows,
  current,
  start,
  onActive,
  onPick,
  onHold,
  onLeft,
  onRight,
  onUp,
  className,
}: {
  name: string;
  label: string;
  rows: Row[];
  /** What the next column shows. */
  current?: string;
  /** The row the keys are put on, when it changes. */
  start: number;
  onActive?(id: string): void;
  onPick(id: string): void;
  onHold(id: string): void;
  onLeft(): void;
  onRight(id: string): void;
  onUp(): void;
  className?: string;
}) {
  const scroller = React.useRef<HTMLDivElement>(null);
  const [view, setView] = React.useState({ top: 0, height: 0 });
  const [active, setActive] = React.useState(start);
  const [from, setFrom] = React.useState({ rows, start });
  if (from.rows !== rows || from.start !== start) {
    setFrom({ rows, start });
    setActive(start);
  }
  React.useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () =>
      setView((last) =>
        last.top === el.scrollTop && last.height === el.clientHeight
          ? last
          : { top: el.scrollTop, height: el.clientHeight }
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', measure);
    };
  }, []);
  React.useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !el.clientHeight) return;
    const top = active * ROW;
    const margin = EDGE_ROWS * ROW;
    if (top - margin < el.scrollTop) el.scrollTop = Math.max(0, top - margin);
    else if (top + ROW + margin > el.scrollTop + el.clientHeight)
      el.scrollTop = top + ROW + margin - el.clientHeight;
  }, [active, rows]);

  const go = (index: number) => {
    setActive(index);
    onActive?.(rows[index].id);
  };
  const jump = (to: number) => go(Math.max(0, Math.min(rows.length - 1, to)));
  const held = React.useRef<((drop?: boolean) => void) | null>(null);
  const drop = () => {
    held.current?.(true);
    held.current = null;
  };
  React.useEffect(() => drop, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || !rows[active]) return;
    const { id } = rows[active];
    const page = Math.max(1, Math.floor(view.height / ROW) - 1);
    switch (e.key) {
      case 'ArrowDown': {
        const next = active + 1;
        if (rows[next]) go(next);
        break;
      }
      case 'ArrowUp': {
        const next = active - 1;
        if (rows[next]) go(next);
        else onUp();
        break;
      }
      case 'ArrowLeft':
        onLeft();
        break;
      case 'ArrowRight':
        onRight(id);
        break;
      case 'PageDown':
        jump(active + page);
        break;
      case 'PageUp':
        jump(active - page);
        break;
      case 'Home':
        jump(0);
        break;
      case 'End':
        jump(rows.length - 1);
        break;
      case 'Enter':
      case ' ':
        // One the app sends in a key's place has no release to wait for.
        if (!e.nativeEvent.isTrusted) onPick(id);
        // eslint-disable-next-line lingui/no-unlocalized-strings -- a key
        else held.current ??= pressAndHold('Enter', () => onPick(id));
        break;
      case 'Escape':
        runAction('back');
        break;
      default:
        return;
    }
    e.preventDefault();
  };
  const onKeyUp = (e: React.KeyboardEvent) => {
    if ((e.key !== 'Enter' && e.key !== ' ') || !held.current) return;
    const release = held.current;
    held.current = null;
    release();
  };
  const rowAt = (target: EventTarget) => {
    const at = (target as Element).closest<HTMLElement>('[data-index]');
    return at ? Number(at.dataset.index) : -1;
  };

  const first = Math.max(0, Math.floor(view.top / ROW) - OVERSCAN);
  const last = Math.min(
    rows.length - 1,
    Math.ceil((view.top + view.height) / ROW) + OVERSCAN
  );
  return (
    <div
      ref={scroller}
      data-ui="live-column"
      data-name={name}
      role="listbox"
      tabIndex={0}
      data-focus="own"
      aria-label={label}
      aria-activedescendant={
        rows[active] ? `${name}-${rows[active].id}` : undefined
      }
      className={cn(
        'relative overflow-y-auto overscroll-contain [scrollbar-width:none]',
        className
      )}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={drop}
      onClick={(e) => {
        const index = rowAt(e.target);
        if (index < 0) return;
        go(index);
        onPick(rows[index].id);
      }}
      onContextMenu={(e) => {
        const pointed = rowAt(e.target);
        const row = rows[pointed < 0 ? active : pointed];
        if (!row) return;
        e.preventDefault();
        onHold(row.id);
      }}
    >
      <div className="relative" style={{ height: rows.length * ROW }}>
        {rows.slice(first, last + 1).map((row, i) => {
          const index = first + i;
          return (
            <div
              key={row.id}
              id={`${name}-${row.id}`}
              role="option"
              aria-selected={row.id === current}
              data-index={index}
              data-active={index === active || undefined}
              data-current={row.id === current || undefined}
              className="absolute inset-x-0 cursor-pointer p-[5px]"
              style={{ top: index * ROW, height: ROW }}
            >
              <div
                data-focus-frame={index === active || undefined}
                className={cn(
                  'flex h-full items-center gap-2 rounded-xl px-2.5 text-sm',
                  row.id === current
                    ? 'bg-white/10 font-semibold text-white'
                    : 'text-gray-300 hover:bg-white/5'
                )}
              >
                {row.back && (
                  <LuChevronLeft className="-ms-1 flex-none text-base rtl:-scale-x-100" />
                )}
                <span
                  className={cn(
                    'min-w-0 flex-1 truncate',
                    row.back && 'font-semibold text-white'
                  )}
                >
                  {row.name}
                </span>
                {row.pinned && (
                  <LuPin
                    aria-label={t`Pinned`}
                    className="flex-none text-xs text-[--muted]"
                  />
                )}
                {row.opens && (
                  <LuChevronRight className="flex-none text-base text-[--muted] rtl:-scale-x-100" />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const BACK = 'back';

/** Whether a group is in an entry, or in one inside it. */
const holds = (entry: Entry, group: string): boolean =>
  entry.id === group || !!entry.inside?.some((e) => holds(e, group));

export function CategoryColumns({
  categories,
  place,
  group,
  onPlace,
  onGroup,
  onChannels,
  onLeaveUp,
}: {
  categories: Categories;
  place: Place;
  /** The group whose channels are shown. */
  group: string;
  onPlace(place: Place): void;
  onGroup(id: string, from: Place): void;
  /** On to the channels shown. */
  onChannels(): void;
  onLeaveUp(): void;
}) {
  const root = React.useRef<HTMLDivElement>(null);
  const [pins, setPins] = useSetting(settings.interface.livePins);
  const chain = openedAt(categories, place);
  const outer = chain.at(0);
  const inner = chain.length > 1 ? chain.at(-1) : undefined;
  const [category] = place;
  const focusColumn = (name: string) => {
    const column = root.current?.querySelector<HTMLElement>(
      `[data-name="${name}"]`
    );
    if (column) focusOn(column);
  };
  // Drawn at once, so a quick next press lands in it.
  const open = (next: Place) => {
    flushSync(() => onPlace(next));
    focusColumn('entries');
  };

  const names = React.useMemo(
    () => categories.list.map(({ id, name }): Row => ({ id, name })),
    [categories]
  );
  const rows = React.useMemo(
    () => [
      ...(inner ? [{ id: BACK, name: inner.name, back: true }] : []),
      ...((inner ?? outer)?.inside ?? []).map((e): Row => ({
        id: e.id,
        name: e.name,
        opens: !!e.inside,
        pinned: pins.includes(e.id),
      })),
    ],
    [outer, inner, pins]
  );
  const current = (inner ?? outer)?.inside?.find((e) => holds(e, group))?.id;
  /** What was just gone back out of, which the keys return to. */
  const [left, setLeft] = React.useState<string>();
  const at = (id?: string) => rows.findIndex((r) => r.id === id);
  const start = [at(left), at(current), inner ? 1 : 0].find(
    (index) => index >= 0
  )!;

  const openCategory = (id: string) => {
    const opened = categories.list.find((c) => c.id === id);
    if (opened?.inside) open(id === category ? place : [id]);
    else if (opened) onGroup(id, [id]);
  };
  const goBack = () => {
    setLeft(inner?.id);
    open(place.slice(0, -1) as unknown as Place);
  };
  const pickEntry = (id: string, right = false) => {
    if (id === BACK) return right ? undefined : goBack();
    setLeft(undefined);
    const entry = (inner ?? outer)?.inside?.find((e) => e.id === id);
    if (entry?.inside) open([...place, id]);
    else if (right && id === group) onChannels();
    else onGroup(id, place);
  };
  const togglePin = (id: string, title: string) => {
    if (pins.includes(id)) {
      setPins(pins.filter((pin) => pin !== id));
      toast(t`${title} is no longer pinned`);
    } else {
      setPins([...pins, id]);
      toast.success(t`${title} is pinned`);
    }
  };
  const holdCategory = (id: string) => {
    // Only what was pinned can leave this column.
    const held = pins.includes(id) && categories.list.find((c) => c.id === id);
    if (held) togglePin(id, held.title);
  };
  const holdEntry = (id: string) => {
    const held = (inner ?? outer)?.inside?.find((e) => e.id === id);
    if (held) togglePin(id, held.title);
  };

  return (
    <div ref={root} className="flex min-h-0 flex-none gap-3">
      <NameList
        name="categories"
        label={t`Categories`}
        className="w-44"
        rows={names}
        current={category}
        start={Math.max(
          0,
          names.findIndex((c) => c.id === category)
        )}
        onActive={(id) => {
          setLeft(undefined);
          if (id !== category) onPlace([id]);
        }}
        onPick={openCategory}
        onHold={holdCategory}
        onLeft={() => void move('left')}
        onRight={openCategory}
        onUp={onLeaveUp}
      />
      <div className="flex w-56 min-w-0 xl:w-64">
        {rows.length > 0 && (
          <NameList
            key={placeText(place)}
            name="entries"
            label={(inner ?? outer)!.name}
            className="flex-1"
            rows={rows}
            current={current}
            start={start}
            onPick={(id) => pickEntry(id)}
            onHold={holdEntry}
            onLeft={() => (inner ? goBack() : focusColumn('categories'))}
            onRight={(id) => pickEntry(id, true)}
            onUp={onLeaveUp}
          />
        )}
      </div>
    </div>
  );
}
