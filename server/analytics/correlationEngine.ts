import { METRIC_LABELS, METRIC_NAMES, type MetricName, type MetricRow } from '../types.ts';

export interface CorrelationPair {
  metricA: MetricName;
  metricB: MetricName;
  labelA: string;
  labelB: string;
  pearson: number;
  strength: 'very strong' | 'strong' | 'moderate' | 'weak' | 'negligible';
  direction: 'positive' | 'negative' | 'none';
  sampleSize: number;
  interpretation: string;
}

export interface CorrelationReport {
  service: string;
  sampleSize: number;
  metrics: MetricName[];
  matrix: number[][];
  pairs: CorrelationPair[];
  serviceCorrelations: Array<{
    serviceA: string;
    serviceB: string;
    metric: MetricName;
    pearson: number;
    sampleSize: number;
  }>;
  disclaimer: string;
}

function round(n: number, d = 3): number {
  const f = Math.pow(10, d);
  return Math.round(n * f) / f;
}

export function pearsonCorrelation(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return 0;

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }

  const denom = Math.sqrt(denX * denY);
  if (denom < 1e-12) return 0;
  return Math.max(-1, Math.min(1, num / denom));
}

function classifyStrength(r: number): CorrelationPair['strength'] {
  const abs = Math.abs(r);
  if (abs >= 0.8) return 'very strong';
  if (abs >= 0.6) return 'strong';
  if (abs >= 0.4) return 'moderate';
  if (abs >= 0.2) return 'weak';
  return 'negligible';
}

export function computeCorrelationReport(
  rows: MetricRow[],
  serviceFilter = 'all',
  crossServiceMetric: MetricName = 'request_latency'
): CorrelationReport {
  const filtered =
    serviceFilter && serviceFilter !== 'all'
      ? rows.filter((r) => r.service_name === serviceFilter)
      : rows;

  const seriesByMetric: Record<MetricName, number[]> = {
    cpu_usage: [],
    memory_usage: [],
    request_latency: [],
    error_rate: [],
    request_count: [],
    network_usage: [],
  };

  for (const row of filtered) {
    for (const m of METRIC_NAMES) {
      seriesByMetric[m].push(Number(row[m]));
    }
  }

  const matrix: number[][] = [];
  const pairs: CorrelationPair[] = [];

  for (let i = 0; i < METRIC_NAMES.length; i++) {
    const rowArr: number[] = [];
    for (let j = 0; j < METRIC_NAMES.length; j++) {
      const r = i === j ? 1 : round(pearsonCorrelation(seriesByMetric[METRIC_NAMES[i]], seriesByMetric[METRIC_NAMES[j]]), 3);
      rowArr.push(r);
      if (j > i) {
        const strength = classifyStrength(r);
        const direction = Math.abs(r) < 0.15 ? 'none' : r > 0 ? 'positive' : 'negative';
        const labelA = METRIC_LABELS[METRIC_NAMES[i]];
        const labelB = METRIC_LABELS[METRIC_NAMES[j]];
        const interpretation =
          direction === 'none'
            ? `${labelA} and ${labelB} show negligible linear co-movement (r=${r}).`
            : `${labelA} and ${labelB} exhibit a ${strength} ${direction} linear correlation (r=${r}). Co-movement does not imply causation.`;
        pairs.push({
          metricA: METRIC_NAMES[i],
          metricB: METRIC_NAMES[j],
          labelA,
          labelB,
          pearson: r,
          strength,
          direction,
          sampleSize: filtered.length,
          interpretation,
        });
      }
    }
    matrix.push(rowArr);
  }

  pairs.sort((a, b) => Math.abs(b.pearson) - Math.abs(a.pearson));

  // Cross-service correlation aligned by timestamp bucket (minute precision)
  const services = Array.from(new Set(rows.map((r) => r.service_name))).sort();
  const bucketsByService = new Map<string, Map<string, number>>();

  for (const row of rows) {
    const bucket = row.timestamp.slice(0, 16); // YYYY-MM-DDTHH:mm
    if (!bucketsByService.has(row.service_name)) {
      bucketsByService.set(row.service_name, new Map());
    }
    bucketsByService.get(row.service_name)!.set(bucket, Number(row[crossServiceMetric]));
  }

  const serviceCorrelations: CorrelationReport['serviceCorrelations'] = [];
  for (let i = 0; i < services.length; i++) {
    for (let j = i + 1; j < services.length; j++) {
      const mapA = bucketsByService.get(services[i]);
      const mapB = bucketsByService.get(services[j]);
      if (!mapA || !mapB) continue;

      const xs: number[] = [];
      const ys: number[] = [];
      for (const [ts, valA] of mapA.entries()) {
        const valB = mapB.get(ts);
        if (valB !== undefined) {
          xs.push(valA);
          ys.push(valB);
        }
      }
      if (xs.length >= 5) {
        serviceCorrelations.push({
          serviceA: services[i],
          serviceB: services[j],
          metric: crossServiceMetric,
          pearson: round(pearsonCorrelation(xs, ys), 3),
          sampleSize: xs.length,
        });
      }
    }
  }
  serviceCorrelations.sort((a, b) => Math.abs(b.pearson) - Math.abs(a.pearson));

  return {
    service: serviceFilter,
    sampleSize: filtered.length,
    metrics: METRIC_NAMES,
    matrix,
    pairs,
    serviceCorrelations,
    disclaimer:
      'Pearson correlation measures linear statistical co-movement between metrics (-1.0 to +1.0). A high correlation indicates metrics moved together in the observed window — it does not prove causation or root cause.',
  };
}
