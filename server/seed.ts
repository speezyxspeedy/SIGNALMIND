import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { runAnomalyDetectionOnSeries } from './analytics/anomalyEngine.ts';
import { evaluateAlertRulesForAnomalies, evaluateAlertRulesForMetrics } from './analytics/alertEngine.ts';
import { groupAnomaliesIntoIncidents } from './analytics/incidentGrouper.ts';
import type { AnomalyRow, MetricRow } from './types.ts';

function deterministicNoise(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function signedNoise(seed: number): number {
  return deterministicNoise(seed) * 2 - 1;
}

function round(v: number, d = 2): number {
  const f = Math.pow(10, d);
  return Math.round(v * f) / f;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function seedDemoDatabase(db: DatabaseSync): { seeded: boolean } {
  const existingCount = db
    .prepare('SELECT COUNT(*) as count FROM metrics')
    .get() as unknown as { count: number };
  if (existingCount.count > 0) {
    return { seeded: false };
  }

  const now = new Date();
  const nowIso = now.toISOString();

  const services = [
    {
      id: 'svc-api-gateway',
      name: 'api-gateway',
      display_name: 'API Gateway',
      tier: 'edge',
      description: 'Public HTTP ingress, TLS termination, rate limiting, and request routing.',
    },
    {
      id: 'svc-auth-service',
      name: 'auth-service',
      display_name: 'Auth Service',
      tier: 'core',
      description: 'JWT issuance, session validation, and OAuth token exchange.',
    },
    {
      id: 'svc-orders-service',
      name: 'orders-service',
      display_name: 'Orders Service',
      tier: 'core',
      description: 'Order lifecycle state machine, checkout orchestration, and fulfillment hooks.',
    },
    {
      id: 'svc-billing-service',
      name: 'billing-service',
      display_name: 'Billing Service',
      tier: 'core',
      description: 'Invoice generation, ledger reconciliation, and payment gateway integration.',
    },
    {
      id: 'svc-inventory-service',
      name: 'inventory-service',
      display_name: 'Inventory Service',
      tier: 'backend',
      description: 'Real-time stock reservations, warehouse sync, and availability checks.',
    },
    {
      id: 'svc-notification-worker',
      name: 'notification-worker',
      display_name: 'Notification Worker',
      tier: 'async',
      description: 'Background queue consumer for transactional email and webhook dispatch.',
    },
    {
      id: 'svc-postgres-primary',
      name: 'postgres-primary',
      display_name: 'Postgres Primary',
      tier: 'database',
      description: 'Primary transactional relational cluster serving orders, billing, and inventory.',
    },
  ];

  const insertService = db.prepare(
    `INSERT OR IGNORE INTO services (id, name, display_name, tier, description, is_simulated, created_at)
     VALUES (?, ?, ?, ?, ?, 1, ?)`
  );
  for (const s of services) {
    insertService.run(s.id, s.name, s.display_name, s.tier, s.description, nowIso);
  }

  const dependencies = [
    ['api-gateway', 'auth-service', 'authenticates'],
    ['api-gateway', 'orders-service', 'routes'],
    ['api-gateway', 'inventory-service', 'routes'],
    ['orders-service', 'billing-service', 'charges'],
    ['orders-service', 'inventory-service', 'reserves'],
    ['orders-service', 'postgres-primary', 'queries'],
    ['billing-service', 'postgres-primary', 'queries'],
    ['inventory-service', 'postgres-primary', 'queries'],
    ['orders-service', 'notification-worker', 'publishes'],
  ];

  const insertDep = db.prepare(
    `INSERT OR IGNORE INTO service_dependencies (source_service, target_service, relationship_type, is_demo, created_at)
     VALUES (?, ?, ?, 1, ?)`
  );
  for (const [src, dst, rel] of dependencies) {
    insertDep.run(src, dst, rel, nowIso);
  }

  // Record demo ingestion entry
  const ingestionId = 'ing-demo-seed-001';
  const totalSteps = 72; // 6 hours at 5-minute intervals
  const totalPoints = totalSteps * services.length;

  db.prepare(
    `INSERT INTO ingestion_history
     (id, filename, format, total_records, valid_records, invalid_records, duplicate_records, source, is_simulated, status, error_summary, created_at)
     VALUES (?, ?, ?, ?, ?, 0, 0, 'demo_seed', 1, 'completed', '', ?)`
  ).run(
    ingestionId,
    'simulated_6h_baseline_and_incidents.jsonl',
    'jsonl',
    totalPoints,
    totalPoints,
    nowIso
  );

  // Generate 6 hours of realistic multi-service metrics with 3 controlled anomaly windows
  const startMs = now.getTime() - totalSteps * 5 * 60 * 1000;
  const insertMetric = db.prepare(
    `INSERT OR IGNORE INTO metrics
     (timestamp, service_name, cpu_usage, memory_usage, request_latency, error_rate, request_count, network_usage, source, is_simulated, ingestion_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'demo_seed', 1, ?, ?)`
  );

  const baselines: Record<
    string,
    { cpu: number; mem: number; lat: number; err: number; rps: number; net: number }
  > = {
    'api-gateway': { cpu: 36, mem: 47, lat: 44, err: 0.32, rps: 1420, net: 112 },
    'auth-service': { cpu: 26, mem: 40, lat: 23, err: 0.14, rps: 860, net: 31 },
    'orders-service': { cpu: 41, mem: 56, lat: 64, err: 0.38, rps: 590, net: 61 },
    'billing-service': { cpu: 24, mem: 51, lat: 79, err: 0.22, rps: 250, net: 24 },
    'inventory-service': { cpu: 30, mem: 45, lat: 36, err: 0.18, rps: 495, net: 40 },
    'notification-worker': { cpu: 21, mem: 38, lat: 52, err: 0.28, rps: 305, net: 21 },
    'postgres-primary': { cpu: 43, mem: 69, lat: 18, err: 0.07, rps: 1890, net: 149 },
  };

  const rowsByService = new Map<string, MetricRow[]>();
  const allMetricRows: MetricRow[] = [];

  for (let sIdx = 0; sIdx < services.length; sIdx++) {
    const svc = services[sIdx].name;
    const base = baselines[svc];
    const svcRows: MetricRow[] = [];

    for (let i = 0; i < totalSteps; i++) {
      const ts = new Date(startMs + i * 5 * 60 * 1000).toISOString();
      const wave = Math.sin((i / totalSteps) * Math.PI * 2) * 0.08;
      const seed = (sIdx + 1) * 1000 + i * 17;

      let cpu = base.cpu * (1 + wave + signedNoise(seed) * 0.08);
      let mem = base.mem * (1 + wave * 0.4 + signedNoise(seed + 1) * 0.03);
      let lat = base.lat * (1 + wave * 0.6 + signedNoise(seed + 2) * 0.1);
      let err = base.err * (1 + signedNoise(seed + 3) * 0.28);
      let rps = base.rps * (1 + wave * 1.1 + signedNoise(seed + 4) * 0.09);
      let net = base.net * (1 + wave * 0.9 + signedNoise(seed + 5) * 0.08);

      // Controlled Scenario 1 (steps 20..22): Auth & API Gateway error burst + latency bump
      if (i >= 20 && i <= 22) {
        if (svc === 'auth-service') {
          err += i === 21 ? 6.8 : 3.9;
          lat += i === 21 ? 145 : 78;
          cpu += 28;
        } else if (svc === 'api-gateway') {
          err += i === 21 ? 5.2 : 2.9;
          lat += i === 21 ? 112 : 62;
        }
      }

      // Controlled Scenario 2 (steps 43..50): Billing service gradual memory climb & saturation
      if (i >= 43 && i <= 50 && svc === 'billing-service') {
        const ramp = (i - 42) * 4.9;
        mem += ramp;
        lat += ramp * 4.1;
        cpu += ramp * 1.1;
        if (i >= 48) err += 2.6;
      }

      // Controlled Scenario 3 (steps 61..65): Postgres lock contention cascading to Orders & API Gateway
      if (i >= 61 && i <= 65) {
        const peak = i === 63 ? 1.0 : i === 62 || i === 64 ? 0.78 : 0.45;
        if (svc === 'postgres-primary') {
          cpu += 46 * peak;
          lat += 165 * peak;
          net += 180 * peak;
          err += 2.8 * peak;
        } else if (svc === 'orders-service') {
          cpu += 40 * peak;
          lat += 310 * peak;
          err += 7.2 * peak;
          rps += 580 * peak;
          net += 92 * peak;
        } else if (svc === 'api-gateway') {
          lat += 195 * peak;
          err += 4.6 * peak;
          rps += 640 * peak;
          cpu += 26 * peak;
        }
      }

      const row: MetricRow = {
        timestamp: ts,
        service_name: svc,
        cpu_usage: round(clamp(cpu, 3, 99.4)),
        memory_usage: round(clamp(mem, 12, 98.6)),
        request_latency: round(clamp(lat, 6, 3800)),
        error_rate: round(clamp(err, 0.01, 35), 3),
        request_count: round(clamp(rps, 20, 9500), 0),
        network_usage: round(clamp(net, 3, 950)),
        source: 'demo_seed',
        is_simulated: 1,
        ingestion_id: ingestionId,
        created_at: nowIso,
      };

      insertMetric.run(
        row.timestamp,
        row.service_name,
        row.cpu_usage,
        row.memory_usage,
        row.request_latency,
        row.error_rate,
        row.request_count,
        row.network_usage,
        ingestionId,
        nowIso
      );

      svcRows.push(row);
      allMetricRows.push(row);
    }

    rowsByService.set(svc, svcRows);
  }

  // Run REAL anomaly detection algorithms on the seeded data
  const detected = runAnomalyDetectionOnSeries(rowsByService, {
    methods: ['zscore', 'moving_average', 'iqr', 'isolation_forest'],
    zThreshold: 2.75,
    maWindow: 10,
    maThreshold: 2.55,
    iqrMultiplier: 1.65,
    isolationThreshold: 0.64,
    isolationTrees: 64,
  });

  const insertAnomaly = db.prepare(
    `INSERT OR IGNORE INTO anomalies
     (id, metric_name, service_name, timestamp, observed_value, expected_min, expected_max, expected_mean, severity, method, confidence_score, explanation, status, is_simulated, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  );

  // Mark earliest auth anomaly window as resolved to showcase lifecycle realism
  const resolvedCutoff = new Date(startMs + 25 * 5 * 60 * 1000).toISOString();
  for (const a of detected) {
    const initialStatus = a.timestamp < resolvedCutoff ? 'resolved' : 'open';
    insertAnomaly.run(
      a.id,
      a.metric_name,
      a.service_name,
      a.timestamp,
      a.observed_value,
      a.expected_min,
      a.expected_max,
      a.expected_mean,
      a.severity,
      a.method,
      a.confidence_score,
      a.explanation,
      initialStatus,
      nowIso,
      nowIso
    );
  }

  // Automatically cluster anomalies into incidents
  const incidents = groupAnomaliesIntoIncidents(db, 20);

  // Seed default alert rules
  const defaultRules = [
    {
      id: 'rule-cpu-high',
      name: 'High CPU Utilization',
      description: 'Triggers when any service exceeds 80% CPU utilization.',
      service_name: '*',
      metric_name: 'cpu_usage',
      operator: 'gt',
      threshold: 80,
      severity: 'high',
      cooldown_minutes: 10,
    },
    {
      id: 'rule-mem-sat',
      name: 'Memory Pressure Warning',
      description: 'Triggers when memory utilization exceeds 85% on any service.',
      service_name: '*',
      metric_name: 'memory_usage',
      operator: 'gt',
      threshold: 85,
      severity: 'high',
      cooldown_minutes: 10,
    },
    {
      id: 'rule-lat-spike',
      name: 'Orders API Latency SLA Breach',
      description: 'Triggers when orders-service p95 request latency exceeds 220ms.',
      service_name: 'orders-service',
      metric_name: 'request_latency',
      operator: 'gt',
      threshold: 220,
      severity: 'critical',
      cooldown_minutes: 5,
    },
    {
      id: 'rule-err-rate',
      name: 'Elevated Error Rate',
      description: 'Triggers when HTTP error rate rises above 3.5%.',
      service_name: '*',
      metric_name: 'error_rate',
      operator: 'gt',
      threshold: 3.5,
      severity: 'critical',
      cooldown_minutes: 5,
    },
    {
      id: 'rule-crit-anom',
      name: 'Critical Statistical Anomaly Detected',
      description: 'Triggers whenever any detector reports a critical severity anomaly.',
      service_name: '*',
      metric_name: 'critical_anomaly',
      operator: 'gte',
      threshold: 1,
      severity: 'critical',
      cooldown_minutes: 5,
    },
  ];

  const insertRule = db.prepare(
    `INSERT OR IGNORE INTO alert_rules
     (id, name, description, service_name, metric_name, operator, threshold, severity, enabled, cooldown_minutes, last_triggered_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, ?, ?)`
  );
  for (const r of defaultRules) {
    insertRule.run(
      r.id,
      r.name,
      r.description,
      r.service_name,
      r.metric_name,
      r.operator,
      r.threshold,
      r.severity,
      r.cooldown_minutes,
      nowIso,
      nowIso
    );
  }

  // Evaluate alert rules against the anomaly peak windows to populate real alert history
  const peakSlice = allMetricRows.filter((r) => r.error_rate > 3.5 || r.cpu_usage > 80 || r.memory_usage > 85);
  evaluateAlertRulesForMetrics(db, peakSlice.slice(0, 6), { bypassCooldown: true });
  evaluateAlertRulesForMetrics(db, peakSlice.slice(-6), { bypassCooldown: true });
  const storedCriticals = db
    .prepare(`SELECT * FROM anomalies WHERE severity = 'critical' ORDER BY timestamp DESC LIMIT 4`)
    .all() as unknown as AnomalyRow[];
  if (storedCriticals.length > 0) {
    evaluateAlertRulesForAnomalies(db, storedCriticals);
  }

  // Seed realistic investigation note on newest incident if present
  if (incidents.length > 0) {
    const newest = incidents[incidents.length - 1];
    db.prepare(
      `INSERT INTO investigation_notes (id, entity_type, entity_id, author, content, created_at)
       VALUES (?, 'incident', ?, ?, ?, ?)`
    ).run(
      `note-${crypto.randomUUID().slice(0, 8)}`,
      newest.id,
      'Maya Patel (SRE)',
      'Simulated baseline inspection: Correlated database latency jump precedes orders-service timeout spike. Recommend reviewing connection pool wait queue and recent query plan changes.',
      nowIso
    );
  }

  return { seeded: true };
}
