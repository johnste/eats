import {
  searchWords,
  type BulkFoodsBody,
  type FoodResponse,
  type MyFoodResponse,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useDeferredValue, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { BottomBar, BottomBarSpacer } from '../components/BottomBar.tsx';
import { DuplicatesCard } from '../components/DuplicatesCard.tsx';
import { FoodName, ROW } from '../components/FoodRow.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { Button, Empty, ErrorNote, Spinner } from '../components/ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { keys } from '../lib/queries.ts';

const isShared = (f: MyFoodResponse) => f.source !== 'custom';

type Filter = 'all' | 'shared' | 'estimated' | 'unused' | 'hidden';

const FILTERS: { key: Filter; label: string; keep: (f: MyFoodResponse) => boolean }[] =
  [
    { key: 'all', label: 'All', keep: (f) => !f.hidden },
    // The guesses are the ones worth a second look when a label turns up.
    { key: 'estimated', label: 'Estimated', keep: (f) => !f.hidden && f.estimated },
    // Never eaten, so safe to delete if they were a mistake.
    {
      key: 'unused',
      label: 'Never logged',
      keep: (f) => !f.hidden && !isShared(f) && f.entries === 0,
    },
    // From Open Food Facts or Livsmedelsverket: can be put away or merged, not
    // changed.
    { key: 'shared', label: 'Shared', keep: (f) => !f.hidden && isShared(f) },
    // Put away: kept for the days that point at them, out of every picker.
    { key: 'hidden', label: 'Hidden', keep: (f) => f.hidden },
  ];

type Sort = 'name' | 'most' | 'least';

const byName = (a: MyFoodResponse, b: MyFoodResponse) =>
  a.name.localeCompare(b.name, 'sv');

const SORTS: {
  key: Sort;
  label: string;
  compare: (a: MyFoodResponse, b: MyFoodResponse) => number;
}[] = [
  { key: 'name', label: 'Name', compare: byName },
  {
    key: 'most',
    label: 'Most used',
    compare: (a, b) => b.entries - a.entries || byName(a, b),
  },
  // The one-offs first -- logged once, long ago -- which is where the
  // clutter collects.
  {
    key: 'least',
    label: 'Least used',
    compare: (a, b) =>
      a.entries - b.entries ||
      (a.lastLoggedOn ?? '').localeCompare(b.lastLoggedOn ?? '') ||
      byName(a, b),
  },
];

/** Every word of the query somewhere in the name or brand, as on Add. */
const matches = (f: { name: string; brand: string | null }, words: string[]) => {
  const hay = `${f.name} ${f.brand ?? ''}`.toLowerCase();
  return words.every((w) => hay.includes(w.toLowerCase()));
};

/**
 * State that outlives the page. Leaving Foods -- to edit one, or for another
 * tab -- unmounts it, and coming back to an unfiltered list at the top is
 * what made working through the estimated ones a chore.
 *
 * Storage can be missing or throw (private windows, cleared site data); this
 * is a convenience, so a failure just means starting from the default.
 */
function useRemembered<T>(key: string, initial: T, storage: () => Storage) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = storage().getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  const set = (next: T) => {
    setValue(next);
    try {
      storage().setItem(key, JSON.stringify(next));
    } catch {
      // Remembered for this visit only.
    }
  };
  return [value, set] as const;
}

const SCROLL_KEY = 'eats.foods.scroll';

/**
 * The foods search can offer you, in one place to look over, correct and tidy
 * up: those you or an agent added, and the shared ones you come across.
 *
 * Shared numbers are not yours to change, so those can only be hidden or
 * merged, which only you notice.
 */
