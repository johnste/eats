import {
  addDays,
  MEALS,
  round,
  sittings,
  toDateKey,
  type LogEntryResponse,
  type Meal,
} from '@eats/shared';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { EntrySheet } from '../components/EntrySheet.tsx';
import {
  DaySummary,
  MACRO_META,
  MacroSplit,
  type MacroFocus,
} from '../components/Macros.tsx';
import {
  AboutMark,
  Card,
  Empty,
  ErrorNote,
  EstimatedMark,
  OneOffMark,
  Spinner,
} from '../components/ui.tsx';
import {
  useDay,
  useLogMutations,
  useMaintenance,
  usePrefetchAdjacentDays,
} from '../lib/queries.ts';
import { useMealDrag } from '../lib/useMealDrag.ts';
import { useSwipe } from '../lib/useSwipe.ts';
import { humanDate, MEAL_LABELS } from '../lib/labels.ts';
import { useToday } from '../lib/useToday.ts';

const COLLAPSED_KEY = 'eats:collapsed-meals';

/**
 * Which meals are folded shut. Kept in localStorage: "I don't need to see
 * what's in breakfast" is a standing preference, not something to redo every
 * time the app opens.
 */
/**
 * Entries this session has already drawn, by day, so one that was not there
 * last time can be picked out and shown arriving. Module-level because food is
 * logged on another screen: Today is mounted fresh when you come back, and the
 * new entry is already in the first render it gets.
 *
 * A day seen for the first time marks everything as seen without highlighting
 * any of it -- opening the app is not news.
 */
const seenEntries = new Map<string, Set<string>>();
const arrivedAt = new Map<string, number>();
const ARRIVAL_MS = 500;

function isArriving(date: string, ids: string[], id: string) {
  let seen = seenEntries.get(date);
  if (!seen) {
    seen = new Set(ids);
    seenEntries.set(date, seen);
  }
  if (!seen.has(id)) {
    seen.add(id);
    arrivedAt.set(id, Date.now());
  }
  const at = arrivedAt.get(id);
  return at !== undefined && Date.now() - at < ARRIVAL_MS;
}

/**
 * Sections folded shut, by key: a meal's name, or for a snack the key of its
 * sitting ("snack-<first entry's id>").
 */
function loadCollapsed(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter(
          (m): m is string =>
            MEALS.includes(m as Meal) ||
            (typeof m === 'string' && m.startsWith('snack-')),
        )
      : [];
  } catch {
    // Unavailable or corrupt. Not worth failing a screen over.
    return [];
  }
}

/** Where breakfast, lunch and dinner sit, in minutes into the day. */
const MEAL_AT: Record<Exclude<Meal, 'snack'>, number> = {
  breakfast: 0,
  lunch: 12 * 60,
  dinner: 17 * 60 + 30,
};

interface DaySection {
  key: string;
  meal: Meal;
  entries: LogEntryResponse[];
  /** "10:30" for a snack placed by when it was logged; null for the rest. */
  time: string | null;
}

/**
 * The day in the order it was eaten. Breakfast, lunch and dinner keep their
 * places; each snack -- whatever was logged within 15 minutes of each other
 * -- goes between them at the time it was logged, so the afternoon biscuit
 * sits between lunch and dinner rather than after everything.
 *
 * A snack logged on another day, filling this one in afterwards, has no time
 * that means anything here, so it goes at the end as before.
 */
function daySections(
  meals: Partial<Record<Meal, LogEntryResponse[]>>,
  date: string,
): DaySection[] {
  const placed: (DaySection & { at: number })[] = (
    ['breakfast', 'lunch', 'dinner'] as const
  ).map((meal) => ({
    key: meal,
    meal,
    entries: meals[meal] ?? [],
    time: null,
    at: MEAL_AT[meal],
  }));
  const snacks = sittings(meals.snack ?? []);
  if (snacks.length === 0)
    placed.push({ key: 'snack', meal: 'snack', entries: [], time: null, at: 24 * 60 });
  else if (
    snacks.length === 1 &&
    toDateKey(new Date(snacks[0]![0]!.createdAt)) !== date
  )
    // Filled in afterwards: no time to place it by, and one section is Snacks.
    placed.push({
      key: 'snack',
      meal: 'snack',
      entries: snacks[0]!,
      time: null,
      at: 24 * 60,
    });
  else
    for (const group of snacks) {
      const logged = new Date(group[0]!.createdAt);
      const today = toDateKey(logged) === date;
      placed.push({
        key: `snack-${group[0]!.id}`,
        meal: 'snack',
        entries: group,
        time: today
          ? `${String(logged.getHours()).padStart(2, '0')}:${String(logged.getMinutes()).padStart(2, '0')}`
          : null,
        at: today ? logged.getHours() * 60 + logged.getMinutes() : 24 * 60,
      });
    }
  // Stable, so a snack logged at exactly lunch's time comes after lunch.
  return placed.sort((a, b) => a.at - b.at);
}

