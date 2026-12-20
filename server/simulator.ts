import type { DatabaseSync } from 'node:sqlite';
import { runAnomalyDetectionOnSeries } from './analytics/anomalyEngine.ts';
import { evaluateAlertRulesForAnomalies, evaluateAlertRulesForMetrics } from './analytics/alertEngine.ts';
import { groupAnomaliesIntoIncidents } from './analytics/incidentGrouper.ts';
import { ensureServiceExists } from './db.ts';
import type { AnomalyRow, MetricRow, RealtimeEvent, SimulatorState } from './types.ts';

const SIM_SERVICES = [
  'api-gateway',
  'auth-service',
  'billing-service',
  'orders-service',
  'inventory-service',
  'notification-worker',
  'postgres-primary',
];

const BASELINES: Record<
  string,
  { cpu: number; mem: number; lat: number; err: number; rps: number; net: number }
> = {
  'api-gateway': { cpu: 38, mem: 48, lat: 46, err: 0.35, rps: 1450, net: 118 },
  'auth-service': { cpu: 28, mem: 41, lat: 24, err: 0.15, rps: 880, net: 34 },
  'billing-service': { cpu: 24, mem: 52, lat: 82, err: 0.25, rps: 260, net: 26 },
  'orders-service': { cpu: 42, mem: 58, lat: 68, err: 0.45, rps: 620, net: 64 },
  'inventory-service': { cpu: 31, mem: 46, lat: 38, err: 0.2, rps: 510, net: 42 },
  'notification-worker': { cpu: 22, mem: 39, lat: 55, err: 0.3, rps: 310, net: 22 },
  'postgres-primary': { cpu: 44, mem: 71, lat: 19, err: 0.08, rps: 1920, net: 156 },
};

