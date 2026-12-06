import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import {
  subscribeAdminEvents,
  type AdminStreamEvent,
  type LiveStatus
} from '../lib/events';

interface LiveContextValue {
  status: LiveStatus;
  stateRevision: number;
  healthRevision: number;
  auditRevision: number;
  lastEventAt: string | null;
  lastEvent: AdminStreamEvent | null;
}

const LiveContext = createContext<LiveContextValue | null>(null);

export function LiveProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const [revisions, setRevisions] = useState({
    state: 0,
    health: 0,
    audit: 0
  });
  const [lastEvent, setLastEvent] = useState<AdminStreamEvent | null>(null);
  const healthTimer = useRef<number | null>(null);

  useEffect(() => {
    return subscribeAdminEvents({
      onStatus: setStatus,
      onEvent: (event) => {
        setLastEvent(event);
        if (event.type === 'state') {
          setRevisions((current) => ({ ...current, state: current.state + 1 }));
        } else if (event.type === 'health') {
          // A health sweep emits one event per backend. Coalesce them so the
          // dashboard refreshes once per sweep instead of six times.
          if (healthTimer.current) window.clearTimeout(healthTimer.current);
          healthTimer.current = window.setTimeout(() => {
            healthTimer.current = null;
            setRevisions((current) => ({
              ...current,
              health: current.health + 1
            }));
          }, 500);
        } else if (event.type === 'audit') {
          setRevisions((current) => ({ ...current, audit: current.audit + 1 }));
        }
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      if (healthTimer.current) window.clearTimeout(healthTimer.current);
    };
  }, []);

  const value = useMemo<LiveContextValue>(
    () => ({
      status,
      stateRevision: revisions.state,
      healthRevision: revisions.health,
      auditRevision: revisions.audit,
      lastEventAt: lastEvent?.at ?? null,
      lastEvent
    }),
    [status, revisions, lastEvent]
  );

  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

export function useLive(): LiveContextValue {
  const context = useContext(LiveContext);
  if (!context) throw new Error('useLive must be used inside LiveProvider');
  return context;
}