export function Foods() {
  const navigate = useNavigate();
  // Which list you were looking at is a preference, so it survives the app
  // closing; what you had typed is only worth keeping for this session.
  const [filter, setFilter] = useRemembered<Filter>(
    'eats.foods.filter',
    'all',
    () => localStorage,
  );
  const [sort, setSort] = useRemembered<Sort>(
    'eats.foods.sort',
    'name',
    () => localStorage,
  );
  const [query, setQuery] = useRemembered('eats.foods.query', '', () => sessionStorage);
  const mine = useQuery({ queryKey: keys.myFoods, queryFn: api.myFoods });

  /** Select mode: null when off, else the foods ticked so far. */
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [merging, setMerging] = useState(false);
  /** What the last bulk action did, said once. */
  const [notice, setNotice] = useState<string | null>(null);
  /** The row last ticked or unticked, which a shift-click ranges from. */
  const anchor = useRef<string | null>(null);
  const toggle = (id: string, range: boolean, rows: readonly MyFoodResponse[]) => {
    const prev = selected ?? new Set<string>();
    const next = new Set(prev);
    const from = rows.findIndex((f) => f.id === anchor.current);
    const to = rows.findIndex((f) => f.id === id);
    if (range && from >= 0 && to >= 0) {
      // Every row between does what the first one did, so a range can be
      // unticked as well as ticked. The anchor stays put, as in a file list,
      // so a second shift-click reaches from the same row.
      const on = prev.has(rows[from]!.id);
      for (const f of rows.slice(Math.min(from, to), Math.max(from, to) + 1))
        if (on) next.add(f.id);
        else next.delete(f.id);
    } else {
      if (next.has(id)) next.delete(id);
      else next.add(id);
      anchor.current = id;
    }
    setSelected(next);
  };

  // Back to where you were in the list. Saved as you scroll rather than on
  // the way out: by the time a page is told it is leaving, the next page has
  // replaced it and the browser has clamped the scroll to the top, so all
  // that could be read then was 0. The listener comes off in a layout
  // effect, synchronously, so that clamp's own scroll event is never heard.
  //
  // Noted on every scroll but written down only once scrolling pauses, or on
  // the way out: storage is synchronous, and a write per scroll event was
  // work done on the main thread in the middle of every flick.
  useLayoutEffect(() => {
    let y = window.scrollY;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      try {
        sessionStorage.setItem(SCROLL_KEY, String(Math.round(y)));
      } catch {
        // Not remembered.
      }
    };
    const onScroll = () => {
      y = window.scrollY;
      clearTimeout(timer);
      timer = setTimeout(save, 150);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      // The last position heard, not scrollY now, which may already be the
      // next page's 0.
      if (timer !== undefined) {
        clearTimeout(timer);
        save();
      }
    };
  }, []);

  // Restored once the list is there to scroll, before paint so it does not
  // visibly jump.
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (restored.current || !mine.data) return;
    restored.current = true;
    try {
      const y = Number(sessionStorage.getItem(SCROLL_KEY));
      if (y > 0) window.scrollTo(0, y);
    } catch {
      // Starts at the top.
    }
  }, [mine.data]);

  const foods = mine.data ?? [];
  // The field answers each key at once; the list catches up after it.
  const words = searchWords(useDeferredValue(query));
  // Remembered as Hidden, but everything since brought back or merged: the
  // list would be empty under a filter that no longer shows, so back to All.
  const remembered = FILTERS.find((f) => f.key === filter) ?? FILTERS[0]!;
  const active =
    (remembered.key === 'hidden' || remembered.key === 'shared') &&
    !foods.some(remembered.keep)
      ? FILTERS[0]!
      : remembered;
  const keep = active.keep;
  const order = SORTS.find((x) => x.key === sort) ?? SORTS[0]!;
  const shown = foods.filter((f) => keep(f) && matches(f, words)).sort(order.compare);
  const picked = foods.filter((f) => selected?.has(f.id));

  return (
    <>
      <div className="mb-1 flex items-center justify-between gap-3">
        <h1 className="text-ink text-lg font-medium">Your foods</h1>
        <Button variant="ghost" onClick={() => navigate('/foods/new?from=foods')}>
          New food
        </Button>
      </div>
      <p className="text-muted mb-4 text-[13px]">
        Tap one of yours to correct it. Shared ones can be hidden or merged.
      </p>

      <DuplicatesCard />

      {mine.isPending && <Spinner />}
      {mine.isError && <ErrorNote>Couldn't load your foods.</ErrorNote>}

      {mine.data && foods.length === 0 && (
        <Empty title="Nothing added yet">
          Foods you add yourself, or that an agent logs for you, are listed here.
        </Empty>
      )}

      {foods.length > 0 && (
        <>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            type="search"
            placeholder="Find one of your foods…"
            autoComplete="off"
            aria-label="Find one of your foods"
            className="bg-raised border-line text-ink placeholder:text-faint focus:border-accent mb-2 min-h-11 w-full rounded-full border px-4 focus:outline-none"
          />
          <div role="group" aria-label="Show" className="mb-3 flex flex-wrap gap-1.5">
            {FILTERS.map((f) => {
              const count = foods.filter(f.keep).length;
              const on = active.key === f.key;
              // Nothing hidden is nothing to show.
              if ((f.key === 'hidden' || f.key === 'shared') && count === 0 && !on)
                return null;
              return (
                <button
                  key={f.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setFilter(f.key)}
                  className={`flex min-h-11 items-center gap-1.5 rounded-full border px-3.5 text-[13px] ${
                    on
                      ? 'border-accent bg-accent-soft text-accent font-medium'
                      : 'border-line text-muted'
                  }`}
                >
                  {(f.key === 'shared' || f.key === 'hidden') && (
                    <StatusIcon status={f.key} />
                  )}
                  {f.label} <span className="nums opacity-70">{count}</span>
                </button>
              );
            })}
          </div>

          <div className="mb-2 flex items-center justify-between gap-2">
            <label className="text-muted flex items-center gap-2 text-[13px]">
              Sort
              <select
                value={order.key}
                onChange={(e) => setSort(e.target.value as Sort)}
                className="bg-raised border-line text-ink focus:border-accent min-h-11 rounded-full border px-3 focus:outline-none"
              >
                {SORTS.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.label}
                  </option>
                ))}
              </select>
            </label>
            {selected ? (
              <button
                type="button"
                onClick={() =>
                  setSelected(
                    picked.length === shown.length && shown.length > 0
                      ? new Set()
                      : new Set(shown.map((f) => f.id)),
                  )
                }
                className="text-accent min-h-11 px-1 text-[13px] font-medium"
              >
                {picked.length === shown.length && shown.length > 0
                  ? 'Select none'
                  : `Select all ${shown.length}`}
              </button>
            ) : (
              <Button
                variant="ghost"
                onClick={() => {
                  setNotice(null);
                  anchor.current = null;
                  setSelected(new Set());
                }}
              >
                Select
              </Button>
            )}
          </div>

          {notice && (
            <p role="status" className="text-muted mb-2 text-[13px]">
              <span className="text-accent" aria-hidden>
                ✓{' '}
              </span>
              {notice}
            </p>
          )}

          {shown.length === 0 ? (
            <p className="text-faint py-6 text-center text-[13px]">
              None of your foods match.
            </p>
          ) : (
            <ul className="divide-line divide-y">
              {shown.map((f) => (
                // Rows off screen are not laid out or painted.
                <li
                  key={f.id}
                  className="[contain-intrinsic-size:auto_49px] [content-visibility:auto]"
                >
                  <button
                    type="button"
                    aria-pressed={selected ? selected.has(f.id) : undefined}
                    // Shift-clicking would otherwise select the text between.
                    onMouseDown={(e) => {
                      if (e.shiftKey) e.preventDefault();
                    }}
                    onClick={(e) => {
                      if (selected) toggle(f.id, e.shiftKey, shown);
                      // A shared food's values aren't yours to edit, so a tap
                      // goes to what you can do with it.
                      else if (isShared(f) || e.shiftKey) {
                        setNotice(null);
                        anchor.current = f.id;
                        setSelected(new Set([f.id]));
                      } else navigate(`/foods/${f.id}/edit?from=foods`);
                    }}
                    className={`${ROW} gap-3`}
                  >
                    {selected && <Tick on={selected.has(f.id)} />}
                    <FoodName name={f.name} brand={f.brand} estimated={f.estimated} />
                    {(isShared(f) || f.hidden) && (
                      <span className="text-faint ml-auto flex shrink-0 gap-1.5">
                        {f.hidden && <StatusIcon status="hidden" labelled />}
                        {isShared(f) && <StatusIcon status="shared" labelled />}
                      </span>
                    )}
                    {f.entries > 0 && (
                      <span
                        className={`text-faint nums shrink-0 text-[13px] ${isShared(f) || f.hidden ? '' : 'ml-auto'}`}
                      >
                        <span aria-hidden>{f.entries}×</span>
                        <span className="sr-only">
                          , logged {f.entries === 1 ? 'once' : `${f.entries} times`}
                        </span>
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {selected && (
        <>
          <BottomBarSpacer />
          <BottomBar>
            <SelectionBar
              picked={picked}
              hiddenView={active.key === 'hidden'}
              onCancel={() => setSelected(null)}
              onMerge={() => setMerging(true)}
              onDone={(message) => {
                setNotice(message);
                setSelected(null);
              }}
            />
          </BottomBar>
        </>
      )}

      {merging && selected && (
        <MergeSheet
          picked={picked}
          candidates={foods.filter((f) => !f.hidden && !selected.has(f.id))}
          onClose={() => setMerging(false)}
          onDone={(message) => {
            setMerging(false);
            setNotice(message);
            setSelected(null);
          }}
        />
      )}
    </>
  );
}

const STATUS = {
  // Books on a shelf: from a library everyone here uses.
  shared: {
    label: 'Shared',
    d: 'M4 4v16M9 4v16M13.5 4.5l5 15M2.5 20h19',
  },
  // An eye, struck through.
  hidden: {
    label: 'Hidden',
    d: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 4l16 16',
  },
} as const;

/** The same icon on a row and on the filter that names it. */
function StatusIcon({
  status,
  labelled = false,
}: {
  status: keyof typeof STATUS;
  /** Says what it means; off beside its own name. */
  labelled?: boolean;
}) {
  const { label, d } = STATUS[status];
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...(labelled ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      {labelled && <title>{label}</title>}
      <path d={d} />
    </svg>
  );
}

/** The box beside a row in select mode. */
function Tick({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={`grid size-5 shrink-0 place-items-center rounded-md border text-[12px] ${
        on ? 'border-accent bg-accent text-surface' : 'border-line'
      }`}
    >
      {on && '✓'}
    </span>
  );
}

/** Everything a bulk action can change, refreshed after one. */
function useBulk(onDone: (message: string) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: BulkFoodsBody) => api.bulkFoods(body),
    onSuccess: (result, body) => {
      for (const key of [['foods'], ['recent'], ['search'], ['duplicates'], ['day']])
        void qc.invalidateQueries({ queryKey: key });
      const n = (k: number) => `${k} ${k === 1 ? 'food' : 'foods'}`;
      const skipped = result.skipped ? ` ${n(result.skipped)} left as they were.` : '';
      const deleted = result.done - result.hidden;
      onDone(
        {
          hide: `${n(result.done)} hidden.`,
          unhide: `${n(result.done)} back in search.`,
          delete:
            result.hidden === 0
              ? `${n(deleted)} deleted.`
              : deleted === 0
                ? `${n(result.hidden)} hidden instead.`
                : `${n(deleted)} deleted, and ${result.hidden} hidden instead.`,
          merge: `${n(result.done)} merged; ${result.moved} ${
            result.moved === 1 ? 'entry' : 'entries'
          } moved.`,
        }[body.action] + skipped,
      );
    },
  });
}

/**
 * What to do with the foods ticked: merge them into one, hide them, or
 * delete them. Deleting takes the whole selection: foods never logged go for
 * good, and the ones on past days are hidden instead, since those days still
 * point at them -- and the confirmation says so before it happens. It is
 * armed before it fires, as deleting cannot be undone.
 */
function SelectionBar({
  picked,
  hiddenView,
  onCancel,
  onMerge,
  onDone,
}: {
  picked: MyFoodResponse[];
  /** On the Hidden list, bringing them back takes the place of hiding. */
  hiddenView: boolean;
  onCancel: () => void;
  onMerge: () => void;
  onDone: (message: string) => void;
}) {
  const bulk = useBulk(onDone);
  const [arming, setArming] = useState(false);
  const ids = picked.map((f) => f.id);
  const shared = picked.filter(isShared).length;
  const logged = picked.filter((f) => !isShared(f) && f.entries > 0).length;
  const none = picked.length === 0 || bulk.isPending;
  const remove = (
    <Button
      variant="danger"
      className="flex-1"
      disabled={none}
      onClick={() => setArming(true)}
    >
      Delete
    </Button>
  );

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-[13px]">
        <span className="text-ink nums">
          {picked.length === 0
            ? 'Tap foods to select them'
            : `${picked.length} selected`}
        </span>
        <button
          type="button"
          onClick={onCancel}
          className="text-muted min-h-11 px-1 underline underline-offset-4"
        >
          Done
        </button>
      </div>
      {bulk.error instanceof ApiError && <ErrorNote>{bulk.error.message}</ErrorNote>}
      {arming ? (
        <div className="space-y-2">
          {shared > 0 && (
            <p className="text-muted text-[13px]">
              Shared foods are hidden for you instead. You can bring them back under
              Hidden.
            </p>
          )}
          {logged > 0 && (
            <p className="text-muted text-[13px]">
              {logged === picked.length
                ? logged === 1
                  ? "It's on past days, so it will be hidden instead: gone from your lists, kept on those days."
                  : "They're all on past days, so they will be hidden instead: gone from your lists, kept on those days."
                : `${logged} of them ${logged === 1 ? 'is' : 'are'} on past days, so ${
                    logged === 1 ? 'it' : 'those'
                  } will be hidden instead: gone from your lists, kept on those days.`}
            </p>
          )}
          <div className="flex gap-2">
            <Button variant="ghost" className="flex-1" onClick={() => setArming(false)}>
              Keep them
            </Button>
            <Button
              variant="danger"
              className="flex-1"
              disabled={bulk.isPending}
              onClick={() => bulk.mutate({ action: 'delete', ids })}
            >
              Delete {picked.length}
            </Button>
          </div>
        </div>
      ) : hiddenView ? (
        <div className="flex gap-2">
          <Button
            className="flex-1"
            disabled={none}
            onClick={() => bulk.mutate({ action: 'unhide', ids })}
          >
            Show again
          </Button>
          {remove}
        </div>
      ) : (
        <div className="flex gap-2">
          <Button className="flex-1" disabled={none} onClick={onMerge}>
            Merge…
          </Button>
          <Button
            variant="ghost"
            className="flex-1"
            disabled={none}
            onClick={() => bulk.mutate({ action: 'hide', ids })}
          >
            Hide
          </Button>
          {remove}
        </div>
      )}
    </div>
  );
}

/**
 * Picking the food the selection folds into, then confirming it. Any food
 * can be the target -- one of yours, or one from Livsmedelsverket or Open
 * Food Facts found by searching.
 */
function MergeSheet({
  picked,
  candidates,
  onClose,
  onDone,
}: {
  picked: MyFoodResponse[];
  /** Your other foods, offered before you type. */
  candidates: MyFoodResponse[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<FoodResponse | null>(null);
  const bulk = useBulk(onDone);
  const q = query.trim();
  const pickedIds = new Set(picked.map((f) => f.id));
  const search = useQuery({
    queryKey: keys.search(q, 'local'),
    queryFn: () => api.searchFoods(q, 'local'),
    enabled: q.length >= 2,
  });
  const words = searchWords(q);
  const list: FoodResponse[] =
    q.length >= 2
      ? (search.data?.local ?? []).filter((f) => !pickedIds.has(f.id))
      : [...candidates]
          .filter((f) => matches(f, words))
          .sort((a, b) => b.entries - a.entries || byName(a, b))
          .slice(0, 30);
  const entries = picked.reduce((sum, f) => sum + f.entries, 0);
  const n = picked.length;

  return (
    <Sheet title={`Merge ${n} ${n === 1 ? 'food' : 'foods'} into…`} onClose={onClose}>
      {target ? (
        <div className="space-y-4">
          <p className="text-muted text-[13px]">
            <span className="text-ink">{picked.map((f) => f.name).join(', ')}</span>{' '}
            {n === 1 ? 'becomes' : 'become'}{' '}
            <span className="text-ink font-medium">{target.name}</span>.{' '}
            {entries > 0 &&
              `${entries} ${entries === 1 ? 'entry moves' : 'entries move'} to it, and past days keep the numbers they were logged with. `}
            This can't be undone.
          </p>
          {bulk.error instanceof ApiError && (
            <ErrorNote>{bulk.error.message}</ErrorNote>
          )}
          <div className="flex gap-2">
            <Button variant="ghost" className="flex-1" onClick={() => setTarget(null)}>
              Back
            </Button>
            <Button
              className="flex-1"
              disabled={bulk.isPending}
              onClick={() =>
                bulk.mutate({
                  action: 'merge',
                  ids: picked.map((f) => f.id),
                  targetId: target.id,
                })
              }
            >
              {bulk.isPending ? 'Merging…' : 'Merge'}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            type="search"
            placeholder="Find the food to keep…"
            autoComplete="off"
            aria-label="Find the food to keep"
            className="bg-raised border-line text-ink placeholder:text-faint focus:border-accent min-h-11 w-full rounded-full border px-4 focus:outline-none"
          />
          {q.length >= 2 && search.isPending && <Spinner />}
          <ul className="divide-line max-h-[50dvh] divide-y overflow-y-auto">
            {list.map((f) => (
              <li key={f.id}>
                <button type="button" onClick={() => setTarget(f)} className={ROW}>
                  <FoodName name={f.name} brand={f.brand} estimated={f.estimated} />
                </button>
              </li>
            ))}
          </ul>
          {list.length === 0 && !(q.length >= 2 && search.isPending) && (
            <p className="text-faint py-4 text-center text-[13px]">Nothing found.</p>
          )}
        </div>
      )}
    </Sheet>
  );
}
