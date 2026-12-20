import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { runAnomalyDetectionOnSeries } from './analytics/anomalyEngine.ts';
import { evaluateAlertRulesForAnomalies, evaluateAlertRulesForMetrics } from './analytics/alertEngine.ts';
import { computeCorrelationReport } from './analytics/correlationEngine.ts';
import { generateForecast } from './analytics/forecastEngine.ts';
import { groupAnomaliesIntoIncidents } from './analytics/incidentGrouper.ts';
import {
  commitValidatedMetrics,
  detectFormatFromFilename,
  MetricInputSchema,
  parseRawPayload,
  validateMetricRecords,
} from './ingestion.ts';
import { buildReportData, generateCsvReport, generatePdfReport } from './reports.ts';
import type { TelemetrySimulator } from './simulator.ts';
import {
  type AlertEventRow,
  type AlertRuleRow,
  type AnomalyRow,
  type DetectionMethod,
  type IncidentRow,
  METRIC_NAMES,
  type MetricName,
  type MetricRow,
  type RealtimeEvent,
  type ServiceDependencyRow,
  type ServiceRow,
} from './types.ts';

const ALLOWED_EXTENSIONS = new Set(['.csv', '.json', '.jsonl', '.ndjson', '.txt']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB strict cap
  fileFilter: (_req, file, cb) => {
    const lower = file.originalname.toLowerCase();
    const dot = lower.lastIndexOf('.');
    const ext = dot >= 0 ? lower.slice(dot) : '';
    if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
      cb(new Error(`Unsupported file extension (${ext}). Only .csv, .json, and .jsonl files are allowed.`));
      return;
    }
    cb(null, true);
  },
});

export interface ServerContext {
  db: DatabaseSync;
  simulator: TelemetrySimulator;
  broadcast: (event: RealtimeEvent) => void;
  getConnectedClients: () => number;
}

