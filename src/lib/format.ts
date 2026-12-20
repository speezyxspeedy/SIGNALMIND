import { METRIC_OPTIONS, type MetricName } from '../types';

export function formatShortTime(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(11, 16);
}

export function formatDateTime(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;
}

export function formatMetricValue(metric: MetricName | string, value: number): string {
  const opt = METRIC_OPTIONS.find((m) => m.value === metric);
  if (!opt) return Number(value).toFixed(2);
  if (metric === 'request_count') return Math.round(value).toLocaleString();
  if (metric === 'error_rate') return `${Number(value).toFixed(2)}%`;
  return `${Number(value).toFixed(1)}${opt.unit === 'ms' ? ' ms' : opt.unit === 'MB/s' ? ' MB/s' : opt.unit}`;
}

export function getMetricShortLabel(metric: string): string {
  return METRIC_OPTIONS.find((m) => m.value === metric)?.short ?? metric;
}

export function getMetricLabel(metric: string): string {
  return METRIC_OPTIONS.find((m) => m.value === metric)?.label ?? metric;
}

export function formatNumber(n: number, decimals = 1): string {
  if (Number.isNaN(n)) return '0';
  return n.toLocaleString(undefined, { maximumFractionDigits: decimals, minimumFractionDigits: decimals });
}

export function formatOperator(op: string): string {
  switch (op) {
    case 'gt':
      return '>';
    case 'gte':
      return '>=';
    case 'lt':
      return '<';
    case 'lte':
      return '<=';
    case 'eq':
      return '=';
    default:
      return op;
  }
}
