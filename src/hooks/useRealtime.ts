import { useEffect, useRef, useState } from 'react';
import type { RealtimeNotice, SimulatorState } from '../types';

export type WsStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

interface UseRealtimeResult {
  wsStatus: WsStatus;
  connectedClients: number;
  simulator: SimulatorState;
  lastEventAt: string | null;
  revision: number;
  notices: RealtimeNotice[];
  dismissNotice: (id: string) => void;
  setSimulator: (state: SimulatorState) => void;
}

const DEFAULT_SIMULATOR: SimulatorState = {
  status: 'stopped',
  speedMs: 2500,
  pattern: 'normal',
  ticksEmitted: 0,
  lastTickAt: null,
};

export function useRealtime(): UseRealtimeResult {
  const [wsStatus, setWsStatus] = useState<WsStatus>('connecting');
  const [connectedClients, setConnectedClients] = useState(1);
  const [simulator, setSimulator] = useState<SimulatorState>(DEFAULT_SIMULATOR);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [notices, setNotices] = useState<RealtimeNotice[]>([]);

  const retryRef = useRef<number>(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const socketRef = useRef<WebSocket | null>(null);

  const pushNotice = (notice: RealtimeNotice) => {
    setNotices((prev) => {
      if (prev.some((n) => n.id === notice.id)) return prev;
      return [notice, ...prev].slice(0, 5);
    });
  };

  const dismissNotice = (id: string) => {
    setNotices((prev) => prev.filter((n) => n.id !== id));
  };

  useEffect(() => {
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${protocol}//${window.location.host}/ws`;

      setWsStatus(retryRef.current > 0 ? 'reconnecting' : 'connecting');
      const ws = new WebSocket(url);
      socketRef.current = ws;

      ws.onopen = () => {
        if (disposed) return;
        retryRef.current = 0;
        setWsStatus('connected');
      };

      ws.onmessage = (event) => {
        if (disposed) return;
        try {
          const msg = JSON.parse(event.data as string) as {
            type: string;
            payload: Record<string, unknown>;
          };
          setLastEventAt(new Date().toISOString());

          switch (msg.type) {
            case 'connection:init': {
              const p = msg.payload as { simulator?: SimulatorState; connectedClients?: number };
              if (p.simulator) setSimulator(p.simulator);
              if (typeof p.connectedClients === 'number') setConnectedClients(p.connectedClients);
              break;
            }
            case 'presence:count': {
              const p = msg.payload as { connectedClients?: number };
              if (typeof p.connectedClients === 'number') setConnectedClients(p.connectedClients);
              break;
            }
            case 'simulator:state': {
              setSimulator(msg.payload as unknown as SimulatorState);
              break;
            }
            case 'metrics:ingested': {
              setRevision((r) => r + 1);
              break;
            }
            case 'anomaly:detected': {
              const a = msg.payload as {
                id: string;
                service_name: string;
                metric_name: string;
                severity: 'low' | 'medium' | 'high' | 'critical';
                observed_value: number;
                timestamp: string;
              };
              setRevision((r) => r + 1);
              if (a.severity === 'critical' || a.severity === 'high') {
                pushNotice({
                  id: `anom-${a.id}`,
                  title: `Anomaly detected (${a.severity})`,
                  detail: `${a.service_name} · ${a.metric_name} = ${a.observed_value}`,
                  severity: a.severity,
                  timestamp: a.timestamp,
                });
              }
              break;
            }
            case 'anomaly:updated':
            case 'incident:updated': {
              setRevision((r) => r + 1);
              break;
            }
            case 'incident:created': {
              const inc = msg.payload as {
                id: string;
                title: string;
                severity: 'low' | 'medium' | 'high' | 'critical';
                first_detected: string;
              };
              setRevision((r) => r + 1);
              pushNotice({
                id: `inc-${inc.id}`,
                title: `Incident grouped: ${inc.id}`,
                detail: inc.title,
                severity: inc.severity,
                timestamp: inc.first_detected,
              });
              break;
            }
            case 'alert:triggered': {
              const alt = msg.payload as {
                id: string;
                rule_name: string;
                service_name: string;
                severity: 'low' | 'medium' | 'high' | 'critical';
                triggered_at: string;
              };
              setRevision((r) => r + 1);
              pushNotice({
                id: `alt-${alt.id}`,
                title: `Alert: ${alt.rule_name}`,
                detail: alt.service_name,
                severity: alt.severity,
                timestamp: alt.triggered_at,
              });
              break;
            }
            default:
              break;
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        setWsStatus('reconnecting');
        const delay = Math.min(10000, 1000 * Math.pow(1.6, retryRef.current));
        retryRef.current += 1;
        reconnectTimerRef.current = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (socketRef.current) socketRef.current.close();
    };
  }, []);

  return {
    wsStatus,
    connectedClients,
    simulator,
    lastEventAt,
    revision,
    notices,
    dismissNotice,
    setSimulator,
  };
}
