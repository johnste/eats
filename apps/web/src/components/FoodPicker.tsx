import {
  guessFoods,
  parseWeight,
  rankSuggestions,
  round,
  usualAmount,
  type FoodResponse,
  type Meal,
} from '@eats/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { BarcodeScanner } from './BarcodeScanner.tsx';
import { BottomBar, BottomBarSpacer } from './BottomBar.tsx';
import { Sheet } from './Sheet.tsx';
import { Button, Empty, ErrorNote, EstimatedMark, Field, Spinner } from './ui.tsx';
import { AddSplitButton } from './MealMenu.tsx';
import { AddPlate, SEGMENT, WeighList, WeightsInput } from './WeighIn.tsx';
import { api, ApiError } from '../lib/api.ts';
import {
  keys,
  useLogMutations,
  useProfile,
  useRecentFoods,
  useSuggestions,
} from '../lib/queries.ts';
import { MEAL_LABELS } from '../lib/labels.ts';
import { useWeighIn, type Slot } from '../lib/useWeighIn.ts';

/**
 * Search, scan, recents and the amount sheet -- everything needed to put a
 * food on the log. Results fill the screen and the controls sit in the fixed
 * bar under your thumb; which day and meal it all goes to is the page's to
 * show, and it passes them in.
 */
export function FoodPicker({
  date,
  meal,
  autoFocusToken,
  onDone,
}: {
  date: string;
  meal: Meal;
  /** Changing this refocuses the search field; undefined never focuses. */
  autoFocusToken?: string | number;
  onDone: () => void;
}) {
  const navigate = useNavigate();
  const searchRef = useRef<HTMLInputElement>(null);
  const weightsRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [scanning, setScanning] = useState(false);
  const [picked, setPicked] = useState<FoodResponse | null>(null);
  const weighIn = useWeighIn(date);

  /** Back to search, empty, ready for the next thing on the plate. */
  const toSearch = () => {
    setQuery('');
    searchRef.current?.focus();
  };

  const { addMany, remove } = useLogMutations(date);
  /** The last plate added, while it can still be undone. */
  const [last, setLast] = useState<{ entryIds: string[]; slots: Slot[] } | null>(null);

  /**
   * Picking a food. With nothing weighed this is the familiar amount sheet.
   * With a weight waiting, the food goes on that weight -- not on the log
   * yet -- and you are put straight back in an empty search: tapping a row
   * takes focus away from it, and the next food is the next thing you type.
   */
  const choose = (food: FoodResponse) => {
    if (!weighIn.take(food, guesses)) {
      setPicked(food);
      return;
    }
    setLast(null);
    toSearch();
  };

  /** The whole plate onto the log in one go, guesses and all. */
  const confirm = (slots: Slot[]) => {
    addMany.mutate(
      {
        entries: slots.map((s) => ({
          foodId: s.food!.id,
          grams: s.grams,
          meal,
          loggedOn: date,
        })),
      },
      {
        onSuccess: (entries) => {
          setLast({ entryIds: entries.map((e) => e.id), slots });
          weighIn.clear(slots);
        },
      },
    );
  };

  /** Not what you meant: off the log, and back on the plate to fix. */
  const undo = () => {
    if (!last) return;
    for (const id of last.entryIds) remove.mutate(id);
    weighIn.restore(last.slots);
    setLast(null);
    toSearch();
  };

  // What you are likely to reach for next, before you type anything: what
  // this meal usually has, what goes with what is on the plate already --
  // picked or logged -- and what fits the weights still waiting, a number
  // half typed included, so the list settles as you type it.
  const onPlate = weighIn.slots.flatMap((s) => (s.food ? [s.food.id] : []));
  const suggest = useSuggestions(meal, date, onPlate);
  const typing = parseWeight(weighIn.text);
  const open = weighIn.slots.filter((s) => !s.food);
  // What the open weights probably are. Worked out afresh from what is
  // picked, so filling one in updates the rest.
  const guesses = suggest.data
    ? guessFoods(suggest.data, open, onPlate)
    : new Map<string, FoodResponse>();
  // The row the next food goes to: the one you tapped, or the first with
  // neither a food nor a guess.
  const next =
    weighIn.tapped ?? open.find((s) => !guesses.has(s.id)) ?? open[0] ?? null;
  const waiting = [...open.map((s) => s.grams), ...(typing ? [typing] : [])];
  const activeIndex = Math.max(
    0,
    open.findIndex((s) => s.id === next?.id),
  );
  const suggested = suggest.data
    ? rankSuggestions(suggest.data, { grams: waiting, activeIndex, exclude: onPlate })
    : [];
  const suggestedIds = new Set(suggested.map((f) => f.id));
  const context = suggest.data?.context ?? [];
  // Ranked so what you eat at this meal is at the top of the list.
  const recent = useRecentFoods(meal);
  // Recents, less what is suggested above or already on the plate: nothing
  // listed twice.
  const otherRecent = (recent.data ?? []).filter(
    (f) => !suggestedIds.has(f.id) && !onPlate.includes(f.id),
  );

  // Runs again on every repeat tap, because the token changes each time.
  useEffect(() => {
    if (autoFocusToken === undefined) return;
    searchRef.current?.focus();
  }, [autoFocusToken]);

  // Trimmed, so "Lin " is the same search as "Lin" and not a second one.
  const debounced = useDebounced(query, 300).trim();
  const search = useQuery({
    queryKey: keys.search(debounced),
    queryFn: () => api.searchFoods(debounced),
    enabled: debounced.length >= 2,
  });

  // A new search, or back to suggestions, starts at the top: the list under
  // you has changed, and its best match is the first row.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [debounced]);

  // Resolving an Open Food Facts candidate is a second request: the search
  // index has names and barcodes but no nutrition data.
  const resolve = useMutation({
    mutationFn: async (barcode: string) => {
      const res = await api.barcode(barcode);
      if (res.status === 'ok') return res.food;
      // Everything Open Food Facts did have is worth carrying over, including
      // what it was missing: landing on a blank form with no explanation is
      // the part that makes a dud scan feel like a dead end.
      navigate(
        `/foods/new?barcode=${res.prefill.barcode}` +
          `&name=${encodeURIComponent(res.prefill.name)}` +
          `&brand=${encodeURIComponent(res.prefill.brand ?? '')}` +
          `&missing=${encodeURIComponent(res.prefill.missing.join(','))}` +
          (res.prefill.servingG ? `&serving=${res.prefill.servingG}` : '') +
          `&meal=${meal}&date=${date}`,
      );
      return null;
    },
    onSuccess: (food) => food && choose(food),
  });

  const manual = () => navigate(`/foods/new?meal=${meal}&date=${date}`);

  const controls = (
    <div className="space-y-2">
      {last && (
        <p role="status" className="flex min-h-11 items-center gap-2 text-[13px]">
          <span className="text-accent" aria-hidden>
            ✓
          </span>
          <span className="text-muted min-w-0 flex-1 truncate">
            {last.slots.length === 1 ? (
              <>
                <span className="nums text-ink">{round(last.slots[0]!.grams)} g</span>{' '}
                <span className="text-ink">{last.slots[0]!.food!.name}</span>
              </>
            ) : (
              <span className="text-ink">{last.slots.length} foods</span>
            )}{' '}
            added to {MEAL_LABELS[meal].toLowerCase()}
          </span>
          <button
            type="button"
            onClick={undo}
            className="text-accent min-h-11 shrink-0 px-1 font-medium underline underline-offset-4"
          >
            Undo
          </button>
        </p>
      )}
      {weighIn.slots.length > 0 && (
        <WeighList
          weighIn={weighIn}
          guesses={guesses}
          nextId={next?.id ?? null}
          onNext={toSearch}
        />
      )}
      <div className="flex gap-2">
        {/* Weights and search as one field in two parts: Enter on an empty
            weights half moves on to search, and Backspace on an empty
            search goes back to the weights. */}
        <div className="bg-raised border-line focus-within:border-accent flex min-w-0 flex-1 items-center overflow-hidden rounded-full border">
          <WeightsInput ref={weightsRef} weighIn={weighIn} onNext={toSearch} />
          <span aria-hidden className="bg-line h-6 w-px shrink-0" />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Backspace' && query === '') {
                e.preventDefault();
                weightsRef.current?.focus();
              }
            }}
            placeholder={next ? `${round(next.grams)} g of…` : 'Search…'}
            type="search"
            autoComplete="off"
            aria-label="Search foods"
            className={`${SEGMENT} min-w-0 flex-1 rounded-r-full pr-4 pl-3`}
          />
        </div>
        {/* Left of the scanner, so that when it goes after adding, a second
            tap lands in the search field and not on the camera. */}
        {weighIn.slots.length > 0 && (
          <AddPlate
            weighIn={weighIn}
            guesses={guesses}
            settling={suggest.isPlaceholderData}
            mealLabel={MEAL_LABELS[meal].toLowerCase()}
            pending={addMany.isPending}
            onConfirm={confirm}
          />
        )}
        <Button
          variant="ghost"
          onClick={() => setScanning(true)}
          aria-label="Scan a barcode"
          className="grid w-11 shrink-0 place-items-center px-0!"
        >
          <svg
            viewBox="0 0 24 24"
            className="size-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden
          >
            <path
              d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M11 8v8M15 8v8"
              strokeLinecap="round"
            />
          </svg>
        </Button>
      </div>
    </div>
  );

  // Both, not just the debounced copy: when a pick clears the search, the
  // list should go back to recents at once rather than 300 ms later.
  const searching = query.trim().length >= 2 && debounced.length >= 2;

  const results = searching ? (
    <SearchResults
      state={search}
      onPickLocal={choose}
      onPickOff={(barcode) => resolve.mutate(barcode)}
      onAddManually={manual}
    />
  ) : (
    <div className="space-y-5">
      {suggested.length > 0 && (
        <section>
          <h2 className="text-muted mb-2 truncate text-[13px] font-medium">
            {context.length === 0
              ? `Usual for ${MEAL_LABELS[meal].toLowerCase()}`
              : context.length === 1
                ? `Goes with ${context[0]!.name}`
                : `Goes with this ${MEAL_LABELS[meal].toLowerCase()}`}
          </h2>
          <FoodList foods={suggested} onPick={choose} showUsual={waiting.length > 0} />
        </section>
      )}
      {/* Hidden when everything in it is already listed above. */}
      {(recent.isPending || recent.data?.length === 0 || otherRecent.length > 0) && (
        <section>
          <h2 className="text-muted mb-2 text-[13px] font-medium">
            Recent · {MEAL_LABELS[meal]} first
          </h2>
          {recent.isPending && <Spinner />}
          {recent.data?.length === 0 && (
            <Empty title="Nothing logged yet">
              Search, scan a barcode, or add a food yourself.
            </Empty>
          )}
          <FoodList foods={otherRecent} onPick={choose} />
        </section>
      )}
    </div>
  );

  return (
    <>
      {resolve.isPending && <Spinner label="Looking it up…" />}
      {resolve.error instanceof ApiError && (
        <ErrorNote>{resolve.error.message}</ErrorNote>
      )}
      {addMany.error instanceof ApiError && (
        <ErrorNote>{addMany.error.message}</ErrorNote>
      )}

      {results}

      <BottomBarSpacer />
      <BottomBar>{controls}</BottomBar>

      {scanning && (
        <BarcodeScanner
          onClose={() => setScanning(false)}
          onFound={(code) => {
            setScanning(false);
            resolve.mutate(code);
          }}
        />
      )}

      {picked && (
        <QuantitySheet
          food={picked}
          date={date}
          initialMeal={meal}
          onClose={() => setPicked(null)}
          onDone={() => {
            setPicked(null);
            onDone();
          }}
        />
      )}
    </>
  );
}

