import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  type AlertEventRow,
  type AlertRuleRow,
  type AnomalyRow,
  METRIC_LABELS,
  METRIC_NAMES,
  type MetricName,
  type MetricRow,
} from '../types.ts';

function matchesOperator(value: number, op: AlertRuleRow['operator'], threshold: number): boolean {
  switch (op) {
    case 'gt':
      return value > threshold;
    case 'gte':
      return value >= threshold;
    case 'lt':
      return value < threshold;
    case 'lte':
      return value <= threshold;
    case 'eq':
      return Math.abs(value - threshold) < 1e-6;
    default:
      return false;
  }
}

export function evaluateAlertRulesForMetrics(
  db: DatabaseSync,
  metrics: MetricRow[],
  options: { bypassCooldown?: boolean } = {}
): AlertEventRow[] {
  if (metrics.length === 0) return [];
  const rules = db
    .prepare(`SELECT * FROM alert_rules WHERE enabled = 1 AND metric_name != 'critical_anomaly'`)
    .all() as unknown as AlertRuleRow[];

  if (rules.length === 0) return [];

  const triggered: AlertEventRow[] = [];
  const now = new Date();
  const nowIso = now.toISOString();

  for (const rule of rules) {
    if (!METRIC_NAMES.includes(rule.metric_name as MetricName)) continue;
    const metricName = rule.metric_name as MetricName;

    if (!options.bypassCooldown && rule.last_triggered_at) {
      const elapsedMin = (now.getTime() - new Date(rule.last_triggered_at).getTime()) / 60000;
      if (elapsedMin < rule.cooldown_minutes) continue;
    }

    const matchingRow = metrics.find((row) => {
      if (rule.service_name !== '*' && row.service_name !== rule.service_name) return false;
      const val = Number(row[metricName]);
      return matchesOperator(val, rule.operator, rule.threshold);
    });

    if (matchingRow) {
      const val = Number(matchingRow[metricName]);
      const id = `alt-${crypto.randomUUID().slice(0, 10)}`;
      const opSymbol =
        rule.operator === 'gt' ? '>' : rule.operator === 'gte' ? '>=' : rule.operator === 'lt' ? '<' : rule.operator === 'lte' ? '<=' : '==';
      const message = `${rule.name}: ${matchingRow.service_name} ${METRIC_LABELS[metricName]} reached ${val.toFixed(2)} (rule: ${opSymbol} ${rule.threshold}).`;

      db.prepare(
        `INSERT INTO alert_events
         (id, rule_id, rule_name, service_name, metric_name, observed_value, threshold, severity, message, triggered_at, acknowledged, is_simulated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      ).run(
        id,
        rule.id,
        rule.name,
        matchingRow.service_name,
        metricName,
        val,
        rule.threshold,
        rule.severity,
        message,
        matchingRow.timestamp || nowIso,
        matchingRow.is_simulated ?? 0
      );

      db.prepare('UPDATE alert_rules SET last_triggered_at = ?, updated_at = ? WHERE id = ?').run(
        nowIso,
        nowIso,
        rule.id
      );
      rule.last_triggered_at = nowIso;

      const eventRow = db.prepare('SELECT * FROM alert_events WHERE id = ?').get(id) as unknown as AlertEventRow;
      if (eventRow) triggered.push(eventRow);
    }
  }

  return triggered;
}

export function evaluateAlertRulesForAnomalies(
  db: DatabaseSync,
  anomalies: AnomalyRow[]
): AlertEventRow[] {
  const criticals = anomalies.filter((a) => a.severity === 'critical');
  if (criticals.length === 0) return [];

  const rules = db
    .prepare(`SELECT * FROM alert_rules WHERE enabled = 1 AND metric_name = 'critical_anomaly'`)
    .all() as unknown as AlertRuleRow[];

  const triggered: AlertEventRow[] = [];
  const nowIso = new Date().toISOString();

  for (const rule of rules) {
    const match = criticals.find(
      (a) => rule.service_name === '*' || a.service_name === rule.service_name
    );
    if (!match) continue;

    const id = `alt-${crypto.randomUUID().slice(0, 10)}`;
    const message = `${rule.name}: Critical anomaly on ${match.service_name} (${METRIC_LABELS[match.metric_name]} = ${match.observed_value}, detected by ${match.method}).`;

    db.prepare(
      `INSERT INTO alert_events
       (id, rule_id, rule_name, service_name, metric_name, observed_value, threshold, severity, message, triggered_at, acknowledged, is_simulated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
    ).run(
      id,
      rule.id,
      rule.name,
      match.service_name,
      match.metric_name,
      match.observed_value,
      rule.threshold,
      rule.severity,
      message,
      match.timestamp || nowIso,
      match.is_simulated ?? 0
    );

    db.prepare('UPDATE alert_rules SET last_triggered_at = ?, updated_at = ? WHERE id = ?').run(
      nowIso,
      nowIso,
      rule.id
    );

    const row = db.prepare('SELECT * FROM alert_events WHERE id = ?').get(id) as unknown as AlertEventRow;
    if (row) triggered.push(row);
  }

  return triggered;
}
