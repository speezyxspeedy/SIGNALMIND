import PDFDocument from 'pdfkit';
import type { DatabaseSync } from 'node:sqlite';
import type { AnomalyRow, IncidentRow, InvestigationNoteRow, ServiceRow } from './types.ts';

export interface ReportPayload {
  generatedAt: string;
  platform: string;
  dataNotice: string;
  summary: {
    totalDataPoints: number;
    totalServices: number;
    totalAnomalies: number;
    openAnomalies: number;
    criticalAnomalies: number;
    totalIncidents: number;
    openIncidents: number;
    avgCpu: number;
    avgMemory: number;
    avgLatency: number;
    avgErrorRate: number;
    healthScore: number;
  };
  serviceStats: Array<{
    service_name: string;
    samples: number;
    avg_cpu: number;
    avg_memory: number;
    avg_latency: number;
    avg_error_rate: number;
    anomaly_count: number;
  }>;
  anomalies: AnomalyRow[];
  incidents: IncidentRow[];
  notes: InvestigationNoteRow[];
}

function round(n: number, d = 2): number {
  const f = Math.pow(10, d);
  return Math.round((n || 0) * f) / f;
}

export function buildReportData(db: DatabaseSync): ReportPayload {
  const totals = db
    .prepare(
      `SELECT
        COUNT(*) as total,
        AVG(cpu_usage) as avg_cpu,
        AVG(memory_usage) as avg_mem,
        AVG(request_latency) as avg_lat,
        AVG(error_rate) as avg_err,
        SUM(CASE WHEN is_simulated = 1 THEN 1 ELSE 0 END) as sim_count
       FROM metrics`
    )
    .get() as unknown as {
    total: number;
    avg_cpu: number;
    avg_mem: number;
    avg_lat: number;
    avg_err: number;
    sim_count: number;
  };

  const services = db.prepare('SELECT * FROM services ORDER BY name ASC').all() as unknown as ServiceRow[];
  const anomalies = db
    .prepare('SELECT * FROM anomalies ORDER BY timestamp DESC LIMIT 200')
    .all() as unknown as AnomalyRow[];
  const incidents = db
    .prepare('SELECT * FROM incidents ORDER BY first_detected DESC LIMIT 100')
    .all() as unknown as IncidentRow[];
  const notes = db
    .prepare('SELECT * FROM investigation_notes ORDER BY created_at DESC LIMIT 100')
    .all() as unknown as InvestigationNoteRow[];

  const openAnomalies = anomalies.filter((a) => a.status !== 'resolved').length;
  const criticalAnomalies = anomalies.filter((a) => a.severity === 'critical' && a.status !== 'resolved').length;
  const openIncidents = incidents.filter((i) => i.status !== 'resolved').length;

  const avgErr = totals.avg_err || 0;
  const penalty = Math.min(45, criticalAnomalies * 7 + openIncidents * 4 + avgErr * 2.5);
  const healthScore = Math.max(12, Math.round(100 - penalty));

  const serviceStats = db
    .prepare(
      `SELECT
        m.service_name,
        COUNT(*) as samples,
        ROUND(AVG(m.cpu_usage), 2) as avg_cpu,
        ROUND(AVG(m.memory_usage), 2) as avg_memory,
        ROUND(AVG(m.request_latency), 2) as avg_latency,
        ROUND(AVG(m.error_rate), 2) as avg_error_rate,
        (SELECT COUNT(*) FROM anomalies a WHERE a.service_name = m.service_name AND a.status != 'resolved') as anomaly_count
       FROM metrics m
       GROUP BY m.service_name
       ORDER BY anomaly_count DESC, m.service_name ASC`
    )
    .all() as unknown as ReportPayload['serviceStats'];

  const hasSimulated = (totals.sim_count || 0) > 0;

  return {
    generatedAt: new Date().toISOString(),
    platform: 'SIGNALMIND Anomaly Intelligence Platform',
    dataNotice: hasSimulated
      ? 'This report includes explicitly labelled simulated telemetry records alongside any imported datasets.'
      : 'This report reflects stored telemetry records imported into SQLite.',
    summary: {
      totalDataPoints: totals.total || 0,
      totalServices: services.length,
      totalAnomalies: anomalies.length,
      openAnomalies,
      criticalAnomalies,
      totalIncidents: incidents.length,
      openIncidents,
      avgCpu: round(totals.avg_cpu),
      avgMemory: round(totals.avg_mem),
      avgLatency: round(totals.avg_lat),
      avgErrorRate: round(totals.avg_err, 3),
      healthScore,
    },
    serviceStats,
    anomalies,
    incidents,
    notes,
  };
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function generateCsvReport(report: ReportPayload): string {
  const lines: string[] = [];
  lines.push('# SIGNALMIND Anomaly Intelligence Report');
  lines.push(`# Generated: ${report.generatedAt}`);
  lines.push(`# Notice: ${report.dataNotice}`);
  lines.push('');
  lines.push(
    [
      'anomaly_id',
      'timestamp',
      'service_name',
      'metric_name',
      'observed_value',
      'expected_min',
      'expected_max',
      'expected_mean',
      'severity',
      'method',
      'confidence_score',
      'status',
      'is_simulated',
      'explanation',
    ].join(',')
  );

  for (const a of report.anomalies) {
    lines.push(
      [
        a.id,
        a.timestamp,
        a.service_name,
        a.metric_name,
        a.observed_value,
        a.expected_min,
        a.expected_max,
        a.expected_mean,
        a.severity,
        a.method,
        a.confidence_score,
        a.status,
        a.is_simulated ? 'true' : 'false',
        a.explanation,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  return lines.join('\n');
}

export function generatePdfReport(report: ReportPayload): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Header
    doc.fontSize(20).fillColor('#0F172A').text('SIGNALMIND');
    doc.fontSize(10).fillColor('#475569').text('Production Anomaly Intelligence Report');
    doc.moveDown(0.3);
    doc.fontSize(8.5).fillColor('#64748B').text(`Generated: ${report.generatedAt}`);
    doc.text(report.dataNotice);
    doc.moveDown(0.8);

    // Divider
    doc.moveTo(48, doc.y).lineTo(547, doc.y).strokeColor('#CBD5E1').lineWidth(0.75).stroke();
    doc.moveDown(0.8);

    // Executive Summary
    doc.fontSize(13).fillColor('#0F172A').text('1. System Health Summary');
    doc.moveDown(0.4);
    doc.fontSize(9.5).fillColor('#1E293B');
    const summaryPairs = [
      ['Health Score', `${report.summary.healthScore} / 100`],
      ['Total Data Points', String(report.summary.totalDataPoints)],
      ['Monitored Services', String(report.summary.totalServices)],
      ['Active Anomalies', `${report.summary.openAnomalies} (${report.summary.criticalAnomalies} critical)`],
      ['Incidents', `${report.summary.totalIncidents} total (${report.summary.openIncidents} open/investigating)`],
      ['Average CPU Usage', `${report.summary.avgCpu}%`],
      ['Average Memory Usage', `${report.summary.avgMemory}%`],
      ['Average Latency', `${report.summary.avgLatency} ms`],
      ['Average Error Rate', `${report.summary.avgErrorRate}%`],
    ];
    for (const [k, v] of summaryPairs) {
      doc.text(`${k}: `, { continued: true, indent: 8 }).font('Helvetica-Bold').text(v).font('Helvetica');
    }

    doc.moveDown(0.9);
    doc.fontSize(13).fillColor('#0F172A').text('2. Service Metric Summary');
    doc.moveDown(0.4);
    doc.fontSize(8.5).fillColor('#334155');
    for (const s of report.serviceStats) {
      doc.text(
        `${s.service_name}  |  samples: ${s.samples}  |  CPU: ${s.avg_cpu}%  |  Mem: ${s.avg_memory}%  |  Latency: ${s.avg_latency}ms  |  Err: ${s.avg_error_rate}%  |  Open Anomalies: ${s.anomaly_count}`,
        { indent: 8 }
      );
    }

    doc.moveDown(0.9);
    doc.fontSize(13).fillColor('#0F172A').text('3. Incident History');
    doc.moveDown(0.4);
    doc.fontSize(8.5).fillColor('#334155');
    if (report.incidents.length === 0) {
      doc.text('No incidents recorded.', { indent: 8 });
    } else {
      for (const inc of report.incidents.slice(0, 15)) {
        doc
          .font('Helvetica-Bold')
          .fillColor('#0F172A')
          .text(`[${inc.severity.toUpperCase()}] ${inc.id} — ${inc.title} (${inc.status})`, { indent: 8 })
          .font('Helvetica')
          .fillColor('#475569')
          .text(`Services: ${inc.affected_services} | Anomalies: ${inc.anomaly_count} | First: ${inc.first_detected}`, {
            indent: 16,
          });
        if (inc.resolution_summary) {
          doc.text(`Resolution: ${inc.resolution_summary}`, { indent: 16 });
        }
        doc.moveDown(0.3);
      }
    }

    doc.moveDown(0.8);
    doc.fontSize(13).fillColor('#0F172A').text('4. Recent Detected Anomalies');
    doc.moveDown(0.4);
    doc.fontSize(8).fillColor('#334155');
    for (const a of report.anomalies.slice(0, 25)) {
      if (doc.y > 730) doc.addPage();
      doc
        .font('Helvetica-Bold')
        .fillColor('#0F172A')
        .text(
          `${a.timestamp.slice(0, 19).replace('T', ' ')} UTC  |  ${a.service_name}  |  ${a.metric_name} = ${a.observed_value}  |  ${a.severity.toUpperCase()} (${a.method})`,
          { indent: 8 }
        )
        .font('Helvetica')
        .fillColor('#475569')
        .text(a.explanation, { indent: 16 });
      doc.moveDown(0.25);
    }

    if (report.notes.length > 0) {
      if (doc.y > 680) doc.addPage();
      doc.moveDown(0.6);
      doc.fontSize(13).fillColor('#0F172A').text('5. Investigation Findings & Notes');
      doc.moveDown(0.35);
      doc.fontSize(8.5).fillColor('#334155');
      for (const n of report.notes.slice(0, 15)) {
        doc.text(`[${n.entity_type}:${n.entity_id}] ${n.author} (${n.created_at.slice(0, 16)}): ${n.content}`, {
          indent: 8,
        });
      }
    }

    doc.moveDown(1);
    doc
      .fontSize(7.5)
      .fillColor('#94A3B8')
      .text('Note: Statistical confidence/isolation scores reflect relative deviation magnitudes, not calibrated probabilities.');

    doc.end();
  });
}
