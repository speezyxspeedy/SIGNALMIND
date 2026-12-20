import crypto from 'node:crypto';
import {
  type AnomalyRow,
  type DetectionMethod,
  METRIC_LABELS,
  METRIC_NAMES,
  METRIC_UNITS,
  type MetricName,
  type MetricRow,
  type Severity,
} from '../types.ts';

export interface DetectionConfig {
  methods?: DetectionMethod[];
  services?: string[];
  metrics?: MetricName[];
  zThreshold?: number;        // default 2.6
  maWindow?: number;          // default 10
  maThreshold?: number;       // default 2.4 (in rolling std deviations)
  iqrMultiplier?: number;     // default 1.5
  isolationThreshold?: number;// default 0.62 (normalized path-length score in [0, 1])
  isolationTrees?: number;    // default 64
}

export interface DetectedAnomalyCandidate {
  id: string;
  metric_name: MetricName;
  service_name: string;
  timestamp: string;
  observed_value: number;
  expected_min: number;
  expected_max: number;
  expected_mean: number;
  severity: Severity;
  method: DetectionMethod;
  confidence_score: number;
  explanation: string;
  is_simulated: number;
}

function round(n: number, decimals = 2): number {
  const factor = Math.pow(10, decimals);
  return Math.round(n * factor) / factor;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function stdDev(values: number[], avg?: number): number {
  if (values.length < 2) return 0;
  const m = avg ?? mean(values);
  const variance = values.reduce((sum, v) => sum + (v - m) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

function robustStats(values: number[]): { median: number; q1: number; q3: number; iqr: number; mad: number } {
  const sorted = [...values].sort((a, b) => a - b);
  const q1 = percentile(sorted, 0.25);
  const median = percentile(sorted, 0.5);
  const q3 = percentile(sorted, 0.75);
  const iqr = q3 - q1;
  const absDevs = values.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = percentile(absDevs, 0.5);
  return { median, q1, q3, iqr, mad };
}

function classifySeverity(deviationRatio: number): Severity {
  if (deviationRatio >= 4.5) return 'critical';
  if (deviationRatio >= 3.2) return 'high';
  if (deviationRatio >= 2.2) return 'medium';
  return 'low';
}

function makeStableId(method: DetectionMethod, service: string, metric: MetricName, timestamp: string): string {
  const hash = crypto
    .createHash('sha1')
    .update(`${method}:${service}:${metric}:${timestamp}`)
    .digest('hex')
    .slice(0, 12);
  return `anom-${hash}`;
}

/**
 * A. Z-Score Anomaly Detection
 * Uses classical mean/std with fallback to MAD-scaled robust std so extreme spikes don't mask themselves.
 */
export function detectZScore(
  rows: MetricRow[],
  metric: MetricName,
  zThreshold = 2.6
): DetectedAnomalyCandidate[] {
  if (rows.length < 8) return [];
  const values = rows.map((r) => Number(r[metric]));
  const avg = mean(values);
  const sd = stdDev(values, avg);
  const { median, mad } = robustStats(values);
  // Use whichever scale is informative and nonzero
  const robustSd = mad * 1.4826;
  const scale = sd > 0 && robustSd > 0 ? Math.min(sd, robustSd * 1.35) : Math.max(sd, robustSd, 1e-6);
  const center = robustSd > 0 && sd > robustSd * 1.6 ? median : avg;

  const expectedMin = Math.max(0, center - zThreshold * scale);
  const expectedMax = center + zThreshold * scale;

  const results: DetectedAnomalyCandidate[] = [];
  for (const row of rows) {
    const val = Number(row[metric]);
    const z = Math.abs(val - center) / scale;
    if (z >= zThreshold) {
      // Score in [0, 1] reflecting relative statistical deviation magnitude (NOT a calibrated probability)
      const relScore = Math.min(0.99, Math.max(0.35, 1 - Math.exp(-((z - zThreshold * 0.5) / 2.2))));
      const direction = val > center ? 'above' : 'below';
      const unit = METRIC_UNITS[metric];
      results.push({
        id: makeStableId('zscore', row.service_name, metric, row.timestamp),
        metric_name: metric,
        service_name: row.service_name,
        timestamp: row.timestamp,
        observed_value: round(val),
        expected_min: round(expectedMin),
        expected_max: round(expectedMax),
        expected_mean: round(center),
        severity: classifySeverity(z),
        method: 'zscore',
        confidence_score: round(relScore, 3),
        explanation: `${METRIC_LABELS[metric]} recorded ${round(val)}${unit}, which is ${round(z, 2)}σ ${direction} baseline (${round(center)}${unit}). Exceeds configured Z-score threshold of ${zThreshold}σ. Relative deviation index (not a calibrated probability).`,
        is_simulated: row.is_simulated ?? 0,
      });
    }
  }
  return results;
}

/**
 * B. Rolling Moving Average Detection
 * Compares each point against the trailing window mean & std deviation (excluding the current point).
 */
export function detectMovingAverage(
  rows: MetricRow[],
  metric: MetricName,
  windowSize = 10,
  thresholdSigma = 2.4
): DetectedAnomalyCandidate[] {
  if (rows.length < windowSize + 3) return [];
  const sorted = [...rows].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const values = sorted.map((r) => Number(r[metric]));
  const globalSd = Math.max(stdDev(values), 1e-6);
  const results: DetectedAnomalyCandidate[] = [];

  for (let i = windowSize; i < sorted.length; i++) {
    const window = values.slice(i - windowSize, i);
    const rollingMean = mean(window);
    const rollingSd = Math.max(stdDev(window, rollingMean), globalSd * 0.25, 1e-6);
    const val = values[i];
    const deviation = Math.abs(val - rollingMean);
    const ratio = deviation / rollingSd;
    const pctDiff = rollingMean > 0.001 ? ((val - rollingMean) / rollingMean) * 100 : 0;

    if (ratio >= thresholdSigma && Math.abs(pctDiff) >= 18) {
      const expectedMin = Math.max(0, rollingMean - thresholdSigma * rollingSd);
      const expectedMax = rollingMean + thresholdSigma * rollingSd;
      const relScore = Math.min(0.99, Math.max(0.35, 1 - Math.exp(-ratio / 3.0)));
      const unit = METRIC_UNITS[metric];
      const row = sorted[i];

      results.push({
        id: makeStableId('moving_average', row.service_name, metric, row.timestamp),
        metric_name: metric,
        service_name: row.service_name,
        timestamp: row.timestamp,
        observed_value: round(val),
        expected_min: round(expectedMin),
        expected_max: round(expectedMax),
        expected_mean: round(rollingMean),
        severity: classifySeverity(ratio * 0.95),
        method: 'moving_average',
        confidence_score: round(relScore, 3),
        explanation: `${METRIC_LABELS[metric]} shifted ${pctDiff > 0 ? '+' : ''}${round(pctDiff, 1)}% (${round(val)}${unit}) relative to its ${windowSize}-sample rolling mean (${round(rollingMean)}${unit} ± ${round(rollingSd, 2)}). Relative deviation index (not a calibrated probability).`,
        is_simulated: row.is_simulated ?? 0,
      });
    }
  }
  return results;
}

/**
 * C. Interquartile Range (IQR) Outlier Detection
 * Flags points outside [Q1 - k*IQR, Q3 + k*IQR].
 */
export function detectIQR(
  rows: MetricRow[],
  metric: MetricName,
  multiplier = 1.5
): DetectedAnomalyCandidate[] {
  if (rows.length < 8) return [];
  const values = rows.map((r) => Number(r[metric]));
  const { median, q1, q3, iqr } = robustStats(values);
  if (iqr < 1e-6) return [];

  const lower = Math.max(0, q1 - multiplier * iqr);
  const upper = q3 + multiplier * iqr;
  const results: DetectedAnomalyCandidate[] = [];

  for (const row of rows) {
    const val = Number(row[metric]);
    if (val < lower || val > upper) {
      const distanceFromFence = val > upper ? val - upper : lower - val;
      const ratio = (distanceFromFence / iqr) + 1.8;
      const relScore = Math.min(0.98, Math.max(0.38, 1 - Math.exp(-ratio / 2.8)));
      const unit = METRIC_UNITS[metric];
      const fenceLabel = val > upper ? `upper fence (${round(upper)}${unit})` : `lower fence (${round(lower)}${unit})`;

      results.push({
        id: makeStableId('iqr', row.service_name, metric, row.timestamp),
        metric_name: metric,
        service_name: row.service_name,
        timestamp: row.timestamp,
        observed_value: round(val),
        expected_min: round(lower),
        expected_max: round(upper),
        expected_mean: round(median),
        severity: classifySeverity(ratio),
        method: 'iqr',
        confidence_score: round(relScore, 3),
        explanation: `${METRIC_LABELS[metric]} value ${round(val)}${unit} fell outside the ${multiplier}×IQR ${fenceLabel}. Distribution Q1=${round(q1)}${unit}, median=${round(median)}${unit}, Q3=${round(q3)}${unit}. Statistical outlier indicator (not a calibrated probability).`,
        is_simulated: row.is_simulated ?? 0,
      });
    }
  }
  return results;
}

/**
 * D. Multivariate Isolation Forest (Liu, Ting & Zhou 2008)
 * Pure TypeScript deterministic-seeded implementation with genuine binary isolation trees,
 * Euler-Mascheroni path length normalization c(n), and per-feature contribution attribution.
 */
interface IsoNode {
  size: number;
  splitFeature?: number;
  splitValue?: number;
  left?: IsoNode;
  right?: IsoNode;
}

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function cFactor(n: number): number {
  if (n <= 1) return 0;
  if (n === 2) return 1;
  const euler = 0.5772156649;
  return 2 * (Math.log(n - 1) + euler) - (2 * (n - 1)) / n;
}

function buildIsoTree(
  points: number[][],
  depth: number,
  maxDepth: number,
  rng: () => number
): IsoNode {
  if (depth >= maxDepth || points.length <= 1) {
    return { size: points.length };
  }
  const numFeatures = points[0].length;
  const startFeature = Math.floor(rng() * numFeatures);

  // Find a feature with non-zero variance
  let chosenFeature = -1;
  let minVal = 0;
  let maxVal = 0;
  for (let offset = 0; offset < numFeatures; offset++) {
    const f = (startFeature + offset) % numFeatures;
    let fMin = Infinity;
    let fMax = -Infinity;
    for (const p of points) {
      if (p[f] < fMin) fMin = p[f];
      if (p[f] > fMax) fMax = p[f];
    }
    if (fMax - fMin > 1e-9) {
      chosenFeature = f;
      minVal = fMin;
      maxVal = fMax;
      break;
    }
  }

  if (chosenFeature === -1) {
    return { size: points.length };
  }

  const splitValue = minVal + rng() * (maxVal - minVal);
  const leftPts: number[][] = [];
  const rightPts: number[][] = [];
  for (const p of points) {
    if (p[chosenFeature] < splitValue) {
      leftPts.push(p);
    } else {
      rightPts.push(p);
    }
  }

  if (leftPts.length === 0 || rightPts.length === 0) {
    return { size: points.length };
  }

  return {
    size: points.length,
    splitFeature: chosenFeature,
    splitValue,
    left: buildIsoTree(leftPts, depth + 1, maxDepth, rng),
    right: buildIsoTree(rightPts, depth + 1, maxDepth, rng),
  };
}

function pathLength(point: number[], node: IsoNode, currentDepth = 0): number {
  if (node.splitFeature === undefined || node.splitValue === undefined || !node.left || !node.right) {
    return currentDepth + cFactor(node.size);
  }
  if (point[node.splitFeature] < node.splitValue) {
    return pathLength(point, node.left, currentDepth + 1);
  }
  return pathLength(point, node.right, currentDepth + 1);
}

export function detectIsolationForest(
  rows: MetricRow[],
  options: { numTrees?: number; threshold?: number; features?: MetricName[] } = {}
): DetectedAnomalyCandidate[] {
  const features = options.features ?? METRIC_NAMES;
  const numTrees = Math.min(128, Math.max(24, options.numTrees ?? 64));
  const threshold = options.threshold ?? 0.62;

  if (rows.length < 16 || features.length < 2) return [];

  // Compute robust stats for standardization so all dimensions contribute fairly
  const stats = features.map((f) => {
    const vals = rows.map((r) => Number(r[f]));
    const avg = mean(vals);
    const sd = Math.max(stdDev(vals, avg), 1e-6);
    const { median, mad } = robustStats(vals);
    const scale = Math.max(mad * 1.4826, sd * 0.6, 1e-6);
    return { feature: f, avg, sd, median, scale };
  });

  const matrix = rows.map((row) =>
    stats.map((s) => (Number(row[s.feature]) - s.median) / s.scale)
  );

  const sampleSize = Math.min(128, matrix.length);
  const maxDepth = Math.ceil(Math.log2(sampleSize));
  const rng = createSeededRng(42079);

  const trees: IsoNode[] = [];
  for (let t = 0; t < numTrees; t++) {
    const sample: number[][] = [];
    for (let i = 0; i < sampleSize; i++) {
      const idx = Math.floor(rng() * matrix.length);
      sample.push(matrix[idx]);
    }
    trees.push(buildIsoTree(sample, 0, maxDepth, rng));
  }

  const cn = cFactor(sampleSize);
  if (cn <= 0) return [];

  const results: DetectedAnomalyCandidate[] = [];
  for (let i = 0; i < rows.length; i++) {
    const point = matrix[i];
    let totalPath = 0;
    for (const tree of trees) {
      totalPath += pathLength(point, tree, 0);
    }
    const avgPath = totalPath / numTrees;
    // Standard Liu et al. anomaly score s(x, n) = 2^(-E(h(x))/c(n))
    const score = Math.pow(2, -avgPath / cn);

    if (score >= threshold) {
      // Attribute to the feature with the largest standardized deviation from median
      let topIdx = 0;
      let maxAbsZ = -1;
      for (let f = 0; f < point.length; f++) {
        const absZ = Math.abs(point[f]);
        if (absZ > maxAbsZ) {
          maxAbsZ = absZ;
          topIdx = f;
        }
      }

      const contributing = point
        .map((z, idx) => ({ feature: stats[idx].feature, absZ: Math.abs(z), z }))
        .sort((a, b) => b.absZ - a.absZ)
        .slice(0, 3)
        .map((c) => `${METRIC_LABELS[c.feature]} (${c.z >= 0 ? '+' : ''}${round(c.z, 1)}σ)`)
        .join(', ');

      const topStat = stats[topIdx];
      const topMetric = topStat.feature;
      const row = rows[i];
      const val = Number(row[topMetric]);
      const expectedMin = Math.max(0, topStat.median - 2 * topStat.scale);
      const expectedMax = topStat.median + 2 * topStat.scale;
      const severity: Severity =
        score >= 0.78 ? 'critical' : score >= 0.71 ? 'high' : score >= 0.65 ? 'medium' : 'low';
      const unit = METRIC_UNITS[topMetric];

      results.push({
        id: makeStableId('isolation_forest', row.service_name, topMetric, row.timestamp),
        metric_name: topMetric,
        service_name: row.service_name,
        timestamp: row.timestamp,
        observed_value: round(val),
        expected_min: round(expectedMin),
        expected_max: round(expectedMax),
        expected_mean: round(topStat.median),
        severity,
        method: 'isolation_forest',
        confidence_score: round(Math.min(0.99, score), 3),
        explanation: `Multivariate Isolation Forest (${numTrees} trees) isolated this sample with anomaly score ${round(score, 3)} (threshold ${threshold}). Primary deviating features: ${contributing}. Observed ${METRIC_LABELS[topMetric]}: ${round(val)}${unit}. Unsupervised isolation score (not a calibrated probability).`,
        is_simulated: row.is_simulated ?? 0,
      });
    }
  }

  return results;
}

export function runAnomalyDetectionOnSeries(
  rowsByService: Map<string, MetricRow[]>,
  config: DetectionConfig = {}
): DetectedAnomalyCandidate[] {
  const methods = config.methods ?? ['zscore', 'moving_average', 'iqr', 'isolation_forest'];
  const metrics = config.metrics ?? METRIC_NAMES;
  const allCandidates: DetectedAnomalyCandidate[] = [];

  for (const [serviceName, serviceRows] of rowsByService.entries()) {
    if (config.services && config.services.length > 0 && !config.services.includes(serviceName)) {
      continue;
    }
    const sorted = [...serviceRows].sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    for (const metric of metrics) {
      if (methods.includes('zscore')) {
        allCandidates.push(...detectZScore(sorted, metric, config.zThreshold ?? 2.6));
      }
      if (methods.includes('moving_average')) {
        allCandidates.push(
          ...detectMovingAverage(sorted, metric, config.maWindow ?? 10, config.maThreshold ?? 2.4)
        );
      }
      if (methods.includes('iqr')) {
        allCandidates.push(...detectIQR(sorted, metric, config.iqrMultiplier ?? 1.5));
      }
    }

    if (methods.includes('isolation_forest')) {
      allCandidates.push(
        ...detectIsolationForest(sorted, {
          numTrees: config.isolationTrees ?? 64,
          threshold: config.isolationThreshold ?? 0.62,
          features: metrics.length >= 2 ? metrics : METRIC_NAMES,
        })
      );
    }
  }

  return allCandidates;
}

export function sortAnomaliesBySeverityAndTime(anomalies: AnomalyRow[]): AnomalyRow[] {
  const rank: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1 };
  return [...anomalies].sort((a, b) => {
    const diff = rank[b.severity] - rank[a.severity];
    if (diff !== 0) return diff;
    return b.timestamp.localeCompare(a.timestamp);
  });
}