export function createApiApp(ctx: ServerContext): express.Express {
  const { db, simulator, broadcast, getConnectedClients } = ctx;
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    const count = (db.prepare('SELECT COUNT(*) as c FROM metrics').get() as unknown as { c: number }).c;
    res.json({
      status: 'ok',
      metricsCount: count,
      connectedClients: getConnectedClients(),
      simulator: simulator.getState(),
      serverTime: new Date().toISOString(),
    });
  });

  // ---------------------------------------------------------------------------
  // Dashboard Overview Analytics
  // ---------------------------------------------------------------------------
  app.get('/api/dashboard', (req, res) => {
    const service = typeof req.query.service === 'string' && req.query.service !== 'all' ? req.query.service : null;
    const hours = Math.min(168, Math.max(1, Number(req.query.hours) || 24));
    const whereParts: string[] = [];
    const params: Array<string | number> = [];

    if (service) {
      whereParts.push('service_name = ?');
      params.push(service);
    }

    const maxTsRow = db.prepare('SELECT MAX(timestamp) as max_ts FROM metrics').get() as unknown as {
      max_ts: string | null;
    };
    const anchorMs = maxTsRow?.max_ts ? new Date(maxTsRow.max_ts).getTime() : Date.now();
    const cutoffIso = new Date(anchorMs - hours * 3600 * 1000).toISOString();
    whereParts.push('timestamp >= ?');
    params.push(cutoffIso);

    const whereClause = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';

    const kpis = db
      .prepare(
        `SELECT
          COUNT(*) as total_points,
          AVG(cpu_usage) as avg_cpu,
          AVG(memory_usage) as avg_memory,
          AVG(request_latency) as avg_latency,
          AVG(error_rate) as avg_error_rate,
          SUM(CASE WHEN is_simulated = 1 THEN 1 ELSE 0 END) as sim_points
         FROM metrics ${whereClause}`
      )
      .get(...params) as unknown as {
      total_points: number;
      avg_cpu: number;
      avg_memory: number;
      avg_latency: number;
      avg_error_rate: number;
      sim_points: number;
    };

    const anomWhere = service
      ? `WHERE service_name = ? AND timestamp >= ?`
      : `WHERE timestamp >= ?`;
    const anomParams = service ? [service, cutoffIso] : [cutoffIso];

    const anomStats = db
      .prepare(
        `SELECT
          COUNT(*) as total_anomalies,
          SUM(CASE WHEN status != 'resolved' THEN 1 ELSE 0 END) as active_anomalies,
          SUM(CASE WHEN status != 'resolved' AND severity = 'critical' THEN 1 ELSE 0 END) as critical_anomalies
         FROM anomalies ${anomWhere}`
      )
      .get(...anomParams) as unknown as {
      total_anomalies: number;
      active_anomalies: number;
      critical_anomalies: number;
    };

    const openIncidents = (
      db.prepare(`SELECT COUNT(*) as c FROM incidents WHERE status != 'resolved'`).get() as unknown as { c: number }
    ).c;

    const avgError = Number(kpis.avg_error_rate || 0);
    const critCount = Number(anomStats.critical_anomalies || 0);
    const activeCount = Number(anomStats.active_anomalies || 0);
    const healthPenalty = Math.min(55, critCount * 6 + openIncidents * 4 + activeCount * 0.4 + avgError * 3);
    const healthScore = kpis.total_points > 0 ? Math.max(10, Math.round(100 - healthPenalty)) : 100;

    // Aggregated time-series (bucketed by 5-minute or 1-minute slice)
    const timeSeries = db
      .prepare(
        `SELECT
          substr(timestamp, 1, 16) || ':00.000Z' as bucket,
          ROUND(AVG(cpu_usage), 2) as cpu_usage,
          ROUND(AVG(memory_usage), 2) as memory_usage,
          ROUND(AVG(request_latency), 2) as request_latency,
          ROUND(AVG(error_rate), 3) as error_rate,
          ROUND(SUM(request_count), 0) as request_count,
          ROUND(AVG(network_usage), 2) as network_usage
         FROM metrics ${whereClause}
         GROUP BY bucket
         ORDER BY bucket ASC
         LIMIT 120`
      )
      .all(...params) as unknown as Array<Record<string, number | string>>;

    const anomalyFrequency = db
      .prepare(
        `SELECT
          substr(timestamp, 1, 13) || ':00:00.000Z' as bucket,
          SUM(CASE WHEN severity = 'critical' THEN 1 ELSE 0 END) as critical,
          SUM(CASE WHEN severity = 'high' THEN 1 ELSE 0 END) as high,
          SUM(CASE WHEN severity = 'medium' THEN 1 ELSE 0 END) as medium,
          SUM(CASE WHEN severity = 'low' THEN 1 ELSE 0 END) as low,
          COUNT(*) as total
         FROM anomalies ${anomWhere}
         GROUP BY bucket
         ORDER BY bucket ASC`
      )
      .all(...anomParams);

    const serviceHealth = db
      .prepare(
        `SELECT
          s.name,
          s.display_name,
          s.tier,
          s.is_simulated,
          COUNT(m.id) as sample_count,
          ROUND(COALESCE(AVG(m.cpu_usage), 0), 2) as avg_cpu,
          ROUND(COALESCE(AVG(m.memory_usage), 0), 2) as avg_memory,
          ROUND(COALESCE(AVG(m.request_latency), 0), 2) as avg_latency,
          ROUND(COALESCE(AVG(m.error_rate), 0), 3) as avg_error_rate,
          (SELECT COUNT(*) FROM anomalies a WHERE a.service_name = s.name AND a.status != 'resolved') as active_anomalies,
          (SELECT COUNT(*) FROM anomalies a WHERE a.service_name = s.name AND a.status != 'resolved' AND a.severity = 'critical') as critical_anomalies
         FROM services s
         LEFT JOIN metrics m ON m.service_name = s.name AND m.timestamp >= ?
         GROUP BY s.name
         ORDER BY active_anomalies DESC, avg_error_rate DESC`
      )
      .all(cutoffIso) as unknown as Array<{
      name: string;
      display_name: string;
      tier: string;
      is_simulated: number;
      sample_count: number;
      avg_cpu: number;
      avg_memory: number;
      avg_latency: number;
      avg_error_rate: number;
      active_anomalies: number;
      critical_anomalies: number;
    }>;

    const serviceHealthWithScore = serviceHealth.map((s) => {
      const p = Math.min(60, s.critical_anomalies * 14 + s.active_anomalies * 4 + s.avg_error_rate * 8 + (s.avg_latency > 150 ? 12 : 0));
      const score = s.sample_count > 0 ? Math.max(15, Math.round(100 - p)) : 100;
      const status = score >= 82 ? 'healthy' : score >= 62 ? 'degraded' : 'critical';
      return { ...s, health_score: score, status };
    });

    const recentAnomalies = db
      .prepare(`SELECT * FROM anomalies ${anomWhere} ORDER BY timestamp DESC LIMIT 8`)
      .all(...anomParams);

    const latestIncidents = db
      .prepare('SELECT * FROM incidents ORDER BY last_updated DESC LIMIT 5')
      .all() as unknown as IncidentRow[];

    const recentAlerts = db
      .prepare('SELECT * FROM alert_events ORDER BY triggered_at DESC LIMIT 6')
      .all() as unknown as AlertEventRow[];

    const recentIngestions = db
      .prepare('SELECT * FROM ingestion_history ORDER BY created_at DESC LIMIT 4')
      .all() as unknown as Array<{ id: string; filename: string; valid_records: number; source: string; created_at: string }>;

    const timeline = [
      ...latestIncidents.map((i) => ({
        id: i.id,
        type: 'incident' as const,
        title: i.title,
        subtitle: `${i.severity.toUpperCase()} · ${i.status} · ${i.anomaly_count} anomalies`,
        timestamp: i.last_updated,
        severity: i.severity,
      })),
      ...recentAlerts.map((a) => ({
        id: a.id,
        type: 'alert' as const,
        title: a.rule_name,
        subtitle: `${a.service_name} · ${a.metric_name} = ${a.observed_value.toFixed(2)}`,
        timestamp: a.triggered_at,
        severity: a.severity,
      })),
      ...recentIngestions.map((ing) => ({
        id: ing.id,
        type: 'ingestion' as const,
        title: `Ingested ${ing.valid_records} records`,
        subtitle: `${ing.filename} · ${ing.source}`,
        timestamp: ing.created_at,
        severity: 'low' as const,
      })),
    ]
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, 10);

    res.json({
      hasSimulatedData: Number(kpis.sim_points || 0) > 0,
      metrics: {
        totalDataPoints: Number(kpis.total_points || 0),
        activeAnomalies: activeCount,
        criticalAnomalies: critCount,
        avgCpuUsage: Number((kpis.avg_cpu || 0).toFixed(2)),
        avgMemoryUsage: Number((kpis.avg_memory || 0).toFixed(2)),
        avgRequestLatency: Number((kpis.avg_latency || 0).toFixed(2)),
        errorRate: Number((kpis.avg_error_rate || 0).toFixed(3)),
        healthScore,
      },
      timeSeries,
      anomalyFrequency,
      serviceHealth: serviceHealthWithScore,
      recentAnomalies,
      latestIncidents: latestIncidents.map((i) => ({
        ...i,
        affected_services: JSON.parse(i.affected_services || '[]'),
        contributing_factors: JSON.parse(i.contributing_factors || '[]'),
      })),
      timeline,
    });
  });

  // ---------------------------------------------------------------------------
  // Services & Dependencies
  // ---------------------------------------------------------------------------
  app.get('/api/services', (_req, res) => {
    const services = db.prepare('SELECT * FROM services ORDER BY name ASC').all() as unknown as ServiceRow[];
    const dependencies = db
      .prepare('SELECT * FROM service_dependencies ORDER BY id ASC')
      .all() as unknown as ServiceDependencyRow[];

    const metricsBySvc = db
      .prepare(
        `SELECT
          service_name,
          COUNT(*) as samples,
          ROUND(AVG(cpu_usage), 2) as avg_cpu,
          ROUND(AVG(memory_usage), 2) as avg_memory,
          ROUND(AVG(request_latency), 2) as avg_latency,
          ROUND(AVG(error_rate), 3) as avg_error_rate,
          ROUND(AVG(request_count), 0) as avg_rps,
          MAX(timestamp) as last_seen
         FROM metrics
         GROUP BY service_name`
      )
      .all() as unknown as Array<{
      service_name: string;
      samples: number;
      avg_cpu: number;
      avg_memory: number;
      avg_latency: number;
      avg_error_rate: number;
      avg_rps: number;
      last_seen: string;
    }>;

    const statsMap = new Map(metricsBySvc.map((m) => [m.service_name, m]));
    const anomCounts = db
      .prepare(
        `SELECT
          service_name,
          SUM(CASE WHEN status != 'resolved' THEN 1 ELSE 0 END) as active,
          SUM(CASE WHEN status != 'resolved' AND severity = 'critical' THEN 1 ELSE 0 END) as critical,
          COUNT(*) as total
         FROM anomalies
         GROUP BY service_name`
      )
      .all() as unknown as Array<{ service_name: string; active: number; critical: number; total: number }>;
    const anomMap = new Map(anomCounts.map((a) => [a.service_name, a]));

    const enriched = services.map((s) => {
      const m = statsMap.get(s.name);
      const a = anomMap.get(s.name) ?? { active: 0, critical: 0, total: 0 };
      const err = m?.avg_error_rate ?? 0;
      const lat = m?.avg_latency ?? 0;
      const penalty = Math.min(65, a.critical * 14 + a.active * 4 + err * 8 + (lat > 140 ? 10 : 0));
      const healthScore = m ? Math.max(15, Math.round(100 - penalty)) : 100;
      const status = healthScore >= 82 ? 'healthy' : healthScore >= 62 ? 'degraded' : 'critical';

      return {
        ...s,
        samples: m?.samples ?? 0,
        avg_cpu: m?.avg_cpu ?? 0,
        avg_memory: m?.avg_memory ?? 0,
        avg_latency: m?.avg_latency ?? 0,
        avg_error_rate: err,
        avg_rps: m?.avg_rps ?? 0,
        last_seen: m?.last_seen ?? null,
        active_anomalies: a.active,
        critical_anomalies: a.critical,
        total_anomalies: a.total,
        health_score: healthScore,
        status,
      };
    });

    res.json({ services: enriched, dependencies });
  });

  // ---------------------------------------------------------------------------
  // Metrics Querying & Ingestion
  // ---------------------------------------------------------------------------
  app.get('/api/metrics', (req, res) => {
    const service = typeof req.query.service === 'string' && req.query.service !== 'all' ? req.query.service : null;
    const from = typeof req.query.from === 'string' && req.query.from ? req.query.from : null;
    const to = typeof req.query.to === 'string' && req.query.to ? req.query.to : null;
    const limit = Math.min(1000, Math.max(1, Number(req.query.limit) || 250));

    const where: string[] = [];
    const params: Array<string | number> = [];

    if (service) {
      where.push('service_name = ?');
      params.push(service);
    }
    if (from && !Number.isNaN(Date.parse(from))) {
      where.push('timestamp >= ?');
      params.push(new Date(from).toISOString());
    }
    if (to && !Number.isNaN(Date.parse(to))) {
      where.push('timestamp <= ?');
      params.push(new Date(to).toISOString());
    }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = db
      .prepare(`SELECT * FROM metrics ${clause} ORDER BY timestamp DESC LIMIT ?`)
      .all(...params, limit) as unknown as MetricRow[];

    res.json({ count: rows.length, metrics: rows.reverse() });
  });

  app.get('/api/ingestion/history', (_req, res) => {
    const history = db.prepare('SELECT * FROM ingestion_history ORDER BY created_at DESC LIMIT 50').all();
    res.json({ history });
  });

  // Preview uploaded file or raw text before committing
  app.post('/api/ingestion/preview', upload.single('file'), (req, res) => {
    let rawText = '';
    let filename = 'pasted-data.csv';
    let format: 'csv' | 'json' | 'jsonl' = 'csv';

    if (req.file) {
      rawText = req.file.buffer.toString('utf8');
      filename = req.file.originalname;
      format = detectFormatFromFilename(filename, rawText);
    } else if (typeof req.body?.content === 'string') {
      rawText = req.body.content;
      filename = typeof req.body.filename === 'string' ? req.body.filename : 'manual-batch.csv';
      format =
        req.body.format === 'json' || req.body.format === 'jsonl' || req.body.format === 'csv'
          ? req.body.format
          : detectFormatFromFilename(filename, rawText);
    } else {
      res.status(400).json({ error: 'Provide either an uploaded file or raw content string.' });
      return;
    }

    const parsed = parseRawPayload(rawText, format);
    if (parsed.parseErrors.length > 0 && parsed.records.length === 0) {
      res.status(400).json({ error: parsed.parseErrors[0], parseErrors: parsed.parseErrors });
      return;
    }

    const report = validateMetricRecords(db, parsed.records, format, {
      source: 'upload',
      isSimulated: false,
      truncated: parsed.truncated,
    });

    res.json({
      filename,
      parseErrors: parsed.parseErrors,
      ...report,
      // omit full validRecords list from preview payload to keep response lean
      validRecords: undefined,
    });
  });

  // Commit uploaded file or raw payload
  app.post('/api/ingestion/commit', upload.single('file'), (req, res) => {
    let rawText = '';
    let filename = 'pasted-data.csv';
    let format: 'csv' | 'json' | 'jsonl' = 'csv';
    const isSimulated = req.body?.isSimulated === 'true' || req.body?.isSimulated === true;

    if (req.file) {
      rawText = req.file.buffer.toString('utf8');
      filename = req.file.originalname;
      format = detectFormatFromFilename(filename, rawText);
    } else if (typeof req.body?.content === 'string') {
      rawText = req.body.content;
      filename = typeof req.body.filename === 'string' ? req.body.filename : `batch-${Date.now()}.csv`;
      format =
        req.body.format === 'json' || req.body.format === 'jsonl' || req.body.format === 'csv'
          ? req.body.format
          : detectFormatFromFilename(filename, rawText);
    } else {
      res.status(400).json({ error: 'Provide either an uploaded file or raw content string.' });
      return;
    }

    const parsed = parseRawPayload(rawText, format);
    if (parsed.parseErrors.length > 0 && parsed.records.length === 0) {
      res.status(400).json({ error: parsed.parseErrors[0], parseErrors: parsed.parseErrors });
      return;
    }

    const report = validateMetricRecords(db, parsed.records, format, {
      source: isSimulated ? 'demo_generator' : 'upload',
      isSimulated,
      truncated: parsed.truncated,
    });

    const { ingestionId, inserted } = commitValidatedMetrics(db, report, {
      filename,
      source: isSimulated ? 'demo_generator' : 'upload',
      isSimulated,
    });

    if (inserted.length > 0) {
      broadcast({
        type: 'metrics:ingested',
        payload: {
          count: inserted.length,
          latest: inserted.slice(-10),
          source: isSimulated ? 'demo_generator' : 'upload',
          isSimulated,
        },
      });
      const alerts = evaluateAlertRulesForMetrics(db, inserted);
      for (const a of alerts) {
        broadcast({ type: 'alert:triggered', payload: a });
      }
    }

    res.status(201).json({
      ingestionId,
      filename,
      format,
      totalRecords: report.totalRecords,
      insertedCount: inserted.length,
      invalidCount: report.invalidCount,
      duplicateCount: report.duplicateCount,
      invalidRecords: report.invalidRecords,
      duplicateRecords: report.duplicateRecords,
    });
  });

  // Manual single metric entry
  app.post('/api/metrics/manual', (req, res) => {
    const parsed = MetricInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const report = validateMetricRecords(db, [parsed.data as unknown as Record<string, unknown>], 'manual', {
      source: 'manual',
      isSimulated: false,
    });

    if (report.duplicateCount > 0) {
      res.status(409).json({
        error: 'A metric record with the same timestamp and service_name already exists.',
      });
      return;
    }

    const { ingestionId, inserted } = commitValidatedMetrics(db, report, {
      filename: 'manual-entry',
      source: 'manual',
      isSimulated: false,
    });

    if (inserted.length > 0) {
      broadcast({
        type: 'metrics:ingested',
        payload: { count: 1, latest: inserted, source: 'manual', isSimulated: false },
      });
      const alerts = evaluateAlertRulesForMetrics(db, inserted);
      for (const a of alerts) {
        broadcast({ type: 'alert:triggered', payload: a });
      }
    }

    res.status(201).json({ ingestionId, record: inserted[0] });
  });

  // Built-in demo data generator batch
  app.post('/api/ingestion/generate-demo', (req, res) => {
    const schema = z.object({
      service_name: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9._-]+$/).default('orders-service'),
      points: z.coerce.number().int().min(10).max(200).default(36),
      pattern: z.enum(['normal', 'cpu_spike', 'memory_leak', 'latency_surge', 'error_burst']).default('cpu_spike'),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid demo generator configuration.' });
      return;
    }

    const { service_name, points, pattern } = parsed.data;
    const latestRow = db
      .prepare('SELECT MAX(timestamp) as max_ts FROM metrics WHERE service_name = ?')
      .get(service_name) as unknown as { max_ts: string | null };

    const startMs = latestRow?.max_ts
      ? new Date(latestRow.max_ts).getTime() + 5 * 60 * 1000
      : Date.now() - points * 5 * 60 * 1000;

    const rawRecords: Array<Record<string, unknown>> = [];
    for (let i = 0; i < points; i++) {
      const ts = new Date(startMs + i * 5 * 60 * 1000).toISOString();
      let cpu = 34 + Math.random() * 12;
      let mem = 52 + Math.random() * 6;
      let lat = 58 + Math.random() * 20;
      let err = 0.25 + Math.random() * 0.35;
      let rps = 620 + Math.random() * 120;
      let net = 68 + Math.random() * 18;

      const inAnomalyWindow = i >= Math.floor(points * 0.6) && i <= Math.floor(points * 0.72);
      if (inAnomalyWindow && pattern === 'cpu_spike') {
        cpu = 88 + Math.random() * 10;
        lat += 110;
      } else if (i >= Math.floor(points * 0.45) && pattern === 'memory_leak') {
        mem = Math.min(97, 56 + (i - Math.floor(points * 0.45)) * 2.8);
        lat += (i - Math.floor(points * 0.45)) * 6;
      } else if (inAnomalyWindow && pattern === 'latency_surge') {
        lat = 360 + Math.random() * 190;
        err += 2.2;
      } else if (inAnomalyWindow && pattern === 'error_burst') {
        err = 6.5 + Math.random() * 5.2;
        lat += 95;
      }

      rawRecords.push({
        timestamp: ts,
        service_name,
        cpu_usage: Number(cpu.toFixed(2)),
        memory_usage: Number(mem.toFixed(2)),
        request_latency: Number(lat.toFixed(2)),
        error_rate: Number(err.toFixed(3)),
        request_count: Math.round(rps),
        network_usage: Number(net.toFixed(2)),
      });
    }

    const report = validateMetricRecords(db, rawRecords, 'json', {
      source: 'demo_generator',
      isSimulated: true,
    });
    const { ingestionId, inserted } = commitValidatedMetrics(db, report, {
      filename: `demo_${service_name}_${pattern}_${points}pts.json`,
      source: 'demo_generator',
      isSimulated: true,
    });

    if (inserted.length > 0) {
      broadcast({
        type: 'metrics:ingested',
        payload: { count: inserted.length, latest: inserted.slice(-5), source: 'demo_generator', isSimulated: true },
      });
      evaluateAlertRulesForMetrics(db, inserted);
    }

    res.status(201).json({
      ingestionId,
      insertedCount: inserted.length,
      service_name,
      pattern,
    });
  });

  // ---------------------------------------------------------------------------
  // Anomaly Detection & Explorer
  // ---------------------------------------------------------------------------
  app.post('/api/anomalies/detect', (req, res) => {
    const schema = z.object({
      methods: z.array(z.enum(['zscore', 'moving_average', 'iqr', 'isolation_forest'])).optional(),
      services: z.array(z.string()).optional(),
      metrics: z
        .array(z.enum(['cpu_usage', 'memory_usage', 'request_latency', 'error_rate', 'request_count', 'network_usage']))
        .optional(),
      zThreshold: z.coerce.number().min(1.5).max(5).optional(),
      maWindow: z.coerce.number().int().min(4).max(30).optional(),
      maThreshold: z.coerce.number().min(1.5).max(5).optional(),
      iqrMultiplier: z.coerce.number().min(1.0).max(4).optional(),
      isolationThreshold: z.coerce.number().min(0.5).max(0.9).optional(),
      autoGroup: z.boolean().optional(),
    });

    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid detection configuration.', details: parsed.error.issues });
      return;
    }

    const cfg = parsed.data;
    const allRows = db.prepare('SELECT * FROM metrics ORDER BY timestamp ASC').all() as unknown as MetricRow[];
    const rowsByService = new Map<string, MetricRow[]>();
    for (const r of allRows) {
      if (!rowsByService.has(r.service_name)) rowsByService.set(r.service_name, []);
      rowsByService.get(r.service_name)!.push(r);
    }

    const candidates = runAnomalyDetectionOnSeries(rowsByService, {
      methods: cfg.methods as DetectionMethod[] | undefined,
      services: cfg.services,
      metrics: cfg.metrics as MetricName[] | undefined,
      zThreshold: cfg.zThreshold,
      maWindow: cfg.maWindow,
      maThreshold: cfg.maThreshold,
      iqrMultiplier: cfg.iqrMultiplier,
      isolationThreshold: cfg.isolationThreshold,
    });

    const now = new Date().toISOString();
    const insertStmt = db.prepare(
      `INSERT OR IGNORE INTO anomalies
       (id, metric_name, service_name, timestamp, observed_value, expected_min, expected_max, expected_mean, severity, method, confidence_score, explanation, status, is_simulated, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`
    );

    const newlyInserted: AnomalyRow[] = [];
    for (const c of candidates) {
      const r = insertStmt.run(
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
        c.is_simulated,
        now,
        now
      );
      if (Number(r.changes) > 0) {
        const stored = db.prepare('SELECT * FROM anomalies WHERE id = ?').get(c.id) as unknown as AnomalyRow;
        if (stored) {
          newlyInserted.push(stored);
          broadcast({ type: 'anomaly:detected', payload: stored });
        }
      }
    }

    let createdIncidents: IncidentRow[] = [];
    if (cfg.autoGroup !== false && newlyInserted.length > 0) {
      createdIncidents = groupAnomaliesIntoIncidents(db, 20);
      for (const inc of createdIncidents) {
        broadcast({ type: 'incident:created', payload: inc });
      }
      const alertEvents = evaluateAlertRulesForAnomalies(db, newlyInserted);
      for (const evt of alertEvents) {
        broadcast({ type: 'alert:triggered', payload: evt });
      }
    }

    res.json({
      evaluatedCandidates: candidates.length,
      newlyStored: newlyInserted.length,
      createdIncidents: createdIncidents.length,
    });
  });

  app.get('/api/anomalies', (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const severity = typeof req.query.severity === 'string' && req.query.severity !== 'all' ? req.query.severity : null;
    const service = typeof req.query.service === 'string' && req.query.service !== 'all' ? req.query.service : null;
    const metric = typeof req.query.metric === 'string' && req.query.metric !== 'all' ? req.query.metric : null;
    const method = typeof req.query.method === 'string' && req.query.method !== 'all' ? req.query.method : null;
    const status = typeof req.query.status === 'string' && req.query.status !== 'all' ? req.query.status : null;
    const from = typeof req.query.from === 'string' && req.query.from ? req.query.from : null;
    const to = typeof req.query.to === 'string' && req.query.to ? req.query.to : null;
    const sort = req.query.sort === 'severity' ? 'severity' : 'timestamp';

    const where: string[] = [];
    const params: Array<string | number> = [];

    if (q) {
      where.push('(id LIKE ? OR service_name LIKE ? OR metric_name LIKE ? OR explanation LIKE ?)');
      const like = `%${q}%`;
      params.push(like, like, like, like);
    }
    if (severity) {
      where.push('severity = ?');
      params.push(severity);
    }
    if (service) {
      where.push('service_name = ?');
      params.push(service);
    }
    if (metric) {
      where.push('metric_name = ?');
      params.push(metric);
    }
    if (method) {
      where.push('method = ?');
      params.push(method);
    }
    if (status) {
      where.push('status = ?');
      params.push(status);
    }
    if (from && !Number.isNaN(Date.parse(from))) {
      where.push('timestamp >= ?');
      params.push(new Date(from).toISOString());
    }
    if (to && !Number.isNaN(Date.parse(to))) {
      where.push('timestamp <= ?');
      params.push(new Date(to).toISOString());
    }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const orderBy =
      sort === 'severity'
        ? `ORDER BY CASE severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC, timestamp DESC`
        : 'ORDER BY timestamp DESC';

    const anomalies = db
      .prepare(`SELECT * FROM anomalies ${clause} ${orderBy} LIMIT 300`)
      .all(...params) as unknown as AnomalyRow[];

    res.json({ count: anomalies.length, anomalies });
  });

  app.get('/api/anomalies/:id', (req, res) => {
    const anomaly = db
      .prepare('SELECT * FROM anomalies WHERE id = ?')
      .get(req.params.id) as unknown as AnomalyRow | undefined;
    if (!anomaly) {
      res.status(404).json({ error: 'Anomaly not found' });
      return;
    }

    const tsMs = new Date(anomaly.timestamp).getTime();
    const fromIso = new Date(tsMs - 90 * 60 * 1000).toISOString();
    const toIso = new Date(tsMs + 90 * 60 * 1000).toISOString();

    const contextSeries = db
      .prepare(
        `SELECT timestamp, ${METRIC_NAMES.includes(anomaly.metric_name) ? anomaly.metric_name : 'cpu_usage'} as value
         FROM metrics
         WHERE service_name = ? AND timestamp >= ? AND timestamp <= ?
         ORDER BY timestamp ASC`
      )
      .all(anomaly.service_name, fromIso, toIso);

    const relatedAnomalies = db
      .prepare(
        `SELECT * FROM anomalies
         WHERE id != ? AND (service_name = ? OR metric_name = ?) AND timestamp >= ? AND timestamp <= ?
         ORDER BY timestamp DESC LIMIT 10`
      )
      .all(anomaly.id, anomaly.service_name, anomaly.metric_name, fromIso, toIso);

    const notes = db
      .prepare(
        `SELECT * FROM investigation_notes WHERE entity_type = 'anomaly' AND entity_id = ? ORDER BY created_at DESC`
      )
      .all(anomaly.id);

    res.json({ anomaly, contextSeries, relatedAnomalies, notes });
  });

  app.patch('/api/anomalies/:id', (req, res) => {
    const schema = z.object({
      status: z.enum(['open', 'acknowledged', 'resolved']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid status value.' });
      return;
    }

    const now = new Date().toISOString();
    const result = db
      .prepare('UPDATE anomalies SET status = ?, updated_at = ? WHERE id = ?')
      .run(parsed.data.status, now, req.params.id);

    if (Number(result.changes) === 0) {
      res.status(404).json({ error: 'Anomaly not found' });
      return;
    }

    const updated = db.prepare('SELECT * FROM anomalies WHERE id = ?').get(req.params.id) as unknown as AnomalyRow;
    broadcast({ type: 'anomaly:updated', payload: updated });
    res.json({ anomaly: updated });
  });

  app.post('/api/anomalies/:id/notes', (req, res) => {
    const schema = z.object({
      author: z.string().trim().min(1).max(80).default('On-Call Engineer'),
      content: z.string().trim().min(1).max(2000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Note content is required.' });
      return;
    }

    const exists = db.prepare('SELECT id FROM anomalies WHERE id = ?').get(req.params.id);
    if (!exists) {
      res.status(404).json({ error: 'Anomaly not found' });
      return;
    }

    const id = `note-${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO investigation_notes (id, entity_type, entity_id, author, content, created_at)
       VALUES (?, 'anomaly', ?, ?, ?, ?)`
    ).run(id, req.params.id, parsed.data.author, parsed.data.content, now);

    const note = db.prepare('SELECT * FROM investigation_notes WHERE id = ?').get(id);
    res.status(201).json({ note });
  });

  // ---------------------------------------------------------------------------
  // Correlation Intelligence
  // ---------------------------------------------------------------------------
  app.get('/api/correlations', (req, res) => {
    const service = typeof req.query.service === 'string' ? req.query.service : 'all';
    const crossMetricRaw = typeof req.query.metric === 'string' ? req.query.metric : 'request_latency';
    const crossMetric: MetricName = METRIC_NAMES.includes(crossMetricRaw as MetricName)
      ? (crossMetricRaw as MetricName)
      : 'request_latency';

    const rows = db.prepare('SELECT * FROM metrics ORDER BY timestamp ASC').all() as unknown as MetricRow[];
    const report = computeCorrelationReport(rows, service, crossMetric);

    // Sample points for scatter / dual-series comparison
    const comparisonRows =
      service !== 'all' ? rows.filter((r) => r.service_name === service) : rows;
    const step = Math.max(1, Math.floor(comparisonRows.length / 100));
    const sampledPoints = comparisonRows.filter((_, idx) => idx % step === 0).slice(-100);

    res.json({ ...report, sampledPoints });
  });

  // ---------------------------------------------------------------------------
  // Incident Management
  // ---------------------------------------------------------------------------
  app.get('/api/incidents', (req, res) => {
    const status = typeof req.query.status === 'string' && req.query.status !== 'all' ? req.query.status : null;
    const rows = status
      ? (db.prepare('SELECT * FROM incidents WHERE status = ? ORDER BY last_updated DESC').all(status) as unknown as IncidentRow[])
      : (db.prepare('SELECT * FROM incidents ORDER BY last_updated DESC').all() as unknown as IncidentRow[]);

    res.json({
      incidents: rows.map((i) => ({
        ...i,
        affected_services: JSON.parse(i.affected_services || '[]'),
        contributing_factors: JSON.parse(i.contributing_factors || '[]'),
      })),
    });
  });

  app.post('/api/incidents/group', (req, res) => {
    const windowMinutes = Math.min(120, Math.max(5, Number(req.body?.windowMinutes) || 20));
    const created = groupAnomaliesIntoIncidents(db, windowMinutes);
    for (const inc of created) {
      broadcast({ type: 'incident:created', payload: inc });
    }
    res.json({ createdCount: created.length, incidents: created });
  });

  app.post('/api/incidents', (req, res) => {
    const schema = z.object({
      title: z.string().trim().min(3).max(200),
      summary: z.string().trim().max(2000).default(''),
      severity: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
      affected_services: z.array(z.string()).default([]),
      contributing_factors: z.array(z.string()).default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid incident payload.', details: parsed.error.issues });
      return;
    }

    const id = `INC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO incidents
       (id, title, summary, severity, status, affected_services, first_detected, last_updated, anomaly_count, contributing_factors, resolution_summary, is_auto_grouped, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'open', ?, ?, ?, 0, ?, '', 0, ?, ?)`
    ).run(
      id,
      parsed.data.title,
      parsed.data.summary,
      parsed.data.severity,
      JSON.stringify(parsed.data.affected_services),
      now,
      now,
      JSON.stringify(parsed.data.contributing_factors),
      now,
      now
    );

    const row = db.prepare('SELECT * FROM incidents WHERE id = ?').get(id) as unknown as IncidentRow;
    broadcast({ type: 'incident:created', payload: row });
    res.status(201).json({
      incident: {
        ...row,
        affected_services: JSON.parse(row.affected_services || '[]'),
        contributing_factors: JSON.parse(row.contributing_factors || '[]'),
      },
    });
  });

  app.get('/api/incidents/:id', (req, res) => {
    const row = db
      .prepare('SELECT * FROM incidents WHERE id = ?')
      .get(req.params.id) as unknown as IncidentRow | undefined;
    if (!row) {
      res.status(404).json({ error: 'Incident not found' });
      return;
    }

    const affectedServices: string[] = JSON.parse(row.affected_services || '[]');
    const relatedAnomalies = db
      .prepare(
        `SELECT a.* FROM anomalies a
         INNER JOIN incident_anomalies ia ON ia.anomaly_id = a.id
         WHERE ia.incident_id = ?
         ORDER BY a.timestamp ASC`
      )
      .all(row.id) as unknown as AnomalyRow[];

    const notes = db
      .prepare(
        `SELECT * FROM investigation_notes WHERE entity_type = 'incident' AND entity_id = ? ORDER BY created_at DESC`
      )
      .all(row.id);

    const firstMs = new Date(row.first_detected).getTime();
    const lastMs = new Date(row.last_updated).getTime();
    const fromIso = new Date(firstMs - 60 * 60 * 1000).toISOString();
    const toIso = new Date(lastMs + 60 * 60 * 1000).toISOString();

    let metricSeries: Array<Record<string, unknown>> = [];
    if (affectedServices.length > 0) {
      const placeholders = affectedServices.map(() => '?').join(',');
      metricSeries = db
        .prepare(
          `SELECT
            substr(timestamp, 1, 16) || ':00.000Z' as bucket,
            ROUND(AVG(cpu_usage), 2) as cpu_usage,
            ROUND(AVG(memory_usage), 2) as memory_usage,
            ROUND(AVG(request_latency), 2) as request_latency,
            ROUND(AVG(error_rate), 3) as error_rate
           FROM metrics
           WHERE service_name IN (${placeholders}) AND timestamp >= ? AND timestamp <= ?
           GROUP BY bucket
           ORDER BY bucket ASC`
        )
        .all(...affectedServices, fromIso, toIso) as unknown as Array<Record<string, unknown>>;
    }

    res.json({
      incident: {
        ...row,
        affected_services: affectedServices,
        contributing_factors: JSON.parse(row.contributing_factors || '[]'),
      },
      relatedAnomalies,
      notes,
      metricSeries,
    });
  });

  app.patch('/api/incidents/:id', (req, res) => {
    const schema = z.object({
      title: z.string().trim().min(3).max(200).optional(),
      summary: z.string().trim().max(2000).optional(),
      status: z.enum(['open', 'investigating', 'resolved']).optional(),
      severity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
      resolution_summary: z.string().trim().max(2000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid incident update.' });
      return;
    }

    const existing = db
      .prepare('SELECT * FROM incidents WHERE id = ?')
      .get(req.params.id) as unknown as IncidentRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Incident not found' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE incidents
       SET title = ?, summary = ?, status = ?, severity = ?, resolution_summary = ?, last_updated = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      parsed.data.title ?? existing.title,
      parsed.data.summary ?? existing.summary,
      parsed.data.status ?? existing.status,
      parsed.data.severity ?? existing.severity,
      parsed.data.resolution_summary ?? existing.resolution_summary,
      now,
      now,
      req.params.id
    );

    const updated = db.prepare('SELECT * FROM incidents WHERE id = ?').get(req.params.id) as unknown as IncidentRow;
    broadcast({ type: 'incident:updated', payload: updated });
    res.json({
      incident: {
        ...updated,
        affected_services: JSON.parse(updated.affected_services || '[]'),
        contributing_factors: JSON.parse(updated.contributing_factors || '[]'),
      },
    });
  });

  app.post('/api/incidents/:id/notes', (req, res) => {
    const schema = z.object({
      author: z.string().trim().min(1).max(80).default('On-Call Engineer'),
      content: z.string().trim().min(1).max(2000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Note content is required.' });
      return;
    }
    const exists = db.prepare('SELECT id FROM incidents WHERE id = ?').get(req.params.id);
    if (!exists) {
      res.status(404).json({ error: 'Incident not found' });
      return;
    }

    const id = `note-${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO investigation_notes (id, entity_type, entity_id, author, content, created_at)
       VALUES (?, 'incident', ?, ?, ?, ?)`
    ).run(id, req.params.id, parsed.data.author, parsed.data.content, now);

    db.prepare('UPDATE incidents SET last_updated = ?, updated_at = ? WHERE id = ?').run(now, now, req.params.id);
    const note = db.prepare('SELECT * FROM investigation_notes WHERE id = ?').get(id);
    res.status(201).json({ note });
  });

  // ---------------------------------------------------------------------------
  // Forecasting Lab
  // ---------------------------------------------------------------------------
  app.get('/api/forecast', (req, res) => {
    const service = typeof req.query.service === 'string' ? req.query.service : 'orders-service';
    const metricRaw = typeof req.query.metric === 'string' ? req.query.metric : 'cpu_usage';
    const metric: MetricName = METRIC_NAMES.includes(metricRaw as MetricName)
      ? (metricRaw as MetricName)
      : 'cpu_usage';
    const horizonSteps = Math.min(48, Math.max(4, Number(req.query.horizon) || 16));
    const windowSize = Math.min(24, Math.max(3, Number(req.query.window) || 8));
    const alpha = Math.min(0.95, Math.max(0.05, Number(req.query.alpha) || 0.35));
    const beta = Math.min(0.6, Math.max(0.01, Number(req.query.beta) || 0.12));
    const method =
      req.query.method === 'sma' || req.query.method === 'exponential_smoothing'
        ? req.query.method
        : 'both';

    const rows = db
      .prepare('SELECT * FROM metrics WHERE service_name = ? ORDER BY timestamp ASC')
      .all(service) as unknown as MetricRow[];

    const result = generateForecast(rows, service, metric, {
      horizonSteps,
      windowSize,
      alpha,
      beta,
      method,
    });

    res.json(result);
  });

  // ---------------------------------------------------------------------------
  // Alert Rules & Events
  // ---------------------------------------------------------------------------
  app.get('/api/alerts', (_req, res) => {
    const rules = db.prepare('SELECT * FROM alert_rules ORDER BY created_at DESC').all() as unknown as AlertRuleRow[];
    const events = db
      .prepare('SELECT * FROM alert_events ORDER BY triggered_at DESC LIMIT 100')
      .all() as unknown as AlertEventRow[];
    res.json({ rules, events });
  });

  app.post('/api/alerts/rules', (req, res) => {
    const schema = z.object({
      name: z.string().trim().min(2).max(120),
      description: z.string().trim().max(400).default(''),
      service_name: z.string().trim().min(1).max(64).default('*'),
      metric_name: z.string().trim().min(1).max(64),
      operator: z.enum(['gt', 'gte', 'lt', 'lte', 'eq']).default('gt'),
      threshold: z.coerce.number().finite(),
      severity: z.enum(['low', 'medium', 'high', 'critical']).default('high'),
      enabled: z.boolean().default(true),
      cooldown_minutes: z.coerce.number().int().min(1).max(1440).default(5),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid alert rule payload.', details: parsed.error.issues });
      return;
    }

    const id = `rule-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO alert_rules
       (id, name, description, service_name, metric_name, operator, threshold, severity, enabled, cooldown_minutes, last_triggered_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
    ).run(
      id,
      parsed.data.name,
      parsed.data.description,
      parsed.data.service_name,
      parsed.data.metric_name,
      parsed.data.operator,
      parsed.data.threshold,
      parsed.data.severity,
      parsed.data.enabled ? 1 : 0,
      parsed.data.cooldown_minutes,
      now,
      now
    );

    const rule = db.prepare('SELECT * FROM alert_rules WHERE id = ?').get(id);
    res.status(201).json({ rule });
  });

  app.patch('/api/alerts/rules/:id', (req, res) => {
    const existing = db
      .prepare('SELECT * FROM alert_rules WHERE id = ?')
      .get(req.params.id) as unknown as AlertRuleRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Alert rule not found' });
      return;
    }

    const schema = z.object({
      name: z.string().trim().min(2).max(120).optional(),
      description: z.string().trim().max(400).optional(),
      service_name: z.string().trim().min(1).max(64).optional(),
      metric_name: z.string().trim().min(1).max(64).optional(),
      operator: z.enum(['gt', 'gte', 'lt', 'lte', 'eq']).optional(),
      threshold: z.coerce.number().finite().optional(),
      severity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
      enabled: z.boolean().optional(),
      cooldown_minutes: z.coerce.number().int().min(1).max(1440).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid alert rule update.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE alert_rules
       SET name = ?, description = ?, service_name = ?, metric_name = ?, operator = ?, threshold = ?, severity = ?, enabled = ?, cooldown_minutes = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      parsed.data.name ?? existing.name,
      parsed.data.description ?? existing.description,
      parsed.data.service_name ?? existing.service_name,
      parsed.data.metric_name ?? existing.metric_name,
      parsed.data.operator ?? existing.operator,
      parsed.data.threshold ?? existing.threshold,
      parsed.data.severity ?? existing.severity,
      parsed.data.enabled !== undefined ? (parsed.data.enabled ? 1 : 0) : existing.enabled,
      parsed.data.cooldown_minutes ?? existing.cooldown_minutes,
      now,
      req.params.id
    );

    const updated = db.prepare('SELECT * FROM alert_rules WHERE id = ?').get(req.params.id);
    res.json({ rule: updated });
  });

  app.delete('/api/alerts/rules/:id', (req, res) => {
    const result = db.prepare('DELETE FROM alert_rules WHERE id = ?').run(req.params.id);
    if (Number(result.changes) === 0) {
      res.status(404).json({ error: 'Alert rule not found' });
      return;
    }
    res.json({ deleted: true });
  });

  app.post('/api/alerts/evaluate', (_req, res) => {
    const latestMetrics = db
      .prepare('SELECT * FROM metrics ORDER BY timestamp DESC LIMIT 50')
      .all() as unknown as MetricRow[];
    const triggered = evaluateAlertRulesForMetrics(db, latestMetrics, { bypassCooldown: true });
    for (const evt of triggered) {
      broadcast({ type: 'alert:triggered', payload: evt });
    }
    res.json({ triggeredCount: triggered.length, events: triggered });
  });

  app.patch('/api/alerts/events/:id/ack', (req, res) => {
    const result = db
      .prepare('UPDATE alert_events SET acknowledged = 1 WHERE id = ?')
      .run(req.params.id);
    if (Number(result.changes) === 0) {
      res.status(404).json({ error: 'Alert event not found' });
      return;
    }
    res.json({ acknowledged: true });
  });

  // ---------------------------------------------------------------------------
  // Real-Time Simulator Controls
  // ---------------------------------------------------------------------------
  app.get('/api/simulator', (_req, res) => {
    res.json({ simulator: simulator.getState() });
  });

  app.post('/api/simulator/start', (req, res) => {
    const schema = z.object({
      speedMs: z.coerce.number().int().min(800).max(10000).optional(),
      pattern: z.enum(['normal', 'cpu_spike', 'memory_leak', 'latency_surge', 'error_burst', 'mixed']).optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid simulator settings.' });
      return;
    }
    res.json({ simulator: simulator.start(parsed.data) });
  });

  app.post('/api/simulator/pause', (_req, res) => {
    res.json({ simulator: simulator.pause() });
  });

  app.post('/api/simulator/stop', (_req, res) => {
    res.json({ simulator: simulator.stop() });
  });

  app.post('/api/simulator/configure', (req, res) => {
    const schema = z.object({
      speedMs: z.coerce.number().int().min(800).max(10000).optional(),
      pattern: z.enum(['normal', 'cpu_spike', 'memory_leak', 'latency_surge', 'error_burst', 'mixed']).optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid simulator configuration.' });
      return;
    }
    res.json({ simulator: simulator.configure(parsed.data) });
  });

  app.post('/api/simulator/tick', (_req, res) => {
    const emitted = simulator.emitTick();
    res.json({ emittedCount: emitted.length, simulator: simulator.getState() });
  });

  // ---------------------------------------------------------------------------
  // Downloadable Reports (JSON, CSV, PDF)
  // ---------------------------------------------------------------------------
  app.get('/api/reports/summary', (_req, res) => {
    const report = buildReportData(db);
    res.json({
      generatedAt: report.generatedAt,
      dataNotice: report.dataNotice,
      summary: report.summary,
      serviceStats: report.serviceStats,
    });
  });

  app.get('/api/reports/export', async (req, res, next) => {
    try {
      const format = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'json';
      const report = buildReportData(db);
      const stamp = new Date().toISOString().slice(0, 10);

      if (format === 'csv') {
        const csv = generateCsvReport(report);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="signalmind-report-${stamp}.csv"`);
        res.send(csv);
        return;
      }

      if (format === 'pdf') {
        const pdf = await generatePdfReport(report);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="signalmind-report-${stamp}.pdf"`);
        res.send(pdf);
        return;
      }

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="signalmind-report-${stamp}.json"`);
      res.send(JSON.stringify(report, null, 2));
    } catch (err) {
      next(err);
    }
  });

  // Error handler (including multer upload errors)
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      res.status(400).json({ error: `Upload error: ${err.message}` });
      return;
    }
    console.error('[API Error]', err.message);
    res.status(400).json({ error: err.message || 'Internal server error' });
  });

  return app;
}
