import { useCallback, useEffect, useRef, useState } from 'react';

export interface PollingResult<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  lastUpdated: Date | null;
  refresh: () => void;
}

export function usePolling<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  intervalMs: number,
  deps: unknown[] = []
): PollingResult<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    let timer: number | null = null;
    let inFlight = false;

    const run = async (initial: boolean): Promise<void> => {
      if (inFlight || disposed) return;
      inFlight = true;
      if (initial) setLoading(true);
      try {
        const result = await fetcherRef.current(controller.signal);
        if (disposed) return;
        setData(result);
        setError(null);
        setLastUpdated(new Date());
      } catch (err) {
        if (disposed) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Unable to load data.');
      } finally {
        inFlight = false;
        if (!disposed) setLoading(false);
      }
    };

    void run(true);

    if (intervalMs > 0) {
      const schedule = (): void => {
        if (disposed) return;
        timer = window.setTimeout(() => {
          if (document.hidden) {
            schedule();
            return;
          }
          void run(false).finally(schedule);
        }, intervalMs);
      };
      schedule();
    }

    const onVisibility = (): void => {
      if (!document.hidden) void run(false);
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      controller.abort();
      if (timer) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, intervalMs, refreshToken]);

  const refresh = useCallback(() => setRefreshToken((value) => value + 1), []);

  return { data, error, loading, lastUpdated, refresh };
}

export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · LCCG-LB`;
  }, [title]);
}
