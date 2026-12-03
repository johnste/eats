import { round } from '@eats/shared';

/**
 * Which measure the day is currently being read in terms of. Chosen in the
 * summary and applied down the whole screen, so "where is my protein coming
 * from" is answered by the list you are already looking at.
 */
export type MacroFocus = 'kcal' | 'proteinG' | 'carbsG' | 'fatG';

export const MACRO_META: Record<
  MacroFocus,
  { label: string; color: string; unit: string }
> = {
  kcal: { label: 'Calories', color: 'var(--color-mark)', unit: 'kcal' },
  proteinG: { label: 'Protein', color: 'var(--color-protein)', unit: 'g' },
  carbsG: { label: 'Carbs', color: 'var(--color-carbs)', unit: 'g' },
  fatG: { label: 'Fat', color: 'var(--color-fat)', unit: 'g' },
};

/**
 * Where a food's energy comes from, as one small strip.
 *
 * Split by calories rather than by grams: a gram of fat carries nine and a
 * gram of carbohydrate four, so grams would draw an oat as mostly carbohydrate
 * and an olive oil as mostly nothing.
 *
 * There is no legend here because the summary at the top of the same screen
 * is one -- it names all three in these colours. The label carries the
 * numbers for anyone who cannot use the colours.
 */
export function MacroSplit({
  proteinG,
  carbsG,
  fatG,
  className = '',
}: {
  proteinG: number;
  carbsG: number;
  fatG: number;
  className?: string;
}) {
  const parts = [
    { key: 'proteinG' as const, kcal: proteinG * 4 },
    { key: 'carbsG' as const, kcal: carbsG * 4 },
    { key: 'fatG' as const, kcal: fatG * 9 },
  ];
  const total = parts.reduce((a, p) => a + p.kcal, 0);
  if (total <= 0) return null;

  const shares = parts.map((p) => ({ ...p, pct: Math.round((p.kcal / total) * 100) }));

  return (
    <span
      role="img"
      aria-label={shares
        .map((p) => `${p.pct}% ${MACRO_META[p.key].label.toLowerCase()}`)
        .join(', ')}
      // gap-0.5 is the 2px of surface between segments that keeps two
      // adjacent fills from reading as one.
      className={`flex h-1 gap-0.5 overflow-hidden ${className}`}
    >
      {shares
        .filter((p) => p.pct > 0)
        .map((p) => (
          <span
            key={p.key}
            className="block rounded-full"
            style={{ flexGrow: p.pct, background: MACRO_META[p.key].color }}
          />
        ))}
    </span>
  );
}

/**
 * A track and how much of it is filled. Scaled rather than given a width, so
 * a change is drawn by the compositor without laying the page out again.
 */
function Meter({
  fill,
  color,
  className,
}: {
  fill: number;
  color: string;
  className: string;
}) {
  return (
    <span className={`bg-line block w-full overflow-hidden rounded-full ${className}`}>
      <span
        className="block h-full w-full origin-left transition-transform duration-200 ease-(--ease-out)"
        style={{
          transform: `scaleX(${Math.max(0, Math.min(fill, 1))})`,
          background: color,
        }}
      />
    </span>
  );
}

/**
 * One macro: its name, how much, and a bar towards the target. Over a budget
 * the bar and figure take the warning colour; protein is a floor, so passing
 * it is fine.
 */
function MacroTile({
  label,
  value,
  target,
  scale,
  color,
  warnOver,
  selected,
  onSelect,
}: {
  label: string;
  value: number;
  target: number | null;
  /** What a full bar stands for: the target, or the day's largest. */
  scale: number;
  color: string;
  warnOver: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const over = warnOver && target !== null && value > target;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={
        target === null
          ? `${label}: ${round(value)} g`
          : `${label}: ${round(value)} of ${round(target)} g`
      }
      className={`press min-w-0 rounded-xl px-2.5 py-2.5 text-left ${
        selected ? 'bg-raised' : ''
      }`}
    >
      <span
        className={`block truncate text-[13px] ${selected ? 'text-ink' : 'text-muted'}`}
      >
        {label}
      </span>
      <span
        className={`figure mt-0.5 mb-2 block text-[15px] whitespace-nowrap ${
          over ? 'text-danger' : 'text-ink'
        }`}
      >
        {round(value)}
        <span className="text-faint text-[11px]">
          {target !== null && `/${round(target)}`} g
        </span>
      </span>
      <Meter
        fill={scale > 0 ? value / scale : 0}
        color={over ? 'var(--color-danger)' : color}
        className="h-1.5"
      />
    </button>
  );
}

