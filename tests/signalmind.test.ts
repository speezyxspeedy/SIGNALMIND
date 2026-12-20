import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import {
  detectIQR,
  detectIsolationForest,
  detectMovingAverage,
  detectZScore,
} from '../server/analytics/anomalyEngine.ts';
import { evaluateAlertRulesForMetrics } from '../server/analytics/alertEngine.ts';
import { computeCorrelationReport, pearsonCorrelation } from '../server/analytics/correlationEngine.ts';
import { generateForecast } from '../server/analytics/forecastEngine.ts';
import { groupAnomaliesIntoIncidents } from '../server/analytics/incidentGrouper.ts';
import { createApiApp } from '../server/app.ts';
import { closeDb, getDb } from '../server/db.ts';
import {
  commitValidatedMetrics,
  parseRawPayload,
  validateMetricRecords,
} from '../server/ingestion.ts';
import { seedDemoDatabase } from '../server/seed.ts';
import { TelemetrySimulator } from '../server/simulator.ts';
import type { MetricRow, RealtimeEvent } from '../server/types.ts';

function buildSeries(count = 40, spikeAt?: number): MetricRow[] {
  const start = Date.parse('2026-12-20T00:00:00.000Z');
  const rows: MetricRow[] = [];
  for (let i = 0; i < count; i++) {
    const isSpike = spikeAt !== undefined && i === spikeAt;
    rows.push({
      timestamp: new Date(start + i * 5 * 60 * 1000).toISOString(),
      service_name: 'test-service',
      cpu_usage: isSpike ? 98 : 30 + (i % 5) * 1.5,
      memory_usage: isSpike ? 96 : 45 + (i % 4) * 1.2,
      request_latency: isSpike ? 850 : 42 + (i % 6) * 2.1,
      error_rate: isSpike ? 14.5 : 0.2 + (i % 3) * 0.05,
      request_count: isSpike ? 2900 : 500 + (i % 5) * 12,
      network_usage: isSpike ? 380 : 40 + (i % 4) * 2.0,
      source: 'test',
      is_simulated: 1,
    });
  }
  return rows;
}

describe('SIGNALMIND Ingestion & Validation', () => {
  it('parses CSV, JSON, and JSONL safely and rejects invalid records', () => {
    const db = getDb(':memory:');
    try {
      const csv = [
        'timestamp,service_name,cpu_usage,memory_usage,request_latency,error_rate,request_count,network_usage',
        '2026-12-20T10:00:00Z,api-a,42.5,55.1,64,0.2,400,25.5',
        'not-a-date,api-a,150,55.1,64,0.2,400,25.5',
      ].join('\n');

      const parsedCsv = parseRawPayload(csv, 'csv');
      assert.equal(parsedCsv.records.length, 2);
      const report = validateMetricRecords(db, parsedCsv.records, 'csv');
      assert.equal(report.validCount, 1);
      assert.equal(report.invalidCount, 1);

      const jsonPayload = JSON.stringify([
        {
          timestamp: '2026-12-20T10:05:00Z',
          service_name: 'api-a',
          cpu_usage: 50,
          memory_usage: 60,
          request_latency: 70,
          error_rate: 0.4,
          request_count: 500,
          network_usage: 30,
        },
      ]);
      const parsedJson = parseRawPayload(jsonPayload, 'json');
      assert.equal(parsedJson.records.length, 1);

      const jsonlPayload = [
        JSON.stringify({
          timestamp: '2026-12-20T10:10:00Z',
          service_name: 'api-a',
          cpu_usage: 52,
          memory_usage: 61,
          request_latency: 72,
          error_rate: 0.3,
          request_count: 520,
          network_usage: 32,
        }),
        'malformed-json',
      ].join('\n');
      const parsedJsonl = parseRawPayload(jsonlPayload, 'jsonl');
      assert.equal(parsedJsonl.records.length, 1);
      assert.equal(parsedJsonl.parseErrors.length, 1);
    } finally {
      closeDb();
    }
  });

  it('detects both in-batch and database duplicates', () => {
    const db = getDb(':memory:');
    try {
      const batch = [
        {
          timestamp: '2026-12-20T11:00:00Z',
          service_name: 'dup-svc',
          cpu_usage: 40,
          memory_usage: 50,
          request_latency: 30,
          error_rate: 0.1,
          request_count: 200,
          network_usage: 20,
        },
        {
          timestamp: '2026-12-20T11:00:00Z',
          service_name: 'dup-svc',
          cpu_usage: 40,
          memory_usage: 50,
          request_latency: 30,
          error_rate: 0.1,
          request_count: 200,
          network_usage: 20,
        },
      ];
      const first = validateMetricRecords(db, batch, 'json');
      assert.equal(first.validCount, 1);
      assert.equal(first.duplicateCount, 1);
      assert.equal(first.duplicateRecords[0].reason, 'duplicate_in_batch');

      commitValidatedMetrics(db, first, { filename: 'dup.json', source: 'upload', isSimulated: false });

      const second = validateMetricRecords(db, [batch[0]], 'json');
      assert.equal(second.validCount, 0);
      assert.equal(second.duplicateCount, 1);
      assert.equal(second.duplicateRecords[0].reason, 'already_in_database');
    } finally {
      closeDb();
    }
  });
});

