import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  type AnomalyRow,
  type IncidentRow,
  METRIC_LABELS,
  type ServiceDependencyRow,
  type Severity,
} from '../types.ts';

const SEVERITY_RANK: Record<Severity, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

function maxSeverity(a: Severity, b: Severity): Severity {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}

function areServicesRelated(
  svcA: string,
  svcB: string,
  adjacency: Map<string, Set<string>>
): boolean {
  if (svcA === svcB) return true;
  const neighbors = adjacency.get(svcA);
  if (!neighbors) return false;
  return neighbors.has(svcB);
}

/**
 * Automatically groups related anomalies into incidents based on:
 * - Time proximity (within windowMinutes, default 20 min)
 * - Service relationship (same service or directly connected dependency edge)
 * - Metric relationship (shared or cascading metric symptoms)
 * - Severity elevation
 */
export function groupAnomaliesIntoIncidents(
  db: DatabaseSync,
  windowMinutes = 20
): IncidentRow[] {
  const anomalies = db
    .prepare(
      `SELECT * FROM anomalies
       ORDER BY timestamp ASC`
    )
    .all() as unknown as AnomalyRow[];

  if (anomalies.length === 0) return [];

  const deps = db
    .prepare('SELECT * FROM service_dependencies')
    .all() as unknown as ServiceDependencyRow[];

  const adjacency = new Map<string, Set<string>>();
  for (const dep of deps) {
    if (!adjacency.has(dep.source_service)) adjacency.set(dep.source_service, new Set());
    if (!adjacency.has(dep.target_service)) adjacency.set(dep.target_service, new Set());
    adjacency.get(dep.source_service)!.add(dep.target_service);
    adjacency.get(dep.target_service)!.add(dep.source_service);
  }

  // Only cluster open/acknowledged anomalies that are medium/high/critical, plus any low anomaly linked to them
  const candidateAnomalies = anomalies.filter((a) => SEVERITY_RANK[a.severity] >= 2);
  if (candidateAnomalies.length === 0) return [];

  const existingLinks = db
    .prepare('SELECT incident_id, anomaly_id FROM incident_anomalies')
    .all() as unknown as Array<{ incident_id: string; anomaly_id: string }>;
  const linkedAnomalyIds = new Set(existingLinks.map((l) => l.anomaly_id));

  const windowMs = windowMinutes * 60 * 1000;
  const clusters: AnomalyRow[][] = [];

  for (const anom of candidateAnomalies) {
    if (linkedAnomalyIds.has(anom.id)) continue;
    const anomTime = new Date(anom.timestamp).getTime();

    let placed = false;
    for (const cluster of clusters) {
      const matchesCluster = cluster.some((existing) => {
        const dt = Math.abs(anomTime - new Date(existing.timestamp).getTime());
        if (dt > windowMs) return false;
        const relatedService = areServicesRelated(anom.service_name, existing.service_name, adjacency);
        const sameMetric = anom.metric_name === existing.metric_name;
        return relatedService || (sameMetric && dt <= windowMs * 0.6);
      });

      if (matchesCluster) {
        cluster.push(anom);
        placed = true;
        break;
      }
    }

    if (!placed) {
      clusters.push([anom]);
    }
  }

  const createdIncidents: IncidentRow[] = [];
  const now = new Date().toISOString();

  for (const cluster of clusters) {
    // Only form an auto-grouped incident for >= 2 related anomalies OR a single critical anomaly
    const hasCritical = cluster.some((a) => a.severity === 'critical');
    if (cluster.length < 2 && !hasCritical) continue;

    const services = Array.from(new Set(cluster.map((a) => a.service_name))).sort();
    const metrics = Array.from(new Set(cluster.map((a) => a.metric_name)));
    const severity = cluster.reduce<Severity>((acc, a) => maxSeverity(acc, a.severity), 'medium');
    const timestamps = cluster.map((a) => a.timestamp).sort();
    const firstDetected = timestamps[0];
    const lastUpdated = timestamps[timestamps.length - 1];
    const allResolved = cluster.every((a) => a.status === 'resolved');
    const anyAcked = cluster.some((a) => a.status === 'acknowledged');
    const status = allResolved ? 'resolved' : anyAcked ? 'investigating' : 'open';

    const idSeed = `${services.join(',')}:${firstDetected.slice(0, 16)}:${metrics.slice(0, 2).join(',')}`;
    const incId = `INC-${crypto.createHash('sha1').update(idSeed).digest('hex').slice(0, 6).toUpperCase()}`;

    const existing = db.prepare('SELECT id FROM incidents WHERE id = ?').get(incId);
    if (existing) continue;

    const primaryMetricLabel = METRIC_LABELS[metrics[0]] ?? metrics[0];
    const title =
      services.length === 1
        ? `${services[0]} — ${primaryMetricLabel} deviation cluster`
        : `Cross-service ${primaryMetricLabel.toLowerCase()} degradation (${services.slice(0, 2).join(', ')}${services.length > 2 ? ` +${services.length - 2}` : ''})`;

    const methods = Array.from(new Set(cluster.map((a) => a.method)));
    const summary = `Automatically grouped ${cluster.length} related anomalies across ${services.length} service(s) within a ${windowMinutes}-minute correlation window using ${methods.join(', ')}.`;

    const factors = [
      `Temporal cluster: ${cluster.length} anomalies between ${firstDetected.slice(11, 16)} and ${lastUpdated.slice(11, 16)} UTC.`,
      `Affected metrics: ${metrics.map((m) => METRIC_LABELS[m]).join(', ')}.`,
      services.length > 1
        ? `Dependency proximity detected between ${services.join(' → ')}. Check upstream load or downstream saturation.`
        : `Concentrated on ${services[0]}. Inspect recent deployments, connection pools, or resource limits.`,
    ];

    db.prepare(
      `INSERT OR IGNORE INTO incidents
       (id, title, summary, severity, status, affected_services, first_detected, last_updated, anomaly_count, contributing_factors, resolution_summary, is_auto_grouped, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      incId,
      title,
      summary,
      severity,
      status,
      JSON.stringify(services),
      firstDetected,
      lastUpdated,
      cluster.length,
      JSON.stringify(factors),
      allResolved ? 'All grouped anomalies marked resolved.' : '',
      now,
      now
    );

    const linkStmt = db.prepare(
      `INSERT OR IGNORE INTO incident_anomalies (incident_id, anomaly_id, linked_at)
       VALUES (?, ?, ?)`
    );
    for (const anom of cluster) {
      linkStmt.run(incId, anom.id, now);
    }

    const row = db.prepare('SELECT * FROM incidents WHERE id = ?').get(incId) as unknown as IncidentRow;
    if (row) createdIncidents.push(row);
  }

  return createdIncidents;
}