export function Today() {
  const params = useParams<{ date?: string }>();
  const navigate = useNavigate();
  // Live, so an app resumed the next morning is not still showing yesterday.
  const today = useToday();
  const date = params.date ?? today;
  const day = useDay(date);
  const maintenance = useMaintenance();
  const { remove, update } = useLogMutations(date);

  // Dragging an entry onto another meal. The sheet behind a tap does the
  // same thing and is the accessible route; this is the shortcut.
  const drag = useMealDrag((entryId, meal) => {
    const entry = day.data
      ? Object.values(day.data.meals)
          .flat()
          .find((e) => e.id === entryId)
      : undefined;
    if (!entry) return;
    update.mutate({ id: entryId, grams: entry.grams, meal, loggedOn: date });
  });

  // Swiping should land on data that is already here, not on a spinner.
  usePrefetchAdjacentDays(date);

  // Deleting is one tap away from a list you scroll with your thumb, so the
  // first tap only arms it. Nothing is removed until the second.
  const [confirming, setConfirming] = useState<string | null>(null);
  // Removed, and sliding out; the delete is sent once it has gone.
  const [leaving, setLeaving] = useState<string | null>(null);
  const [editing, setEditing] = useState<LogEntryResponse | null>(null);
  const [collapsed, setCollapsed] = useState<string[]>(loadCollapsed);

  const setFolded = (key: string, folded: boolean) =>
    setCollapsed((prev) => {
      const rest = prev.filter((m) => m !== key);
      // Each snack is a key of its own, so only the latest are kept: a
      // sitting from last month folded is not a preference worth storing.
      const next = folded
        ? [
            ...rest.filter((m) => !m.startsWith('snack-')).concat(key),
            ...rest.filter((m) => m.startsWith('snack-')).slice(-49),
          ]
        : rest;
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch {
        // Preference lost on reload, which beats the screen falling over.
      }
      return next;
    });
  // Which measure the meal sections are reported in. Calories by default,
  // because that is the question most days.
  const [focus, setFocus] = useState<MacroFocus>('kcal');

  const entryIds = day.data
    ? Object.values(day.data.meals).flatMap((list) => list?.map((e) => e.id) ?? [])
    : [];

  // Disarm on its own, so a stray tap does not leave a live delete button
  // sitting under your finger.
  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(null), 4000);
    return () => clearTimeout(timer);
  }, [confirming]);

  const go = (delta: number) => {
    // Nothing to log in the future, so forward stops at today.
    if (delta > 0 && date >= today) return;
    const next = addDays(date, delta);
    navigate(next === today ? '/' : `/day/${next}`);
  };

  const canForward = date < today;
  const {
    swipe,
    ref: swipeRef,
    handlers,
  } = useSwipe({
    onLeft: () => go(1),
    onRight: () => go(-1),
    canLeft: canForward,
    canRight: true,
    // A drag owns the gesture while it lasts, or the day would change
    // underneath the entry being moved.
    enabled: drag.state === null,
  });

  // Pulling from the right edge reveals the previous day, and vice versa.
  const peekDate = swipe?.direction === 'right' ? addDays(date, -1) : addDays(date, 1);

  return (
    <div {...handlers} className="swipe-area relative">
      {/* Which day you would land on. */}
      {swipe && (
        <div
          aria-hidden
          className={`pointer-events-none absolute top-1 z-20 text-[11px] font-medium ${
            swipe.direction === 'right' ? 'left-0' : 'right-0'
          } ${swipe.willCommit ? 'text-accent' : 'text-faint'}`}
        >
          {humanDate(peekDate, today)}
        </div>
      )}

      <div ref={swipeRef}>
        <header className="mb-3 flex items-center justify-between">
          <StepButton label="Previous day" onClick={() => go(-1)} d="M15 18l-6-6 6-6" />
          <div className="text-center">
            <h1 className="text-ink text-[17px] leading-tight font-semibold">
              {humanDate(date, today)}
            </h1>
            {humanDate(date, today) !== date && (
              <p className="text-faint figure text-[11px]">{date}</p>
            )}
          </div>
          <StepButton
            label="Next day"
            onClick={() => go(1)}
            d="M9 18l6-6-6-6"
            disabled={date >= today}
          />
        </header>

        {day.isPending && <Spinner />}
        {day.isError && <ErrorNote>Couldn't load this day.</ErrorNote>}

        {day.data && (
          <div className="space-y-3">
            <Card>
              <DaySummary
                totals={day.data.totals}
                goal={day.data.goal}
                maintenance={maintenance}
                focus={focus}
                onFocus={setFocus}
              />
            </Card>

            {/* Each meal and snack a panel of its own, so where one ends and
                the next begins is never in doubt. */}
            <div className="space-y-2">
              {daySections(day.data.meals, date).map(({ key, meal, entries, time }) => {
                const meta = MACRO_META[focus];
                // Summed from the entries' own snapshots, so a meal total always
                // equals the numbers listed beneath it.
                const total = round(
                  entries.reduce((a, e) => a + e[focus], 0),
                  focus === 'kcal' ? 0 : 1,
                );
                const split = {
                  proteinG: entries.reduce((a, e) => a + e.proteinG, 0),
                  carbsG: entries.reduce((a, e) => a + e.carbsG, 0),
                  fatG: entries.reduce((a, e) => a + e.fatG, 0),
                };

                const foldable = entries.length > 0;
                const folded = foldable && collapsed.includes(key);

                const targeted = drag.state !== null && drag.state.over === meal;

                return (
                  <section
                    key={key}
                    ref={drag.register(key, meal)}
                    className={`rounded-card px-4 py-2 ${
                      targeted && drag.state?.from !== meal
                        ? 'bg-accent-soft'
                        : 'bg-card'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      {/* Heading wrapping a button is the accordion pattern:
                          the heading stays a heading for anything outlining
                          the page, and the button is what gets pressed. */}
                      <h2 className="shrink-0 text-sm font-semibold">
                        <button
                          type="button"
                          onClick={() => setFolded(key, !folded)}
                          disabled={!foldable}
                          aria-expanded={foldable ? !folded : undefined}
                          aria-controls={`${key}-entries`}
                          className="text-ink flex min-h-11 min-w-11 items-center gap-1 py-2"
                        >
                          {time === null ? MEAL_LABELS[meal] : 'Snack'}
                          {time && (
                            <span className="figure text-faint ml-1 text-[11px] font-normal">
                              {time}
                            </span>
                          )}
                          {foldable && (
                            <svg
                              viewBox="0 0 24 24"
                              className={`text-faint size-3 ${
                                folded ? '' : 'rotate-180'
                              }`}
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.5"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden
                            >
                              <path d="M6 9l6 6 6-6" />
                            </svg>
                          )}
                        </button>
                      </h2>
                      {entries.length > 0 && (
                        <MacroSplit {...split} className="w-14 shrink-0" />
                      )}
                      <div className="ml-auto flex items-center gap-2">
                        {entries.length > 0 && (
                          <span
                            className="figure text-xs font-medium"
                            style={{ color: meta.color }}
                          >
                            {total} {meta.unit}
                          </span>
                        )}
                        <button
                          type="button"
                          aria-label={`Add to ${MEAL_LABELS[meal]}`}
                          onClick={() => {
                            // Unfolded, so what you add is in view when
                            // you come back to it.
                            setFolded(key, false);
                            navigate(
                              `/add?date=${date}&meal=${meal}&focus=${Date.now()}`,
                            );
                          }}
                          className="press text-accent border-accent/70 active:bg-accent-soft grid size-11 shrink-0 place-items-center rounded-full border-[1.5px] text-lg leading-none"
                        >
                          +
                        </button>
                      </div>
                    </div>

                    {entries.length > 0 && !folded && (
                      <ul id={`${key}-entries`} className="mt-1.5 space-y-0.5">
                        {entries.map((entry) => (
                          <li
                            key={entry.id}
                            onAnimationEnd={(e) => {
                              if (
                                leaving === entry.id &&
                                e.target === e.currentTarget
                              ) {
                                setLeaving(null);
                                remove.mutate(entry.id);
                              }
                            }}
                            className={`group -mx-2 flex items-center gap-2 rounded-xl px-2 py-1 ${
                              drag.state?.entryId === entry.id ? 'opacity-40' : ''
                            } ${
                              leaving === entry.id
                                ? 'animate-row-out pointer-events-none'
                                : isArriving(date, entryIds, entry.id)
                                  ? 'animate-entry-in'
                                  : ''
                            }`}
                          >
                            <button
                              type="button"
                              {...drag.rowProps({
                                id: entry.id,
                                label: entry.food.name,
                                meal,
                              })}
                              onClick={() => {
                                // The press that ended a drag must not also
                                // open the sheet behind it.
                                if (drag.consumeClick()) return;
                                setEditing(entry);
                              }}
                              className="min-h-11 min-w-0 flex-1 py-1 text-left select-none"
                            >
                              <span className="text-ink flex items-center text-[13px] leading-tight">
                                <span className="truncate">{entry.food.name}</span>
                                <OneOffMark show={entry.food.oneOff} />
                                <EstimatedMark show={entry.food.estimated} />
                              </span>
                              <span className="text-faint nums block truncate text-[11px]">
                                <AboutMark show={entry.gramsEstimated} />
                                {round(entry.grams)} g
                                {entry.food.brand && ` · ${entry.food.brand}`}
                              </span>
                            </button>
                            {/* Its own column rather than part of the name
                                block: a fixed width here is what lines the
                                strips up down the list, and the row's
                                items-center is what centres them against the
                                figure. */}
                            <MacroSplit
                              proteinG={entry.proteinG}
                              carbsG={entry.carbsG}
                              fatG={entry.fatG}
                              className="w-10 shrink-0"
                            />
                            <div className="flex shrink-0 items-center gap-1">
                              {confirming === entry.id ? (
                                <>
                                  <button
                                    type="button"
                                    aria-label={`Cancel removing ${entry.food.name}`}
                                    onClick={() => setConfirming(null)}
                                    className="text-muted px-2 py-1 text-[13px]"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    // autoFocus so the confirm is what a keyboard
                                    // or screen reader lands on next.
                                    autoFocus
                                    aria-label={`Confirm removing ${entry.food.name}`}
                                    onClick={() => {
                                      setConfirming(null);
                                      setLeaving(entry.id);
                                    }}
                                    className="press bg-danger text-surface rounded-full px-3 py-1 text-[13px] font-medium"
                                  >
                                    Remove
                                  </button>
                                </>
                              ) : (
                                <>
                                  <span
                                    className="figure w-[4.75rem] text-right text-[13px] whitespace-nowrap"
                                    style={{
                                      color:
                                        focus === 'kcal'
                                          ? 'var(--color-muted)'
                                          : meta.color,
                                    }}
                                  >
                                    {round(entry[focus], focus === 'kcal' ? 0 : 1)}
                                    <span className="text-faint text-[11px]">
                                      {' '}
                                      {meta.unit}
                                    </span>
                                  </span>
                                  <button
                                    type="button"
                                    aria-label={`Remove ${entry.food.name}`}
                                    onClick={() => setConfirming(entry.id)}
                                    className="press text-faint active:text-danger grid size-11 shrink-0 place-items-center rounded-full"
                                  >
                                    <svg
                                      viewBox="0 0 24 24"
                                      className="size-3.5"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="2"
                                      strokeLinecap="round"
                                      aria-hidden
                                    >
                                      <path d="M18 6L6 18M6 6l12 12" />
                                    </svg>
                                  </button>
                                </>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                );
              })}
            </div>

            {day.data.totals.kcal === 0 && !day.data.goal && (
              <Empty title="No goal set yet">
                Set one in Settings to see how the day is tracking.
              </Empty>
            )}

            <p className="text-faint pt-0.5 text-center text-[11px]">
              Swipe to change day
            </p>
          </div>
        )}
      </div>

      {drag.state && (
        <div
          aria-hidden
          className="bg-raised border-accent text-ink pointer-events-none fixed z-50 max-w-[60vw] truncate rounded-xl border-2 px-3 py-2 text-[13px] font-medium shadow-lg"
          ref={drag.ghost}
          style={{ left: 0, top: 0 }}
        >
          {drag.state.label}
        </div>
      )}

      {editing && (
        <EntrySheet entry={editing} date={date} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

function StepButton({
  label,
  d,
  onClick,
  disabled,
}: {
  label: string;
  d: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className="press text-muted grid size-11 place-items-center rounded-full disabled:opacity-25"
    >
      <svg
        viewBox="0 0 24 24"
        className="size-5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d={d} />
      </svg>
    </button>
  );
}
