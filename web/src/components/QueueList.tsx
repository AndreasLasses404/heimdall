import { api } from '../api.ts';
import type { TaskWithSpend } from '../api.ts';
import { taskLabel } from '../tasks.ts';

/** The queued tasks in Thor's order, each movable up or down. `queue` must already be in queue order. */
export function QueueList({ queue, onChanged, onError }: { queue: TaskWithSpend[]; onChanged: () => void; onError: (message: string) => void }) {
  const move = (i: number, d: number) => {
    const ids = queue.map((t) => t.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    api.reorder(ids).then(onChanged).catch((e: Error) => onError(e.message));
  };
  if (queue.length === 0) return <p className="muted">Queue is empty.</p>;
  return (
    <>
      {queue.map((t, i) => (
        <div key={t.id} className="item">
          <span>{i + 1}.</span> <a href={`#/task/${t.id}`}>{taskLabel(t)}</a>
          <button aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>Up</button>
          <button aria-label="Move down" disabled={i === queue.length - 1} onClick={() => move(i, 1)}>Down</button>
        </div>
      ))}
    </>
  );
}
