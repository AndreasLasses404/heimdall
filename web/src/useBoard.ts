import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import type { Board, BoardQuery } from './api.ts';
import { useEventStream } from './ws.ts';

export type BoardSection = 'skuld' | 'verdandi' | 'urd';
const POLL_MS = 5000; // picks up cards the CLI added while the server was running
const PAGE = 50;
const MAX_PAGE = 200;

/** Urd's Well: the board for one repo (or all), kept fresh by polling while visible and on task state events. */
export function useBoard(repo?: string): { board: Board | undefined; error: string; refresh: () => void; more: (section: BoardSection) => void } {
  const [board, setBoard] = useState<Board>();
  const [error, setError] = useState('');
  const loaded = useRef(0); // most items loaded in any section: a refresh keeps "Show more" pages (up to MAX_PAGE)
  const base: BoardQuery = repo ? { repo } : {};

  const refresh = useCallback(() => {
    const limit = Math.min(MAX_PAGE, loaded.current);
    api.board({ ...(repo ? { repo } : {}), ...(limit > PAGE ? { limit } : {}) })
      .then((b) => { setBoard(b); setError(''); })
      .catch((e: Error) => setError(e.message));
  }, [repo]);

  useEffect(() => { loaded.current = 0; refresh(); }, [refresh]);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);
  useEventStream((ev) => { if (ev.kind === 'state') refresh(); });
  useEffect(() => {
    if (board) loaded.current = Math.max(board.skuld.items.length, board.verdandi.items.length, board.urd.items.length);
  }, [board]);

  const more = (section: BoardSection) => {
    const cursor = board?.[section].nextCursor;
    if (!cursor) return;
    api.board({ ...base, [`${section}Cursor`]: cursor })
      .then((next) => setBoard((cur) => {
        if (!cur) return next;
        const page = next[section];
        return { ...cur, [section]: { ...cur[section], ...page, items: [...cur[section].items, ...page.items], nextCursor: page.nextCursor } };
      }))
      .catch((e: Error) => setError(e.message));
  };

  return { board, error, refresh, more };
}
