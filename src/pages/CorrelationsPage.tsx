import { useCallback, useEffect, useState } from 'react';
import {
  CartesianGrid,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import { apiFetch } from '../lib/api';
import { getMetricShortLabel } from '../lib/format';
import { METRIC_OPTIONS, type MetricName, type ServiceSummary } from '../types';

interface CorrelationPayload {
  service: string;
  sampleSize: number;
  metrics: MetricName[];
  matrix: number[][];
  pairs: Array<{
    metricA: MetricName;
    metricB: MetricName;
    labelA: string;
    labelB: string;
    pearson: number;
    strength: string;
    direction: string;
    sampleSize: number;
    interpretation: string;
  }>;
  serviceCorrelations: Array<{
    serviceA: string;
    serviceB: string;
    metric: MetricName;
    pearson: number;
    sampleSize: number;
  }>;
  disclaimer: string;
  sampledPoints: Array<Record<string, number | string>>;
}

function cellColor(r: number): string {
  const abs = Math.abs(r);
  if (r >= 0) {
    if (abs >= 0.8) return 'bg-[#3B82F6]/65 text-white';
    if (abs >= 0.6) return 'bg-[#3B82F6]/45 text-[#F1F3F5]';
    if (abs >= 0.4) return 'bg-[#3B82F6]/25 text-[#F1F3F5]';
    if (abs >= 0.2) return 'bg-[#3B82F6]/12 text-[#9BA3B0]';
    return 'bg-[#16191F] text-[#6C7483]';
  }
  if (abs >= 0.6) return 'bg-[#EF4444]/50 text-white';
  if (abs >= 0.4) return 'bg-[#EF4444]/30 text-[#F1F3F5]';
  if (abs >= 0.2) return 'bg-[#EF4444]/15 text-[#9BA3B0]';
  return 'bg-[#16191F] text-[#6C7483]';
}

export function CorrelationsPage({ revision }: { revision: number }) {
  const [data, setData] = useState<CorrelationPayload | null>(null);
  const [services, setServices] = useState<ServiceSummary[]>([]);
  const [service, setService] = useState('all');
  const [crossMetric, setCrossMetric] = useState<MetricName>('request_latency');
  const [compareX, setCompareX] = useState<MetricName>('cpu_usage');
  const [compareY, setCompareY] = useState<MetricName>('request_latency');

  const load = useCallback(async () => {
    const res = await apiFetch<CorrelationPayload>(
      `/api/correlations?service=${encodeURIComponent(service)}&metric=${encodeURIComponent(crossMetric)}`
    );
    setData(res);
  }, [service, crossMetric]);

  useEffect(() => {
    load();
  }, [load, revision]);

  useEffect(() => {
    apiFetch<{ services: ServiceSummary[] }>('/api/services')
      .then((res) => setServices(res.services))
      .catch(() => undefined);
  }, []);

  const scatterData = (data?.sampledPoints ?? []).map((p) => ({
    x: Number(p[compareX]),
    y: Number(p[compareY]),
    service: String(p.service_name),
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F1F3F5]">Correlation Intelligence</h1>
          <p className="mt-1 text-xs text-[#9BA3B0]">
            Pearson linear correlation analysis across stored metrics and services. Correlation does not imply causation.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={service}
            onChange={(e) => setService(e.target.value)}
            className="rounded-md border border-[#22262E] bg-[#111317] px-3 py-1.5 text-xs text-[#F1F3F5]"
          >
            <option value="all">All services</option>
            {services.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>
          <select
            value={crossMetric}
            onChange={(e) => setCrossMetric(e.target.value as MetricName)}
            className="rounded-md border border-[#22262E] bg-[#111317] px-3 py-1.5 text-xs text-[#F1F3F5]"
          >
            {METRIC_OPTIONS.map((m) => (
              <option key={m.value} value={m.value}>
                Cross-service: {m.short}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Explicit correlation vs causation note */}
      <div className="rounded-md border border-[#2E3440] bg-[#111317] px-4 py-3 text-xs text-[#9BA3B0]">
        <span className="font-semibold text-[#F1F3F5]">Analytical caution: </span>
        {data?.disclaimer ||
          'Pearson correlation measures linear co-movement between metrics (-1.0 to +1.0). It does not prove causation or root cause.'}
      </div>

      {/* Correlation Matrix + Scatter */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <section className="xl:col-span-7 rounded-md border border-[#22262E] bg-[#111317] p-4">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#F1F3F5]">Pearson correlation matrix</h2>
              <p className="text-[11px] text-[#6C7483]">
                n = {data?.sampleSize ?? 0} observations · click any cell to compare in scatter plot
              </p>
            </div>
          </div>

          {data && (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr>
                    <th className="p-2 text-left text-[#6C7483] font-medium" />
                    {data.metrics.map((m) => (
                      <th key={m} className="p-2 text-center text-[#9BA3B0] font-medium whitespace-nowrap">
                        {getMetricShortLabel(m)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.metrics.map((rowMetric, i) => (
                    <tr key={rowMetric}>
                      <td className="p-2 text-left text-[#9BA3B0] font-medium whitespace-nowrap">
                        {getMetricShortLabel(rowMetric)}
                      </td>
                      {data.matrix[i].map((val, j) => (
                        <td key={data.metrics[j]} className="p-1">
                          <button
                            type="button"
                            onClick={() => {
                              setCompareX(rowMetric);
                              setCompareY(data.metrics[j]);
                            }}
                            className={`w-full rounded py-2.5 text-center font-mono tabular-nums text-[11px] transition-opacity hover:opacity-85 ${cellColor(val)}`}
                          >
                            {val.toFixed(2)}
                          </button>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="xl:col-span-5 rounded-md border border-[#22262E] bg-[#111317] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#F1F3F5]">Metric comparison</h2>
            <div className="flex items-center gap-2 text-xs">
              <select
                value={compareX}
                onChange={(e) => setCompareX(e.target.value as MetricName)}
                className="rounded border border-[#22262E] bg-[#0A0B0D] px-2 py-1 text-xs text-[#F1F3F5]"
              >
                {METRIC_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>
                    X: {m.short}
                  </option>
                ))}
              </select>
              <select
                value={compareY}
                onChange={(e) => setCompareY(e.target.value as MetricName)}
                className="rounded border border-[#22262E] bg-[#0A0B0D] px-2 py-1 text-xs text-[#F1F3F5]"
              >
                {METRIC_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>
                    Y: {m.short}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <ResponsiveContainer width="100%" height={260}>
            <ScatterChart>
              <CartesianGrid stroke="#1C2028" strokeDasharray="3 3" />
              <XAxis type="number" dataKey="x" name={getMetricShortLabel(compareX)} stroke="#6C7483" fontSize={11} />
              <YAxis type="number" dataKey="y" name={getMetricShortLabel(compareY)} stroke="#6C7483" fontSize={11} />
              <ZAxis range={[24, 24]} />
              <Tooltip
                cursor={{ strokeDasharray: '3 3', stroke: '#3B82F6' }}
                contentStyle={{
                  backgroundColor: '#0A0B0D',
                  border: '1px solid #2E3440',
                  borderRadius: '6px',
                  fontSize: '11px',
                }}
              />
              <Scatter data={scatterData} fill="#3B82F6" fillOpacity={0.7} isAnimationActive={false} />
            </ScatterChart>
          </ResponsiveContainer>
        </section>
      </div>

      {/* Pair list & Cross-service correlations */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <section className="rounded-md border border-[#22262E] bg-[#111317]">
          <div className="border-b border-[#22262E] px-4 py-3">
            <h2 className="text-sm font-semibold text-[#F1F3F5]">Strongest metric relationships</h2>
          </div>
          <div className="divide-y divide-[#1C2028]">
            {(data?.pairs ?? []).slice(0, 8).map((pair) => (
              <div key={`${pair.metricA}-${pair.metricB}`} className="px-4 py-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#F1F3F5]">
                    {getMetricShortLabel(pair.metricA)} ↔ {getMetricShortLabel(pair.metricB)}
                  </span>
                  <span
                    className={`font-mono font-semibold tabular-nums ${
                      Math.abs(pair.pearson) >= 0.6
                        ? pair.pearson > 0
                          ? 'text-[#3B82F6]'
                          : 'text-[#EF4444]'
                        : 'text-[#9BA3B0]'
                    }`}
                  >
                    r = {pair.pearson.toFixed(3)}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-[#6C7483]">{pair.interpretation}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-md border border-[#22262E] bg-[#111317]">
          <div className="border-b border-[#22262E] px-4 py-3">
            <h2 className="text-sm font-semibold text-[#F1F3F5]">
              Service-level co-movement ({getMetricShortLabel(crossMetric)})
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#22262E] text-[#6C7483]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Service pair</th>
                  <th className="px-4 py-2.5 font-medium text-right">Aligned samples</th>
                  <th className="px-4 py-2.5 font-medium text-right">Pearson r</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1C2028]">
                {(data?.serviceCorrelations ?? []).slice(0, 10).map((sc) => (
                  <tr key={`${sc.serviceA}-${sc.serviceB}`} className="hover:bg-[#16191F]">
                    <td className="px-4 py-2.5 font-mono text-[#F1F3F5]">
                      {sc.serviceA} ↔ {sc.serviceB}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#6C7483]">
                      {sc.sampleSize}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-mono tabular-nums font-medium ${
                        Math.abs(sc.pearson) >= 0.6 ? 'text-[#3B82F6]' : 'text-[#9BA3B0]'
                      }`}
                    >
                      {sc.pearson.toFixed(3)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