function SearchResults({
  state,
  onPickLocal,
  onPickOff,
  onAddManually,
}: {
  state: ReturnType<typeof useQuery<Awaited<ReturnType<typeof api.searchFoods>>>>;
  onPickLocal: (f: FoodResponse) => void;
  onPickOff: (barcode: string) => void;
  onAddManually: () => void;
}) {
  // Only consulted when nothing was found: a search that worked does not
  // need to explain itself.
  const profile = useProfile();

  if (state.isPending) return <Spinner />;
  if (state.isError) return <ErrorNote>Search failed. Try again.</ErrorNote>;
  const data = state.data;
  if (!data) return null;

  const nothing = data.local.length === 0 && data.off.length === 0;
  if (nothing)
    return (
      <Empty title="No matches">
        <p className="mb-3">Try a shorter search, or enter it yourself.</p>
        {profile.data && !(profile.data.useOff && profile.data.useSlv) && (
          <p className="text-faint mb-3 text-xs">
            Some food sources are switched off in Settings, so this searched
            {profile.data.useOff
              ? ' your own foods and Open Food Facts'
              : profile.data.useSlv
                ? ' your own foods and Livsmedelsverket'
                : ' only your own foods'}
            .
          </p>
        )}
        {/* Offered here as well as in the bar, because a search that found
            nothing is exactly when you want it. */}
        <Button variant="ghost" onClick={onAddManually}>
          Add a new food
        </Button>
      </Empty>
    );

  return (
    <div className="space-y-5">
      {data.local.length > 0 && (
        <section>
          <h2 className="text-muted mb-2 text-[13px] font-medium">Your foods</h2>
          <FoodList foods={data.local} onPick={onPickLocal} />
        </section>
      )}
      {data.off.length > 0 && (
        <section>
          <h2 className="text-muted mb-2 text-[13px] font-medium">Open Food Facts</h2>
          <ul className="divide-line divide-y">
            {data.off.map((c) => (
              <li key={c.barcode}>
                <button
                  type="button"
                  onClick={() => onPickOff(c.barcode)}
                  className={ROW}
                >
                  <FoodName name={c.name} brand={c.brand} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {data.offUnavailable && (
        <p className="text-faint text-xs">
          Open Food Facts didn't respond, so only your own foods are shown.
        </p>
      )}
    </div>
  );
}

/**
 * One row of either list: one line, name then brand, cut short rather than
 * wrapped so every row is the same height and the list scans straight down.
 * 48px tall, comfortably over the smallest a thumb can hit reliably.
 *
 * Open rows with a rule between them, like the day on Today and the list on
 * Foods, rather than a box each: on the grid paper a stack of filled boxes
 * read as a different app.
 */
const ROW =
  'press active:bg-raised flex min-h-12 w-full items-center rounded-lg px-1 text-left';

/** "Bregott · Arla" on a single line; the brand gives way first. */
function FoodName({
  name,
  brand,
  estimated = false,
}: {
  name: string;
  brand: string | null;
  estimated?: boolean;
}) {
  return (
    <span className="flex min-w-0 items-baseline gap-1.5 text-sm">
      <span className="text-ink truncate">
        {name}
        <EstimatedMark show={estimated} />
      </span>
      {brand && <span className="text-faint min-w-0 shrink-[2] truncate">{brand}</span>}
    </span>
  );
}

function FoodList({
  foods,
  onPick,
  showUsual = false,
}: {
  foods: FoodResponse[];
  onPick: (f: FoodResponse) => void;
  /** With weights waiting, how much you usually have, to match them against. */
  showUsual?: boolean;
}) {
  return (
    <ul className="divide-line divide-y">
      {foods.map((f) => {
        const usual = showUsual ? usualAmount(f) : null;
        return (
          <li key={f.id}>
            <button type="button" onClick={() => onPick(f)} className={`${ROW} gap-3`}>
              <FoodName name={f.name} brand={f.brand} estimated={f.estimated} />
              {usual !== null && (
                <span className="text-faint nums ml-auto shrink-0 text-[13px]">
                  ~{round(usual)} g
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function QuantitySheet({
  food,
  date,
  initialMeal,
  onClose,
  onDone,
}: {
  food: FoodResponse;
  date: string;
  initialMeal: Meal;
  onClose: () => void;
  onDone: () => void;
}) {
  const navigate = useNavigate();
  // A food with a portion saved is nearly always eaten by the portion -- one
  // slice, one tub, one scoop -- so offer that. 100 g is the fallback for
  // foods that have no portion worth naming.
  const [grams, setGrams] = useState(
    food.servings[0] ? String(round(food.servings[0].grams)) : '100',
  );
  /**
   * The portion being counted, and how many of it -- two biscuits, three
   * slices. Kept as typed, so a half-typed count is not snapped back while
   * you type it. Typing grams yourself leaves portions behind.
   */
  const [portion, setPortion] = useState<{ id: string; count: string } | null>(
    food.servings[0] ? { id: food.servings[0].id, count: '1' } : null,
  );
  const serving = food.servings.find((s) => s.id === portion?.id);
  const { add } = useLogMutations(date);

  /**
   * n of a portion -- the chosen one, unless another is given; grams follow
   * whenever n is a usable number.
   */
  const setCount = (count: string, of = serving) => {
    if (!of) return;
    setPortion({ id: of.id, count });
    const n = Number.parseFloat(count.replace(',', '.'));
    if (Number.isFinite(n) && n > 0) setGrams(String(round(n * of.grams)));
  };
  const counted = Number.parseFloat((portion?.count ?? '').replace(',', '.'));
  // Stepping from 1.5 goes to the whole number either side, not to 2.5.
  const step = (by: 1 | -1) => {
    const n = Number.isFinite(counted) ? counted : 1;
    const next = by > 0 ? Math.floor(n) + 1 : Math.max(1, Math.ceil(n) - 1);
    setCount(String(next));
  };

  const value = Number.parseFloat(grams.replace(',', '.'));
  const valid = Number.isFinite(value) && value > 0;
  const factor = valid ? value / 100 : 0;

  return (
    <Sheet
      title={food.name}
      titleMark={<EstimatedMark show={food.estimated} />}
      onClose={onClose}
    >
      <div className="space-y-4">
        <Field
          label="Amount"
          value={grams}
          onChange={(e) => {
            setGrams(e.target.value);
            setPortion(null);
          }}
          // Selected rather than cleared, so the number is still there to
          // nudge up or down from, while typing replaces it outright.
          autoSelect
          inputMode="decimal"
          suffix="g"
          autoFocus
          invalid={grams !== '' && !valid}
        />

        {/* The chosen portion counts itself: step it with − and +, or tap
            the number and type one -- 2, or 1,5 for half again. The others
            stay plain chips; tapping one switches to it, at one. */}
        {food.servings.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {food.servings.map((s) =>
              serving?.id === s.id && portion ? (
                <div
                  key={s.id}
                  role="group"
                  aria-label={`${s.label}, ${round(s.grams)} g each`}
                  className="border-accent bg-accent-soft text-accent flex min-h-11 items-center rounded-full border text-[13px] font-medium"
                >
                  <button
                    type="button"
                    onClick={() => step(-1)}
                    disabled={Number.isFinite(counted) && counted <= 1}
                    aria-label="One fewer"
                    className="grid size-11 shrink-0 place-items-center rounded-full text-lg active:bg-accent/15 disabled:opacity-40"
                  >
                    −
                  </button>
                  <input
                    value={portion.count}
                    onChange={(e) => setCount(e.target.value)}
                    onFocus={(e) => e.target.select()}
                    inputMode="decimal"
                    aria-label={`Number of ${s.label}`}
                    aria-invalid={!(counted > 0) || undefined}
                    className={`bg-raised text-ink nums focus:border-accent h-8 w-10 rounded-lg border text-center focus:outline-none ${
                      counted > 0 ? 'border-line' : 'border-danger'
                    }`}
                  />
                  <span className="px-1.5 whitespace-nowrap">
                    × {s.label} · {round(s.grams)} g
                  </span>
                  <button
                    type="button"
                    onClick={() => step(1)}
                    aria-label="One more"
                    className="grid size-11 shrink-0 place-items-center rounded-full text-lg active:bg-accent/15"
                  >
                    +
                  </button>
                </div>
              ) : (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={false}
                  onClick={() => setCount('1', s)}
                  className="border-line text-muted active:bg-surface rounded-full border px-3 py-1.5 text-[13px]"
                >
                  {s.label} · {round(s.grams)} g
                </button>
              ),
            )}
          </div>
        )}

        <div className="bg-surface space-y-2 rounded-xl p-3">
          <p className="text-muted text-center text-[11px] font-medium">
            {!valid || (portion && !(counted > 0))
              ? 'Enter an amount'
              : serving && counted !== 1
                ? `In ${round(counted)} × ${serving.label} · ${round(value)} g`
                : `In ${round(value)} g`}
          </p>
          <dl className="figure grid grid-cols-4 gap-2 text-center">
            {[
              ['kcal', Math.round(food.kcal100g * factor)],
              ['protein', round(food.protein100g * factor)],
              ['carbs', round(food.carbs100g * factor)],
              ['fat', round(food.fat100g * factor)],
            ].map(([label, v]) => (
              <div key={label}>
                <dt className="text-faint text-[11px]">{label}</dt>
                <dd className="text-ink text-sm font-medium">{v}</dd>
              </div>
            ))}
          </dl>

          {/* The basis for the figures above. Without it there is no way to
              tell whether 297 kcal is the food or the portion. */}
          <p className="text-faint nums border-line border-t pt-2 text-center text-[11px]">
            Per 100 g: {Math.round(food.kcal100g)} kcal · {round(food.protein100g)} g
            protein · {round(food.carbs100g)} g carbs · {round(food.fat100g)} g fat
            {food.estimated && (
              <>
                <br />
                <span className="text-accent">*</span> Estimated, not from a label
              </>
            )}
          </p>
        </div>

        {add.error instanceof ApiError && <ErrorNote>{add.error.message}</ErrorNote>}

        <AddSplitButton
          meal={initialMeal}
          label={(m) => `Add to ${m}`}
          disabled={!valid || (portion !== null && !(counted > 0))}
          pending={add.isPending}
          onAdd={(to) =>
            add.mutate(
              { foodId: food.id, grams: value, meal: to, loggedOn: date },
              { onSuccess: onDone },
            )
          }
        />

        {/* Only your own foods are editable: the other sources are shared
            reference data, and this is where you notice a value is wrong. */}
        {food.source === 'custom' && (
          <button
            type="button"
            onClick={() => navigate(`/foods/${food.id}/edit?date=${date}`)}
            className="text-muted min-h-11 w-full text-center text-[13px] underline underline-offset-4"
          >
            Edit this food
          </button>
        )}
      </div>
    </Sheet>
  );
}

/** Lunch at midday, dinner in the evening -- saves a tap most of the time. */
function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}