describe('SIGNALMIND Anomaly Detection, Correlation & Forecasting', () => {
  it('detects controlled spike across Z-Score, Moving Average, IQR, and Isolation Forest', () => {
    const rows = buildSeries(40, 30);

    const z = detectZScore(rows, 'cpu_usage', 2.6);
    assert.ok(z.some((a) => a.timestamp === rows[30].timestamp), 'Z-score should flag spike');

    const ma = detectMovingAverage(rows, 'request_latency', 10, 2.4);
    assert.ok(ma.some((a) => a.timestamp === rows[30].timestamp), 'Moving average should flag spike');

    const iqr = detectIQR(rows, 'cpu_usage', 1.5);
    assert.ok(iqr.some((a) => a.timestamp === rows[30].timestamp), 'IQR should flag spike');

    const iso = detectIsolationForest(rows, { numTrees: 48, threshold: 0.62 });
    assert.ok(iso.some((a) => a.timestamp === rows[30].timestamp), 'Isolation Forest should flag multivariate spike');
  });

  it('computes accurate Pearson correlation and forecasts with intervals', () => {
    const r = pearsonCorrelation([1, 2, 3, 4, 5], [2, 4, 6, 8, 10]);
    assert.ok(Math.abs(r - 1) < 0.001);

    const rows = buildSeries(40, 30);
    const corr = computeCorrelationReport(rows, 'test-service', 'request_latency');
    assert.equal(corr.matrix.length, 6);
    assert.ok(corr.disclaimer.toLowerCase().includes('causation'));

    const fc = generateForecast(rows, 'test-service', 'cpu_usage', { horizonSteps: 10 });
    assert.equal(fc.points.filter((p) => p.isForecast).length, 10);
    assert.ok(fc.limitations.length >= 2);
  });
});

describe('SIGNALMIND Incident Grouping, Alerting, API & WebSocket', () => {
  it('groups seeded anomalies into incidents and evaluates alert rules', () => {
    const db = getDb(':memory:');
    try {
      const seed = seedDemoDatabase(db);
      assert.equal(seed.seeded, true);

      const incidents = db.prepare('SELECT * FROM incidents').all();
      assert.ok(incidents.length >= 1, 'Expected at least 1 auto-grouped incident');

      const extraGrouped = groupAnomaliesIntoIncidents(db, 20);
      assert.equal(extraGrouped.length, 0, 'Idempotent grouping should not duplicate incidents');

      const highRow: MetricRow = {
        timestamp: '2026-12-20T23:55:00.000Z',
        service_name: 'orders-service',
        cpu_usage: 95,
        memory_usage: 92,
        request_latency: 450,
        error_rate: 8.2,
        request_count: 1000,
        network_usage: 210,
        source: 'test',
        is_simulated: 1,
      };
      const triggered = evaluateAlertRulesForMetrics(db, [highRow], { bypassCooldown: true });
      assert.ok(triggered.length >= 1, 'High CPU/latency/error metric should trigger alert rules');
    } finally {
      closeDb();
    }
  });

  it('serves REST API endpoints and streams WebSocket simulator events', async () => {
    const db = getDb(':memory:');
    seedDemoDatabase(db);

    const wss = new WebSocketServer({ noServer: true });
    const broadcast = (evt: RealtimeEvent) => {
      const payload = JSON.stringify(evt);
      for (const client of wss.clients) {
        if (client.readyState === WebSocket.OPEN) client.send(payload);
      }
    };
    const simulator = new TelemetrySimulator(db, broadcast);
    const app = createApiApp({
      db,
      simulator,
      broadcast,
      getConnectedClients: () => wss.clients.size,
    });

    const server = http.createServer(app);
    server.on('upgrade', (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const dashRes = await fetch(`${base}/api/dashboard`);
      assert.equal(dashRes.status, 200);
      const dash = (await dashRes.json()) as { metrics: { totalDataPoints: number } };
      assert.ok(dash.metrics.totalDataPoints >= 500);

      const csvRes = await fetch(`${base}/api/reports/export?format=csv`);
      assert.equal(csvRes.status, 200);
      const csvText = await csvRes.text();
      assert.ok(csvText.includes('SIGNALMIND'));

      const pdfRes = await fetch(`${base}/api/reports/export?format=pdf`);
      assert.equal(pdfRes.status, 200);
      const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
      assert.ok(pdfBytes.length > 500);

      // WebSocket live tick verification
      const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);
      const receivedTypes: string[] = [];

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('WS timeout')), 4000);
        ws.on('message', (data) => {
          const msg = JSON.parse(data.toString()) as { type: string };
          receivedTypes.push(msg.type);
          if (msg.type === 'metrics:ingested') {
            clearTimeout(timeout);
            resolve();
          }
        });
        ws.on('open', () => {
          simulator.emitTick();
        });
        ws.on('error', reject);
      });

      assert.ok(receivedTypes.includes('metrics:ingested'));
      ws.close();
    } finally {
      simulator.stop();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      closeDb();
    }
  });
});
