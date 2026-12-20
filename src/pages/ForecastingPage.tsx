import { useCallback, useEffect, useState } from 'react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiFetch } from '../lib/api';
import { formatShortTime } from '../lib/format';
import { METRIC_OPTIONS, type MetricName, type ServiceSummary } from '../types';

interface ForecastPayload {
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
  points: Array<{
    timestamp: string;
    actual?: number;
    smaForecast?: number;
    expForecast?: number;
    lowerBound?: number;
    upperBound?: number;
    isForecast: boolean;
  }>;
  summary: {
    lastObserved: number;
    projectedEndSma: number;
    projectedEndExp: number;
    trendDirection: 'rising' | 'falling' | 'stable';
  };
  limitations: string[];
}

export function ForecastingPage({ revision }: { revision: number }) {
  const [services, setServices] = useState<ServiceSummary[]>([]);
  const [service, setService] = useState('billing-service');
  const [metric, setMetric] = useState<MetricName>('memory_usage');
  const [method, setMethod] = useState<'both' | 'sma' | 'exponential_smoothing'>('both');
  const [horizon, setHorizon] = useState(16);
  const [windowSize, setWindowSize] = useState(8);
  const [alpha, setAlpha] = useState(0.35);
  const [data, setData] = useState<ForecastPayload | null>(null);

  useEffect(() => {
    apiFetch<{ services: ServiceSummary[] }>('/api/services')
      .then((res) => {
        setServices(res.services);
        if (res.services.length > 0 && !res.services.some((s) => s.name === service)) {
          setService(res.services[0].name);
        }
      })
      .catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    const res = await apiFetch<ForecastPayload>(
      `/api/forecast?service=${encodeURIComponent(service)}&metric=${encodeURIComponent(metric)}&method=${method}&horizon=${horizon}&window=${windowSize}&alpha=${alpha}`
    );
    setData(res);
  }, [service, metric, method, horizon, windowSize, alpha]);

  useEffect(() => {
    load();
  }, [load, revision]);

  const chartData = (data?.points ?? []).map((pt) => ({
    ...pt,
    label: formatShortTime(pt.timestamp),
    bandRange: pt.lowerBound !== undefined && pt.upperBound !== undefined ? [pt.lowerBound, pt.upperBound] : undefined,
  }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[#F1F3F5]">Forecasting Lab</h1>
        <p className="mt-1 text-xs text-[#9BA3B0]">
          Short-horizon projections using Simple Moving Average and Holt damped-trend exponential smoothing. Forecasts are statistical estimates, never guaranteed outcomes.
        </p>
      </div>

      {/* Controls */}
      <div className="grid grid-cols-1 gap-3 rounded-md border border-[#22262E] bg-[#111317] p-4 sm:grid-cols-2 lg:grid-cols-5">
        <label className="space-y-1 text-xs">
          <span className="text-[#9BA3B0]">Service</span>
          <select
            value={service}
            onChange={(e) => setService(e.target.value)}
            className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-2.5 py-1.5 text-xs text-[#F1F3F5]"
          >
            {services.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-xs">
          <span className="text-[#9BA3B0]">Metric</span>
          <select
            value={metric}
            onChange={(e) => setMetric(e.target.value as MetricName)}
            className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-2.5 py-1.5 text-xs text-[#F1F3F5]"
          >
            {METRIC_OPTIONS.filter((m) =>
              ['cpu_usage', 'memory_usage', 'request_latency', 'error_rate'].includes(m.value)
            ).map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-xs">
          <span className="text-[#9BA3B0]">Model</span>
          <select
            value={method}
            onChange={(e) => setMethod(e.target.value as 'both' | 'sma' | 'exponential_smoothing')}
            className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-2.5 py-1.5 text-xs text-[#F1F3F5]"
          >
            <option value="both">Compare both</option>
            <option value="sma">Moving average (SMA)</option>
            <option value="exponential_smoothing">Exponential smoothing</option>
          </select>
        </label>

        <label className="space-y-1 text-xs">
          <div className="flex justify-between text-[#9BA3B0]">
            <span>Horizon (steps)</span>
            <span className="font-mono text-[#F1F3F5]">{horizon}</span>
          </div>
          <input
            type="range"
            min={6}
            max={36}
            value={horizon}
            onChange={(e) => setHorizon(Number(e.target.value))}
            className="w-full accent-[#3B82F6]"
          />
        </label>

        <label className="space-y-1 text-xs">
          <div className="flex justify-between text-[#9BA3B0]">
            <span>Smoothing α / Window</span>
            <span className="font-mono text-[#F1F3F5]">
              {alpha.toFixed(2)} / {windowSize}
            </span>
          </div>
          <div className="flex gap-2">
            <input
              type="range"
              min={0.1}
              max={0.85}
              step={0.05}
              value={alpha}
              onChange={(e) => setAlpha(Number(e.target.value))}
              className="w-1/2 accent-[#3B82F6]"
            />
            <input
              type="range"
              min={3}
              max={18}
              step={1}
              value={windowSize}
              onChange={(e) => setWindowSize(Number(e.target.value))}
              className="w-1/2 accent-[#8B5CF6]"
            />
          </div>
        </label>
      </div>

      {/* Summary metrics */}
      {data && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <div className="rounded-md border border-[#22262E] bg-[#111317] px-4 py-3">
            <div className="text-xs text-[#6C7483]">Last observed</div>
            <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#F1F3F5]">
              {data.summary.lastObserved.toFixed(1)} {data.unit}
            </div>
          </div>
          <div className="rounded-md border border-[#22262E] bg-[#111317] px-4 py-3">
            <div className="text-xs text-[#6C7483]">Projected (Exp.)</div>
            <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#3B82F6]">
              {data.summary.projectedEndExp.toFixed(1)} {data.unit}
            </div>
          </div>
          <div className="rounded-md border border-[#22262E] bg-[#111317] px-4 py-3">
            <div className="text-xs text-[#6C7483]">Projected (SMA)</div>
            <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#8B5CF6]">
              {data.summary.projectedEndSma.toFixed(1)} {data.unit}
            </div>
          </div>
          <div className="rounded-md border border-[#22262E] bg-[#111317] px-4 py-3">
            <div className="text-xs text-[#6C7483]">In-sample MAE</div>
            <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#F1F3F5]">
              {data.mae.toFixed(2)} {data.unit}
            </div>
          </div>
          <div className="rounded-md border border-[#22262E] bg-[#111317] px-4 py-3">
            <div className="text-xs text-[#6C7483]">In-sample RMSE</div>
            <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#F1F3F5]">
              {data.rmse.toFixed(2)} {data.unit}
            </div>
          </div>
        </div>
      )}

      {/* Forecast Chart */}
      <section className="rounded-md border border-[#22262E] bg-[#111317] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#F1F3F5]">
              {data?.metricLabel ?? 'Metric'} forecast — {service}
            </h2>
            <p className="text-[11px] text-[#6C7483]">
              Solid white: observed · Blue: Holt exponential smoothing · Purple: SMA · Shaded band: widening ~90% residual prediction interval ({data?.stepMinutes ?? 5}m step)
            </p>
          </div>
        </div>

        <ResponsiveContainer width="100%" height={340}>
          <ComposedChart data={chartData}>
            <CartesianGrid stroke="#1C2028" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="label" stroke="#6C7483" fontSize={11} tickLine={false} axisLine={false} />
            <YAxis stroke="#6C7483" fontSize={11} tickLine={false} axisLine={false} unit={data?.unit === 'ms' ? 'ms' : '%'} />
            <Tooltip
              contentStyle={{
                backgroundColor: '#0A0B0D',
                border: '1px solid #2E3440',
                borderRadius: '6px',
                fontSize: '12px',
                fontFamily: '"JetBrains Mono", monospace',
              }}
            />
            <Area
              type="monotone"
              dataKey="bandRange"
              name="Prediction range"
              stroke="none"
              fill="#3B82F6"
              fillOpacity={0.14}
              isAnimationActive={false}
            />
            <Line
              type="monotone"
              dataKey="actual"
              name="Observed"
              stroke="#F1F3F5"
              strokeWidth={1.9}
              dot={false}
              isAnimationActive={false}
            />
            {(method === 'both' || method === 'exponential_smoothing') && (
              <Line
                type="monotone"
                dataKey="expForecast"
                name="Exp. smoothing"
                stroke="#3B82F6"
                strokeDasharray="5 4"
                strokeWidth={1.75}
                dot={false}
                isAnimationActive={false}
              />
            )}
            {(method === 'both' || method === 'sma') && (
              <Line
                type="monotone"
                dataKey="smaForecast"
                name="Moving average"
                stroke="#A78BFA"
                strokeDasharray="3 3"
                strokeWidth={1.5}
                dot={false}
                isAnimationActive={false}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </section>

      {/* Limitations */}
      {data && (
        <section className="rounded-md border border-[#22262E] bg-[#111317] p-4">
          <h2 className="text-sm font-semibold text-[#F1F3F5]">Model limitations & assumptions</h2>
          <ul className="mt-2 space-y-1.5 text-xs text-[#9BA3B0] list-disc list-inside">
            {data.limitations.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
