import { round, type FoodResponse } from '@eats/shared';
import { useRef, type Ref } from 'react';
import type { Slot, WeighIn } from '../lib/useWeighIn.ts';
import { Button, EstimatedMark } from './ui.tsx';

/**
 * Where weights go in: the first segment of the field it shares with search.
 * The numbers it holds move out into the list above as soon as each one is
 * finished. Unstyled on its own -- the field around it draws the border.
 */
export function WeightsInput({
  weighIn,
  onNext,
  ref,
}: {
  weighIn: WeighIn;
  /** Done typing weights: go and find the foods. */
  onNext: () => void;
  ref?: Ref<HTMLInputElement>;
}) {
  return (
    <input
      ref={ref}
      value={weighIn.text}
      onChange={(e) => weighIn.setText(e.target.value)}
      onKeyDown={(e) => {
        // Enter is the separator every keypad has; Android's number pad
        // often has no space key at all.
        if (e.key === 'Enter') {
          e.preventDefault();
          // Enter after a number finishes it; Enter on an empty field
          // means that was the last one, so on to search.
          if (weighIn.text.trim() === '') onNext();
          else weighIn.commit();
        } else if (e.key === 'Backspace' && weighIn.text === '') {
          weighIn.removeLastSlot();
        }
      }}
      onBlur={() => weighIn.commit()}
      inputMode="decimal"
      enterKeyHint="next"
      autoComplete="off"
      aria-label="Weights in grams, separated by spaces"
      placeholder="45 13 12"
      className={`${SEGMENT} nums w-24 shrink-0 rounded-l-full pr-2 pl-4`}
    />
  );
}

/**
 * One segment of the fused weights-and-search field: no border of its own,
 * and a faint tint on whichever half has the cursor, so it is plain where
 * the next keystroke goes.
 */
export const SEGMENT =
  'text-ink placeholder:text-faint focus:bg-accent-soft/50 min-h-11 bg-transparent focus:outline-none';

/**
 * The plate being put together. A weight with its food picked is settled, so
 * it shrinks to a pill, two to a line; one still waiting keeps a
 * row of its own. The active one is where the next food you pick goes; tap
 * any other to send it there instead, which also swaps out a food picked by
 * mistake.
 *
 * A row without a food may show a guess, fainter and with a question mark.
 * Tap it and pick something else to overrule it.
 *
 * Nothing here is on the log yet. The button under the list adds the lot at
 * once, guesses included, and only when every weight has one or the other.
 */
export function WeighList({
  weighIn,
  guesses,
  settling,
  nextId,
  mealLabel,
  pending,
  onNext,
  onConfirm,
}: {
  weighIn: WeighIn;
  /** What the open weights probably are, by slot id. */
  guesses: ReadonlyMap<string, FoodResponse>;
  /** The guesses are about to be worked out again. */
  settling: boolean;
  /** The row the next food goes to. */
  nextId: string | null;
  /** "breakfast", for the button. */
  mealLabel: string;
  pending: boolean;
  onNext: () => void;
  onConfirm: (slots: Slot[]) => void;
}) {
  const filled = weighIn.slots.map((s) => {
    const food = s.food ?? guesses.get(s.id);
    return food ? { ...s, food } : s;
  });
  const picked = weighIn.slots.filter((s) => s.food);
  const waiting = weighIn.slots.filter((s) => !s.food);
  const open = filled.filter((s) => !s.food).length;
  const guessed = waiting.filter((s) => guesses.has(s.id)).length;

  // What the list said when the button went down. Leaving the weights field
  // finishes a half-typed number, and a fresh guess can land at any moment;
  // either would otherwise add something you had not seen.
  const shown = filled.map((s) => `${s.id}:${s.food?.id}`).join();
  const pressed = useRef<string | null>(null);
  return (
    <div className="space-y-2">
      <div className="max-h-[35vh] space-y-2 overflow-y-auto">
        {picked.length > 0 && (
          <ul aria-label="Picked, not added yet" className="grid grid-cols-2 gap-1.5">
            {picked.map((s) => {
              const active = nextId === s.id;
              return (
                <li
                  key={s.id}
                  className={`flex min-w-0 items-center rounded-full border text-[13px] last:odd:col-span-2 ${
                    active ? 'border-accent bg-accent-soft' : 'border-line'
                  }`}
                >
                  <button
                    type="button"
                    aria-pressed={active}
                    title={s.food?.name}
                    onClick={() => {
                      weighIn.activate(s.id);
                      onNext();
                    }}
                    className="flex min-h-9 min-w-0 flex-1 items-center gap-1.5 pl-3 text-left"
                  >
                    <span
                      className={`nums shrink-0 font-medium ${
                        active ? 'text-accent' : 'text-ink'
                      }`}
                    >
                      {round(s.grams)} g
                    </span>
                    <span className="text-muted truncate">{s.food?.name}</span>
                    <EstimatedMark show={s.food?.estimated ?? false} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${round(s.grams)} g of ${s.food?.name}`}
                    onClick={() => weighIn.removeSlot(s.id)}
                    className="text-muted grid size-9 shrink-0 place-items-center text-[15px] leading-none"
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {waiting.length > 0 && (
          <ul aria-label="Weighed, waiting for a food" className="divide-line divide-y">
            {waiting.map((s) => {
              const active = nextId === s.id;
              const guess = guesses.get(s.id);
              return (
                <li
                  key={s.id}
                  className={`flex items-center rounded-lg ${active ? 'bg-accent-soft' : ''}`}
                >
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      weighIn.activate(s.id);
                      // Choosing where the next food goes is choosing to go and
                      // find it.
                      onNext();
                    }}
                    className="flex min-h-11 min-w-0 flex-1 items-center gap-3 px-2 text-left text-sm"
                  >
                    <span
                      className={`nums w-14 shrink-0 text-right font-medium ${
                        active ? 'text-accent' : 'text-ink'
                      }`}
                    >
                      {round(s.grams)} g
                    </span>
                    {guess ? (
                      <span className="text-muted truncate italic">
                        {guess.name}
                        <EstimatedMark show={guess.estimated} />?
                        <span className="sr-only"> (a guess)</span>
                      </span>
                    ) : (
                      <span className={active ? 'text-accent' : 'text-faint'}>
                        {active ? 'Pick a food…' : 'No food yet'}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${round(s.grams)} g`}
                    onClick={() => weighIn.removeSlot(s.id)}
                    className="text-muted grid size-11 shrink-0 place-items-center text-[15px] leading-none"
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <Button
        className="w-full"
        disabled={open > 0 || pending || (guessed > 0 && settling)}
        onPointerDown={() => {
          pressed.current = shown;
        }}
        onClick={() => {
          const before = pressed.current;
          pressed.current = null;
          // Null is a keyboard press, with no time for the list to change.
          if (before === null || before === shown) onConfirm(filled);
        }}
      >
        {open > 0
          ? `Pick ${open === 1 ? 'one more food' : `${open} more foods`}`
          : `Add ${weighIn.slots.length === 1 ? 'it' : `all ${weighIn.slots.length}`} to ${mealLabel}${
              guessed > 0 ? ` · ${guessed} guessed` : ''
            }`}
      </Button>
    </div>
  );
}
