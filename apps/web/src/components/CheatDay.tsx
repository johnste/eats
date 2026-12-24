import { useState } from 'react';
import { ApiError } from '../lib/api.ts';
import { useSetCheatDay } from '../lib/queries.ts';
import { Sheet } from './Sheet.tsx';
import { Button, Card, ErrorNote, Toggle } from './ui.tsx';

/**
 * The switch that takes a day out of the count. Turning it on asks first,
 * since it should be a decision and not a slip; turning it off just does it,
 * because nothing is lost either way.
 *
 * On, it takes the place of the day's summary and says what the day is, so a
 * skipped day never looks like a forgotten one.
 */
export function CheatDay({
  date,
  on,
  hasEntries,
}: {
  date: string;
  on: boolean;
  hasEntries: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const set = useSetCheatDay(date);
  const error = set.isError && (
    <ErrorNote>
      {set.error instanceof ApiError ? set.error.message : "Couldn't save that."}
    </ErrorNote>
  );

  return (
    <Card className={on ? undefined : 'py-2'}>
      {on && (
        <div className="mb-3 py-4 text-center">
          <p className="text-accent text-2xl font-semibold">Cheat day</p>
          <p className="text-muted mt-1 text-[13px]">
            Skipped on purpose.{' '}
            {hasEntries
              ? "What's logged below is kept, but not counted."
              : 'Nothing to log, nothing counted.'}
          </p>
        </div>
      )}
      <Toggle
        label="Cheat day"
        hint={
          on ? 'Turn off to count this day again' : 'Skip this day in your statistics'
        }
        checked={on}
        disabled={set.isPending}
        onChange={(next) => {
          set.reset();
          if (next) setAsking(true);
          else set.mutate(false);
        }}
      />
      {!asking && error}

      {asking && (
        <Sheet title="Are you sure?" onClose={() => setAsking(false)}>
          <p className="text-muted mb-4 text-sm">
            This day will be marked as a cheat day and left out of your averages and
            charts.{' '}
            {hasEntries && "What you've already logged is kept, but won't count. "}
            You can turn it off again whenever you like.
          </p>
          {error}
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
    </Card>
  );
}
