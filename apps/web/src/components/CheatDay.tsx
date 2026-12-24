import { useRef, useState } from 'react';
import { ApiError } from '../lib/api.ts';
import { useSetCheatDay } from '../lib/queries.ts';
import { Sheet } from './Sheet.tsx';
import { Button, Card, ErrorNote, Toggle } from './ui.tsx';

/** Two taps closer together than this are one gesture. */
const DOUBLE_TAP_MS = 400;

const messageOf = (err: unknown) =>
  err instanceof ApiError ? err.message : "Couldn't save that.";

/**
 * On a cheat day, in place of the day's summary: says what the day is, so a
 * skipped day never looks like a forgotten one, with the switch to count it
 * again. That needs no confirming, because nothing is lost.
 */
export function CheatDayCard({
  date,
  hasEntries,
}: {
  date: string;
  hasEntries: boolean;
}) {
  const set = useSetCheatDay(date);
  return (
    <Card>
      <div className="mb-3 py-4 text-center">
        <p className="text-accent text-2xl font-semibold">Cheat day</p>
        <p className="text-muted mt-1 text-[13px]">
          Skipped on purpose.{' '}
          {hasEntries
            ? "What's logged below is kept, but not counted."
            : 'Nothing to log, nothing counted.'}
        </p>
      </div>
      <Toggle
        label="Cheat day"
        hint="Turn off to count this day again"
        checked
        disabled={set.isPending}
        onChange={() => set.mutate(false)}
      />
      {set.isError && <ErrorNote>{messageOf(set.error)}</ErrorNote>}
    </Card>
  );
}

/**
 * The swipe hint, which tapped twice offers to make this a cheat day. Hidden
 * on purpose: a day off should be something you go looking for, not something
 * the app suggests every time you scroll down.
 *
 * Taps are timed here rather than left to dblclick, which phones do not all
 * send.
 */
export function SwipeHint({ date, hasEntries }: { date: string; hasEntries: boolean }) {
  const [asking, setAsking] = useState(false);
  const lastTap = useRef(-Infinity);
  const set = useSetCheatDay(date);

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          const double = e.timeStamp - lastTap.current < DOUBLE_TAP_MS;
          lastTap.current = double ? -Infinity : e.timeStamp;
          if (!double) return;
          set.reset();
          setAsking(true);
        }}
        className="text-faint mx-auto block min-h-11 touch-manipulation px-4 text-[11px] select-none"
      >
        Swipe to change day
      </button>

      {asking && (
        <Sheet title="Make this a cheat day?" onClose={() => setAsking(false)}>
          <p className="text-muted mb-4 text-sm">
            Are you sure? The day will be marked as skipped and left out of your
            averages and charts.{' '}
            {hasEntries && "What you've already logged is kept, but won't count. "}
            You can turn it off again whenever you like.
          </p>
          {set.isError && <ErrorNote>{messageOf(set.error)}</ErrorNote>}
          <div className="mt-4 flex gap-2">
            <Button
              variant="ghost"
              className="flex-1"
              disabled={set.isPending}
              onClick={() => setAsking(false)}
            >
              Cancel
            </Button>
            <Button
              className="flex-1"
              disabled={set.isPending}
              onClick={() => set.mutate(true, { onSuccess: () => setAsking(false) })}
            >
              Yes, cheat day
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}
