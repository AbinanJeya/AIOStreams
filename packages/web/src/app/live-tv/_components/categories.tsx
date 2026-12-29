import { t } from '@lingui/core/macro';
import React from 'react';
import { flushSync } from 'react-dom';
import { LuPin } from 'react-icons/lu';
import { cn } from '@aiostreams/ui/core/styling';
import { focusOn, move, pressAndHold, runAction } from '@/lib/input';
import { settings, useSetting } from '@/lib/settings';
import { toast } from '@/lib/toast';
import type {
  Categories,
  Category,
  Entry,
} from '@/features/live-tv/categories';

/** Fork only: Live TV's first two columns, the categories and what is in one. */

const ROW = 48;
/** Rows drawn past each edge. */
const OVERSCAN = 8;
const EDGE_ROWS = 2;

interface Row {
  id: string;
  name: string;
  /** Over the rows below it, and not one to go to. */
  heading?: boolean;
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
  const step = (from: number, by: number) => {
    let next = from + by;
    while (rows[next]?.heading) next += Math.sign(by) || 1;
    return next;
  };
  const jump = (to: number) => {
    const next = Math.max(0, Math.min(rows.length - 1, to));
    go(rows[next].heading ? next + 1 : next);
  };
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
        const next = step(active, 1);
        if (rows[next]) go(next);
        break;
      }
      case 'ArrowUp': {
        const next = step(active, -1);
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
    const index = at ? Number(at.dataset.index) : -1;
    return rows[index]?.heading ? -1 : index;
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
          return row.heading ? (
            <p
              key={row.id}
              className="absolute inset-x-0 flex items-end truncate px-3 pb-1.5 text-xs font-semibold uppercase tracking-wide text-[--muted]"
              style={{ top: index * ROW, height: ROW }}
            >
              {row.name}
            </p>
          ) : (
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
                <span className="min-w-0 flex-1 truncate">{row.name}</span>
                {row.pinned && (
                  <LuPin
                    aria-label={t`Pinned`}
                    className="flex-none text-xs text-[--muted]"
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const entriesOf = (category: Category): Entry[] =>
  category.sections.flatMap((s) => s.entries);

const firstRow = (rows: Row[]) =>
  Math.max(
    0,
    rows.findIndex((r) => !r.heading)
  );

export function CategoryColumns({
  categories,
  category,
  group,
  onCategory,
  onGroup,
  onChannels,
  onLeaveUp,
}: {
  categories: Categories;
  category: Category;
  /** The entry whose channels are shown. */
  group: string;
  onCategory(id: string): void;
  onGroup(id: string, category: string): void;
  /** On to the channels shown. */
  onChannels(): void;
  onLeaveUp(): void;
}) {
  const root = React.useRef<HTMLDivElement>(null);
  const [pins, setPins] = useSetting(settings.interface.livePins);
  const focusColumn = (name: string) => {
    const column = root.current?.querySelector<HTMLElement>(
      `[data-name="${name}"]`
    );
    if (column) focusOn(column);
  };

  const names = React.useMemo(
    () => categories.list.map(({ id, name }): Row => ({ id, name })),
    [categories]
  );
  // The keys start on the category shown, and stay with it as pins come and go.
  const at = names.findIndex((c) => c.id === category.id);

  const rows = React.useMemo(
    () =>
      category.sections.flatMap((s, i): Row[] => [
        ...(s.title
          ? [{ id: `heading-${i}`, name: s.title, heading: true }]
          : []),
        ...s.entries.map((e) => ({
          id: e.id,
          name: e.name,
          pinned: pins.includes(e.id),
        })),
      ]),
    [category, pins]
  );
  const shown = rows.findIndex((r) => r.id === group);

  const openCategory = (id: string) => {
    const opened = categories.list.find((c) => c.id === id);
    if (!opened) return;
    // Drawn at once, so a quick next press lands in it.
    flushSync(() => onCategory(id));
    if (opened.entry) onGroup(opened.entry.id, id);
    else focusColumn('entries');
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
    const held = categories.list.find((c) => c.id === id);
    const pin = held?.entry?.id ?? id;
    // Only what was pinned can leave this column.
    if (held && pins.includes(pin)) togglePin(pin, held.name);
  };
  const holdEntry = (id: string) => {
    const entry = entriesOf(category).find((e) => e.id === id);
    if (entry) togglePin(id, entry.title);
  };

  return (
    <div ref={root} className="flex min-h-0 flex-none gap-3">
      <NameList
        name="categories"
        label={t`Categories`}
        className="w-44"
        rows={names}
        current={category.id}
        start={Math.max(0, at)}
        onActive={onCategory}
        onPick={openCategory}
        onHold={holdCategory}
        onLeft={() => void move('left')}
        onRight={openCategory}
        onUp={onLeaveUp}
      />
      <div className="flex w-52 min-w-0 xl:w-56">
        {rows.length > 0 && (
          <NameList
            key={category.id}
            name="entries"
            label={category.name}
            className="flex-1"
            rows={rows}
            current={group}
            start={shown < 0 ? firstRow(rows) : shown}
            onPick={(id) => onGroup(id, category.id)}
            onHold={holdEntry}
            onLeft={() => focusColumn('categories')}
            onRight={(id) =>
              id === group ? onChannels() : onGroup(id, category.id)
            }
            onUp={onLeaveUp}
          />
        )}
      </div>
    </div>
  );
}
