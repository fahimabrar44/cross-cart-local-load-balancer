const API_ROOT = (
  import.meta.env.VITE_ADMIN_API_ROOT || '/lb/admin'
).replace(/\/+$/, '');
const API_PROXY_MODE = import.meta.env.VITE_ADMIN_API_PROXY === '1';

export type LiveStatus = 'connecting' | 'live' | 'offline';

export interface AdminStreamEvent {
  type: string;
  at: string;
  data: unknown;
}

interface StreamHandlers {
  onEvent: (event: AdminStreamEvent) => void;
  onStatus: (status: LiveStatus) => void;
}

/**
 * Reads the authenticated admin SSE stream with fetch (not EventSource) so the
 * Vercel same-origin proxy can route it via X-Admin-Api-Path. The Vercel
 * function may close long-lived responses at its execution limit; the client
 * transparently reconnects and the dashboard keeps polling as a fallback.
 */
export function subscribeAdminEvents(handlers: StreamHandlers): () => void {
  let stopped = false;
  let controller: AbortController | null = null;
  let reconnectTimer: number | null = null;

  const connect = async (): Promise<void> => {
    if (stopped) return;
    controller = new AbortController();
    handlers.onStatus('connecting');
    try {
      const headers: Record<string, string> = {
        Accept: 'text/event-stream'
      };
      if (API_PROXY_MODE) {
        headers['X-Admin-Api-Path'] = '/lb/admin/events';
      }
      const response = await fetch(
        API_PROXY_MODE ? API_ROOT : `${API_ROOT}/events`,
        {
          headers,
          credentials: 'include',
          cache: 'no-store',
          signal: controller.signal
        }
      );
      if (response.status === 401) {
        window.dispatchEvent(new Event('lccg:unauthorized'));
        handlers.onStatus('offline');
        return;
      }
      if (!response.ok || !response.body) {
        throw new Error(`Event stream failed with HTTP ${response.status}`);
      }
      handlers.onStatus('live');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done || stopped) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          dispatchFrame(frame);
          boundary = buffer.indexOf('\n\n');
        }
      }
    } catch (error) {
      if (stopped) return;
      if (error instanceof DOMException && error.name === 'AbortError') return;
    }
    if (stopped) return;
    handlers.onStatus('offline');
    reconnectTimer = window.setTimeout(() => void connect(), 3_000);
  };

  const dispatchFrame = (frame: string): void => {
    let type = 'message';
    const dataLines: string[] = [];
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) type = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) return;
    try {
      const parsed = JSON.parse(dataLines.join('\n')) as AdminStreamEvent;
      handlers.onEvent({
        type: parsed.type || type,
        at: parsed.at || new Date().toISOString(),
        data: parsed.data
      });
    } catch {
      // Ignore malformed frames rather than dropping the stream.
    }
  };

  void connect();

  return () => {
    stopped = true;
    controller?.abort();
    if (reconnectTimer) window.clearTimeout(reconnectTimer);
  };
}