const MACROS = ['proteinG', 'carbsG', 'fatG'] as const;

/**
 * Calories are the headline, so they get the large figure and the wide bar;
 * the macros stand underneath, side by side, to be compared with each other.
 */
export function DaySummary({
  totals,
  goal,
  maintenance,
  focus,
  onFocus,
}: {
  totals: { kcal: number; proteinG: number; carbsG: number; fatG: number };
  goal: { calories: number; proteinG: number; carbsG: number; fatG: number } | null;
  /** What holds your weight steady; null when it cannot be worked out. */
  maintenance: number | null;
  focus: MacroFocus;
  onFocus: (focus: MacroFocus) => void;
}) {
  const kcal = Math.round(totals.kcal);
  const target = goal?.calories ?? null;
  const remaining = target === null ? null : Math.round(target - kcal);
  const overGoal = target !== null && kcal > target;
  const overMaintenance = maintenance !== null && kcal > maintenance;

  // Passing the goal is not the failure; passing maintenance is. A day over
  // target but under maintenance still moves the weight in the right
  // direction, just more slowly, so it is reported rather than flagged.
  // Without a maintenance figure there is no second line to fall back on,
  // and over target is all that can be said.
  const alarmed = maintenance === null ? overGoal : overMaintenance;

  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <p className="figure text-ink text-4xl leading-none font-medium">
          {kcal}
          <span className="text-muted ml-1.5 text-sm font-normal">
            {target === null ? 'kcal' : `/ ${target} kcal`}
          </span>
        </p>
        {remaining !== null && (
          <div className="shrink-0 text-right">
            <p
              className={`figure text-[13px] font-medium ${
                alarmed ? 'text-danger' : 'text-muted'
              }`}
            >
              {remaining < 0 ? `${Math.abs(remaining)} over goal` : `${remaining} left`}
            </p>
            {overGoal && maintenance !== null && (
              <p
                className={`figure text-[11px] ${
                  overMaintenance ? 'text-danger' : 'text-faint'
                }`}
              >
                {overMaintenance
                  ? `${kcal - maintenance} over maintenance`
                  : `${maintenance - kcal} under maintenance`}
              </p>
            )}
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => onFocus('kcal')}
        aria-pressed={focus === 'kcal'}
        // Padding, not a taller bar: the mark stays 8px while the thing
        // your thumb has to find is 44.
        // 18px either side of an 8px bar is exactly 44.
        className="block w-full py-[18px]"
        aria-label={
          target === null
            ? `${kcal} calories, no goal set`
            : `${kcal} of ${target} calories` +
              (overGoal && maintenance !== null
                ? overMaintenance
                  ? `, ${kcal - maintenance} over maintenance`
                  : `, still ${maintenance - kcal} under maintenance`
                : '')
        }
      >
        <Meter
          fill={target && target > 0 ? kcal / target : 0}
          color={alarmed ? 'var(--color-danger)' : 'var(--color-mark)'}
          className="h-2"
        />
      </button>

      <div className="-mx-2.5 grid grid-cols-3 gap-1">
        {MACROS.map((key) => (
          <MacroTile
            key={key}
            label={MACRO_META[key].label}
            value={totals[key]}
            target={goal?.[key] ?? null}
            // Without targets the bars are drawn against each other, so
            // they still say which of the three the day leaned on.
            scale={goal?.[key] ?? Math.max(...MACROS.map((k) => totals[k]), 1)}
            color={MACRO_META[key].color}
            warnOver={key !== 'proteinG'}
            selected={focus === key}
            onSelect={() => onFocus(key)}
          />
        ))}
      </div>
    </div>
  );
}
