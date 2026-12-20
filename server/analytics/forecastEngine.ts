import { METRIC_LABELS, METRIC_UNITS, type MetricName, type MetricRow } from '../types.ts';

export interface ForecastPoint {
  timestamp: string;
  actual?: number;
  smaForecast?: number;
  expForecast?: number;
  lowerBound?: number;
  upperBound?: number;
  isForecast: boolean;
}

export interface ForecastResult {
  service: string;
  metric: MetricName;
  metricLabel: string;
  unit: string;
  method: 'sma' | 'exponential_smoothing' | 'both';
  horizonSteps: number;
  stepMinutes: number;
  windowSize: number;
  alpha: number;
  beta: number;
  residualStd: number;
  mae: number;
  rmse: number;
  points: ForecastPoint[];
  summary: {
    lastObserved: number;
    projectedEndSma: number;
    projectedEndExp: number;
    trendDirection: 'rising' | 'falling' | 'stable';
  };
  limitations: string[];
}

function round(n: number, d = 2): number {
  const f = Math.pow(10, d);
  return Math.round(n * f) / f;
}

export function generateForecast(
  rows: MetricRow[],
  service: string,
  metric: MetricName,
  options: {
    horizonSteps?: number;
    windowSize?: number;
    alpha?: number;
    beta?: number;
    method?: 'sma' | 'exponential_smoothing' | 'both';
  } = {}
): ForecastResult {
  const sorted = [...rows]
    .filter((r) => r.service_name === service)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  const horizonSteps = Math.min(48, Math.max(4, options.horizonSteps ?? 16));
  const windowSize = Math.min(24, Math.max(3, options.windowSize ?? 8));
  const alpha = Math.min(0.95, Math.max(0.05, options.alpha ?? 0.35));
  const beta = Math.min(0.6, Math.max(0.01, options.beta ?? 0.12));
  const method = options.method ?? 'both';

  const unit = METRIC_UNITS[metric];
  const metricLabel = METRIC_LABELS[metric];

  if (sorted.length < 4) {
    return {
      service,
      metric,
      metricLabel,
      unit,
      method,
      horizonSteps,
      stepMinutes: 5,
      windowSize,
      alpha,
      beta,
      residualStd: 0,
      mae: 0,
      rmse: 0,
      points: sorted.map((r) => ({
        timestamp: r.timestamp,
        actual: round(Number(r[metric])),
        isForecast: false,
      })),
      summary: {
        lastObserved: sorted.length ? round(Number(sorted[sorted.length - 1][metric])) : 0,
        projectedEndSma: 0,
        projectedEndExp: 0,
        trendDirection: 'stable',
      },
      limitations: [
        'Insufficient historical observations (minimum 4 samples required) to compute reliable smoothing forecasts.',
      ],
    };
  }

  // Estimate median step interval in milliseconds
  const intervals: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const dt = new Date(sorted[i].timestamp).getTime() - new Date(sorted[i - 1].timestamp).getTime();
    if (dt > 0 && dt < 24 * 3600 * 1000) intervals.push(dt);
  }
  intervals.sort((a, b) => a - b);
  const stepMs = intervals.length ? intervals[Math.floor(intervals.length / 2)] : 5 * 60 * 1000;
  const stepMinutes = Math.max(1, Math.round(stepMs / 60000));

  const values = sorted.map((r) => Number(r[metric]));

  // Holt Double Exponential Smoothing (level + damped trend)
  let level = values[0];
  let trend = values[1] - values[0];
  const fittedExp: number[] = [values[0]];
  const residuals: number[] = [];
  const damping = 0.85;

  for (let t = 1; t < values.length; t++) {
    const oneStepAhead = level + damping * trend;
    fittedExp.push(oneStepAhead);
    residuals.push(values[t] - oneStepAhead);

    const prevLevel = level;
    level = alpha * values[t] + (1 - alpha) * (level + damping * trend);
    trend = beta * (level - prevLevel) + (1 - beta) * damping * trend;
  }

  // In-sample error metrics (MAE, RMSE, residual std)
  const absErrors = residuals.map((e) => Math.abs(e));
  const mae = absErrors.length ? absErrors.reduce((a, b) => a + b, 0) / absErrors.length : 0;
  const mse = residuals.length ? residuals.reduce((a, b) => a + b * b, 0) / residuals.length : 0;
  const rmse = Math.sqrt(mse);
  const meanRes = residuals.length ? residuals.reduce((a, b) => a + b, 0) / residuals.length : 0;
  const resVar =
    residuals.length > 1
      ? residuals.reduce((a, b) => a + (b - meanRes) ** 2, 0) / (residuals.length - 1)
      : mse;
  const residualStd = Math.sqrt(Math.max(resVar, 0.0001));

  // Keep last 48 historical points for clean chart legibility
  const historySliceStart = Math.max(0, sorted.length - 48);
  const points: ForecastPoint[] = [];

  for (let i = historySliceStart; i < sorted.length; i++) {
    const winStart = Math.max(0, i - windowSize + 1);
    const slice = values.slice(winStart, i + 1);
    const smaVal = slice.reduce((a, b) => a + b, 0) / slice.length;

    points.push({
      timestamp: sorted[i].timestamp,
      actual: round(values[i]),
      smaForecast: method === 'sma' || method === 'both' ? round(smaVal) : undefined,
      expForecast: method === 'exponential_smoothing' || method === 'both' ? round(fittedExp[i]) : undefined,
      isForecast: false,
    });
  }

  // Roll forward SMA and Holt damped-trend forecasts
  const isBoundedPct = metric === 'cpu_usage' || metric === 'memory_usage' || metric === 'error_rate';
  const clampMetric = (v: number) => {
    const nonNeg = Math.max(0, v);
    return isBoundedPct ? Math.min(100, nonNeg) : nonNeg;
  };

  const smaBuffer = [...values.slice(-windowSize)];
  const lastTs = new Date(sorted[sorted.length - 1].timestamp).getTime();

  let projectedEndSma = values[values.length - 1];
  let projectedEndExp = level;
  let cumulativeDamp = 0;

  for (let h = 1; h <= horizonSteps; h++) {
    const ts = new Date(lastTs + h * stepMs).toISOString();
    const smaNext = clampMetric(smaBuffer.reduce((a, b) => a + b, 0) / smaBuffer.length);
    smaBuffer.push(smaNext);
    if (smaBuffer.length > windowSize) smaBuffer.shift();

    cumulativeDamp += Math.pow(damping, h);
    const expNext = clampMetric(level + cumulativeDamp * trend);

    // 80% / ~90% widening uncertainty band based on residual std * sqrt(h)
    const bandHalfWidth = 1.645 * residualStd * Math.sqrt(h * 0.65 + 0.35);
    const anchor = method === 'sma' ? smaNext : expNext;

    projectedEndSma = smaNext;
    projectedEndExp = expNext;

    points.push({
      timestamp: ts,
      smaForecast: method === 'sma' || method === 'both' ? round(smaNext) : undefined,
      expForecast: method === 'exponential_smoothing' || method === 'both' ? round(expNext) : undefined,
      lowerBound: round(clampMetric(anchor - bandHalfWidth)),
      upperBound: round(clampMetric(anchor + bandHalfWidth)),
      isForecast: true,
    });
  }

  const lastObserved = values[values.length - 1];
  const deltaPct = lastObserved > 0.01 ? ((projectedEndExp - lastObserved) / lastObserved) * 100 : 0;
  const trendDirection: ForecastResult['summary']['trendDirection'] =
    deltaPct > 5 ? 'rising' : deltaPct < -5 ? 'falling' : 'stable';

  return {
    service,
    metric,
    metricLabel,
    unit,
    method,
    horizonSteps,
    stepMinutes,
    windowSize,
    alpha,
    beta,
    residualStd: round(residualStd),
    mae: round(mae),
    rmse: round(rmse),
    points,
    summary: {
      lastObserved: round(lastObserved),
      projectedEndSma: round(projectedEndSma),
      projectedEndExp: round(projectedEndExp),
      trendDirection,
    },
    limitations: [
      'Forecasts are statistical extrapolations from recent historical behavior, not guaranteed future outcomes.',
      'Prediction intervals assume roughly stationary residual variance and widen with horizon distance.',
      'Sudden deployments, traffic surges, or cascading dependency failures cannot be predicted by smoothing models alone.',
      'Moving average lags abrupt regime shifts; damped exponential smoothing tracks short-term slope but omits daily/weekly seasonality.',
    ],
  };
}