function jitter(base: number, pct: number): number {
  return base + (Math.random() * 2 - 1) * base * pct;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round(v: number, d = 2): number {
  const f = Math.pow(10, d);
  return Math.round(v * f) / f;
}

export class TelemetrySimulator {
  private timer: NodeJS.Timeout | null = null;
  private state: SimulatorState = {
    status: 'stopped',
    speedMs: 2500,
    pattern: 'normal',
    ticksEmitted: 0,
    lastTickAt: null,
  };
  private memoryLeakDrift = 0;

  constructor(
    private db: DatabaseSync,
    private broadcast: (event: RealtimeEvent) => void
  ) {}

  getState(): SimulatorState {
    return { ...this.state };
  }

  start(options?: { speedMs?: number; pattern?: SimulatorState['pattern'] }): SimulatorState {
    if (options?.speedMs !== undefined) {
      this.state.speedMs = clamp(Math.round(options.speedMs), 800, 10000);
    }
    if (options?.pattern) {
      this.state.pattern = options.pattern;
    }
    this.state.status = 'running';
    this.restartTimer();
    this.broadcast({ type: 'simulator:state', payload: this.getState() });
    return this.getState();
  }

  pause(): SimulatorState {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.state.status = 'paused';
    this.broadcast({ type: 'simulator:state', payload: this.getState() });
    return this.getState();
  }

  stop(): SimulatorState {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.state.status = 'stopped';
    this.memoryLeakDrift = 0;
    this.broadcast({ type: 'simulator:state', payload: this.getState() });
    return this.getState();
  }

  configure(options: { speedMs?: number; pattern?: SimulatorState['pattern'] }): SimulatorState {
    if (options.speedMs !== undefined) {
      this.state.speedMs = clamp(Math.round(options.speedMs), 800, 10000);
    }
    if (options.pattern) {
      this.state.pattern = options.pattern;
      if (options.pattern !== 'memory_leak') {
        this.memoryLeakDrift = 0;
      }
    }
    if (this.state.status === 'running') {
      this.restartTimer();
    }
    this.broadcast({ type: 'simulator:state', payload: this.getState() });
    return this.getState();
  }

  private restartTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      try {
        this.emitTick();
      } catch (err) {
        console.error('[Simulator] tick error:', err);
      }
    }, this.state.speedMs);
  }

  emitTick(): MetricRow[] {
    const latestTsRow = this.db
      .prepare('SELECT MAX(timestamp) as max_ts FROM metrics')
      .get() as unknown as { max_ts: string | null };
    const nowMs = Date.now();
    const baseMs = latestTsRow?.max_ts
      ? Math.max(nowMs, new Date(latestTsRow.max_ts).getTime() + 60_000)
      : nowMs;
    const ts = new Date(baseMs).toISOString();

    if (this.state.pattern === 'memory_leak') {
      this.memoryLeakDrift = Math.min(34, this.memoryLeakDrift + 4.5);
    } else {
      this.memoryLeakDrift = Math.max(0, this.memoryLeakDrift - 3);
    }

    const insertStmt = this.db.prepare(
      `INSERT OR IGNORE INTO metrics
       (timestamp, service_name, cpu_usage, memory_usage, request_latency, error_rate, request_count, network_usage, source, is_simulated, ingestion_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'simulator', 1, NULL, ?)`
    );

    const emitted: MetricRow[] = [];
    const createdAt = new Date().toISOString();

    for (const svc of SIM_SERVICES) {
      ensureServiceExists(this.db, svc, 1);
      const b = BASELINES[svc];
      let cpu = jitter(b.cpu, 0.14);
      let mem = jitter(b.mem, 0.06);
      let lat = jitter(b.lat, 0.16);
      let err = jitter(b.err, 0.35);
      let rps = jitter(b.rps, 0.12);
      let net = jitter(b.net, 0.14);

      const activePattern =
        this.state.pattern === 'mixed'
          ? (['cpu_spike', 'latency_surge', 'error_burst', 'normal'] as const)[
              this.state.ticksEmitted % 4
            ]
          : this.state.pattern;

      if (activePattern === 'cpu_spike' && (svc === 'orders-service' || svc === 'api-gateway')) {
        cpu += svc === 'orders-service' ? 48 : 34;
        lat += svc === 'orders-service' ? 95 : 55;
        net += 45;
      } else if (activePattern === 'memory_leak' && svc === 'billing-service') {
        mem += 14 + this.memoryLeakDrift;
        lat += 30 + this.memoryLeakDrift * 1.4;
      } else if (activePattern === 'latency_surge' && (svc === 'postgres-primary' || svc === 'orders-service')) {
        lat *= svc === 'postgres-primary' ? 6.2 : 3.8;
        cpu += 22;
        err += 1.8;
      } else if (activePattern === 'error_burst' && (svc === 'api-gateway' || svc === 'auth-service')) {
        err += svc === 'api-gateway' ? 8.6 : 5.4;
        lat += 65;
      }

      const row: MetricRow = {
        timestamp: ts,
        service_name: svc,
        cpu_usage: round(clamp(cpu, 2, 99.8)),
        memory_usage: round(clamp(mem, 10, 99.5)),
        request_latency: round(clamp(lat, 5, 4500)),
        error_rate: round(clamp(err, 0, 45), 3),
        request_count: round(clamp(rps, 10, 12000), 0),
        network_usage: round(clamp(net, 2, 1200)),
        source: 'simulator',
        is_simulated: 1,
      };

      const res = insertStmt.run(
        row.timestamp,
        row.service_name,
        row.cpu_usage,
        row.memory_usage,
        row.request_latency,
        row.error_rate,
        row.request_count,
        row.network_usage,
        createdAt
      );
      if (Number(res.changes) > 0) {
        emitted.push(row);
      }
    }

    if (emitted.length === 0) return [];

    this.state.ticksEmitted += 1;
    this.state.lastTickAt = ts;

    this.broadcast({
      type: 'metrics:ingested',
      payload: { count: emitted.length, latest: emitted, source: 'simulator', isSimulated: true },
    });

    // Evaluate threshold alerts on emitted metrics
    const alertEvents = evaluateAlertRulesForMetrics(this.db, emitted);
    for (const evt of alertEvents) {
      this.broadcast({ type: 'alert:triggered', payload: evt });
    }

    // Run lightweight rolling anomaly detection on recent 40 samples per service
    const recentMap = new Map<string, MetricRow[]>();
    for (const svc of SIM_SERVICES) {
      const rows = this.db
        .prepare(
          `SELECT * FROM metrics WHERE service_name = ? ORDER BY timestamp DESC LIMIT 40`
        )
        .all(svc) as unknown as MetricRow[];
      recentMap.set(svc, rows.reverse());
    }

    const candidates = runAnomalyDetectionOnSeries(recentMap, {
      methods: ['zscore', 'moving_average'],
      zThreshold: 2.8,
      maWindow: 10,
      maThreshold: 2.6,
    }).filter((c) => c.timestamp === ts);

    const newAnomalies: AnomalyRow[] = [];
    const insertAnom = this.db.prepare(
      `INSERT OR IGNORE INTO anomalies
       (id, metric_name, service_name, timestamp, observed_value, expected_min, expected_max, expected_mean, severity, method, confidence_score, explanation, status, is_simulated, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 1, ?, ?)`
    );

    for (const c of candidates) {
      const r = insertAnom.run(
        c.id,
        c.metric_name,
        c.service_name,
        c.timestamp,
        c.observed_value,
        c.expected_min,
        c.expected_max,
        c.expected_mean,
        c.severity,
        c.method,
        c.confidence_score,
        c.explanation,
        createdAt,
        createdAt
      );
      if (Number(r.changes) > 0) {
        const stored = this.db.prepare('SELECT * FROM anomalies WHERE id = ?').get(c.id) as unknown as AnomalyRow;
        if (stored) {
          newAnomalies.push(stored);
          this.broadcast({ type: 'anomaly:detected', payload: stored });
        }
      }
    }

    if (newAnomalies.length > 0) {
      const anomAlerts = evaluateAlertRulesForAnomalies(this.db, newAnomalies);
      for (const evt of anomAlerts) {
        this.broadcast({ type: 'alert:triggered', payload: evt });
      }
      const createdIncidents = groupAnomaliesIntoIncidents(this.db, 20);
      for (const inc of createdIncidents) {
        this.broadcast({ type: 'incident:created', payload: inc });
      }
    }

    this.broadcast({ type: 'simulator:state', payload: this.getState() });
    return emitted;
  }
}
