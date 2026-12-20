import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { SeverityText, StatusText } from '../components/SeverityText';
import { apiFetch } from '../lib/api';
import { formatDateTime, formatMetricValue, formatShortTime, getMetricShortLabel } from '../lib/format';
import { type DashboardPayload, METHOD_LABELS } from '../types';

const TOOLTIP_STYLE = {
  backgroundColor: '#111317',
  border: '1px solid #2E3440',
  borderRadius: '6px',
  fontSize: '12px',
  color: '#F1F3F5',
  fontFamily: '"JetBrains Mono", monospace',
};

export function OverviewPage({ revision }: { revision: number }) {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [service, setService] = useState('all');
  const [hours, setHours] = useState(24);

  const load = useCallback(async () => {
    try {
      setError(null);
      const res = await apiFetch<DashboardPayload>(
        `/api/dashboard?service=${encodeURIComponent(service)}&hours=${hours}`
      );
      setData(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [service, hours]);

  useEffect(() => {
    load();
  }, [load, revision]);

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-24 rounded-md border border-[#22262E] bg-[#111317] animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-64 rounded-md border border-[#22262E] bg-[#111317] animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-md border border-[#22262E] bg-[#111317] p-8 text-center">
        <p className="text-sm text-[#EF4444]">{error || 'Unable to load dashboard analytics.'}</p>
        <button
          type="button"
          onClick={load}
          className="mt-4 rounded-md bg-[#3B82F6] px-4 py-2 text-xs font-medium text-white hover:bg-[#2563EB]"
        >
          Retry
        </button>
      </div>
    );
  }

  const m = data.metrics;
  const kpiCards = [
    { label: 'Total data points', value: m.totalDataPoints.toLocaleString(), sub: 'Stored in SQLite' },
    {
      label: 'Active anomalies',
      value: String(m.activeAnomalies),
      sub: 'Open or acknowledged',
      tone: m.activeAnomalies > 0 ? 'text-[#F97316]' : 'text-[#F1F3F5]',
    },
    {
      label: 'Critical anomalies',
      value: String(m.criticalAnomalies),
      sub: 'Immediate review',
      tone: m.criticalAnomalies > 0 ? 'text-[#EF4444]' : 'text-[#22C55E]',
    },
    {
      label: 'System health score',
      value: `${m.healthScore}/100`,
      sub: m.healthScore >= 82 ? 'Nominal range' : m.healthScore >= 62 ? 'Degraded' : 'Critical',
      tone: m.healthScore >= 82 ? 'text-[#22C55E]' : m.healthScore >= 62 ? 'text-[#EAB308]' : 'text-[#EF4444]',
    },
    { label: 'Avg CPU usage', value: `${m.avgCpuUsage.toFixed(1)}%`, sub: `Last ${hours}h window` },
    { label: 'Avg memory usage', value: `${m.avgMemoryUsage.toFixed(1)}%`, sub: `Last ${hours}h window` },
    { label: 'Avg request latency', value: `${m.avgRequestLatency.toFixed(1)} ms`, sub: `Last ${hours}h window` },
    {
      label: 'Error rate',
      value: `${m.errorRate.toFixed(2)}%`,
      sub: m.errorRate > 1.5 ? 'Above baseline' : 'Within target',
      tone: m.errorRate > 1.5 ? 'text-[#EF4444]' : 'text-[#F1F3F5]',
    },
  ];

  const chartData = data.timeSeries.map((row) => ({
    ...row,
    label: formatShortTime(row.bucket),
  }));

  const freqData = data.anomalyFrequency.map((row) => ({
    ...row,
    label: formatShortTime(row.bucket),
  }));

  return (
    <div className="space-y-6">
      {/* Intro & Filters */}
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F1F3F5]">
            Production Overview
          </h1>
          <p className="mt-1 text-xs text-[#9BA3B0]">
            Detect the unusual. Understand the impact. Prevent the incident.
            {data.hasSimulatedData && (
              <>
                <span className="mx-2 text-[#3E4552]" aria-hidden="true">·</span>
                <span className="text-[#EAB308]">Includes simulated demo telemetry</span>
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={service}
            onChange={(e) => setService(e.target.value)}
            aria-label="Filter by service"
            className="rounded-md border border-[#22262E] bg-[#111317] px-3 py-1.5 text-xs text-[#F1F3F5] focus:border-[#3B82F6] focus:outline-none"
          >
            <option value="all">All services</option>
            {data.serviceHealth.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>

          <div className="flex items-center rounded-md border border-[#22262E] bg-[#111317] p-0.5">
            {[2, 6, 24, 72].map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => setHours(h)}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  hours === h ? 'bg-[#1C2028] text-[#F1F3F5]' : 'text-[#6C7483] hover:text-[#F1F3F5]'
                }`}
              >
                {h}h
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#22262E] bg-[#111317] px-3 py-1.5 text-xs font-medium text-[#9BA3B0] hover:bg-[#16191F] hover:text-[#F1F3F5]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* 8 KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {kpiCards.map((card) => (
          <div
            key={card.label}
            className="rounded-md border border-[#22262E] bg-[#111317] px-4 py-3.5"
          >
            <div className="text-xs text-[#9BA3B0]">{card.label}</div>
            <div className={`mt-1.5 text-2xl font-semibold font-mono tabular-nums ${card.tone ?? 'text-[#F1F3F5]'}`}>
              {card.value}
            </div>
            <div className="mt-1 text-[11px] text-[#6C7483]">{card.sub}</div>
          </div>
        ))}
      </div>

      {/* 6 Charts Grid */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ChartPanel title="CPU usage over time" subtitle="Average percentage across selected scope">
          <ResponsiveContainer width="100%" height={220}>
            <AreaChart data={chartData}>
              <CartesianGrid stroke="#1C2028" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" stroke="#6C7483" fontSize={11} tickLine={false} axisLine={false} />
              <YAxis stroke="#6C7483" fontSize={11} tickLine={false} axisLine={false} unit="%" domain={[0, 100]} />
              <Tooltip contentStyle={TOOLTIP_STYLE} />
              <Area
                type="monotone"
                dataKey="cpu_usage"
                name="CPU %"
                stroke="#3B82F6"
                fill="#3B82F6"
                fillOpacity={0.12}
                strokeWidth={1.75}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </ChartPanel>

        <ChartPanel title="Memory usage over time" subtitle="Average utilization percentage">
          <ResponsiveContainer width="100%" height={220}>
            <AreaChart data={chartData}>
              <CartesianGrid stroke="#1C2028" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" stroke="#6C7483" fontSize={11} tickLine={false} axisLine={false} />
              <YAxis stroke="#6C7483" fontSize={11} tickLine={false} axisLine={false} unit="%" domain={[0, 100]} />
              <Tooltip contentStyle={TOOLTIP_STYLE} />
              <Area
                type="monotone"
                dataKey="memory_usage"
                name="Memory %"
                stroke="#8B5CF6"
                fill="#8B5CF6"
                fillOpacity={0.12}
                strokeWidth={1.75}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </ChartPanel>

        <ChartPanel title="API latency over time" subtitle="Average request latency in milliseconds">
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={chartData}>
              <CartesianGrid stroke="#1C2028" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" stroke="#6C7483" fontSize={11} tickLine={false} axisLine={false} />
              <YAxis stroke="#6C7483" fontSize={11} tickLine={false} axisLine={false} unit="ms" />
              <Tooltip contentStyle={TOOLTIP_STYLE} />
              <Line
                type="monotone"
                dataKey="request_latency"
                name="Latency (ms)"
                stroke="#EAB308"
                strokeWidth={1.75}
                dot={false}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </ChartPanel>

        <ChartPanel title="Error rate over time" subtitle="Percentage of failed requests">
          <ResponsiveContainer width="100%" height={220}>
            <AreaChart data={chartData}>
              <CartesianGrid stroke="#1C2028" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" stroke="#6C7483" fontSize={11} tickLine={false} axisLine={false} />
              <YAxis stroke="#6C7483" fontSize={11} tickLine={false} axisLine={false} unit="%" />
              <Tooltip contentStyle={TOOLTIP_STYLE} />
              <Area
                type="monotone"
                dataKey="error_rate"
                name="Error %"
                stroke="#EF4444"
                fill="#EF4444"
                fillOpacity={0.12}
                strokeWidth={1.75}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </ChartPanel>

        <ChartPanel title="Anomaly frequency" subtitle="Hourly detections stacked by severity">
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={freqData}>
              <CartesianGrid stroke="#1C2028" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" stroke="#6C7483" fontSize={11} tickLine={false} axisLine={false} />
              <YAxis stroke="#6C7483" fontSize={11} tickLine={false} axisLine={false} allowDecimals={false} />
              <Tooltip contentStyle={TOOLTIP_STYLE} />
              <Bar dataKey="critical" stackId="a" name="Critical" fill="#EF4444" isAnimationActive={false} />
              <Bar dataKey="high" stackId="a" name="High" fill="#F97316" isAnimationActive={false} />
              <Bar dataKey="medium" stackId="a" name="Medium" fill="#EAB308" isAnimationActive={false} />
              <Bar dataKey="low" stackId="a" name="Low" fill="#64748B" isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </ChartPanel>

        <ChartPanel title="Service health comparison" subtitle="Composite health index (0–100) by service">
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={data.serviceHealth} layout="vertical" margin={{ left: 20 }}>
              <CartesianGrid stroke="#1C2028" strokeDasharray="3 3" horizontal={false} />
              <XAxis type="number" domain={[0, 100]} stroke="#6C7483" fontSize={11} tickLine={false} axisLine={false} />
              <YAxis
                type="category"
                dataKey="name"
                stroke="#9BA3B0"
                fontSize={11}
                width={118}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip contentStyle={TOOLTIP_STYLE} />
              <Bar dataKey="health_score" name="Health score" fill="#22C55E" radius={[0, 3, 3, 0]} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </ChartPanel>
      </div>

      {/* Tables Row: Recent Anomalies + Most Affected Services */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="xl:col-span-2 rounded-md border border-[#22262E] bg-[#111317]">
          <div className="flex items-center justify-between border-b border-[#22262E] px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold text-[#F1F3F5]">Recent anomalies</h2>
              <p className="text-[11px] text-[#6C7483]">Latest statistical and multivariate detections</p>
            </div>
            <Link
              to="/anomalies"
              className="inline-flex items-center gap-1 text-xs font-medium text-[#3B82F6] hover:text-[#60A5FA]"
            >
              Explore all
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#22262E] text-[#6C7483]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Severity</th>
                  <th className="px-4 py-2.5 font-medium">Service</th>
                  <th className="px-4 py-2.5 font-medium">Metric</th>
                  <th className="px-4 py-2.5 font-medium text-right">Observed</th>
                  <th className="px-4 py-2.5 font-medium">Method</th>
                  <th className="px-4 py-2.5 font-medium text-right">Time (UTC)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1C2028]">
                {data.recentAnomalies.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-[#6C7483]">
                      No anomalies detected in this time window.
                    </td>
                  </tr>
                ) : (
                  data.recentAnomalies.map((a) => (
                    <tr key={a.id} className="hover:bg-[#16191F] transition-colors">
                      <td className="px-4 py-2.5">
                        <SeverityText severity={a.severity} />
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[#F1F3F5]">{a.service_name}</td>
                      <td className="px-4 py-2.5 text-[#9BA3B0]">{getMetricShortLabel(a.metric_name)}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#F1F3F5]">
                        {formatMetricValue(a.metric_name, a.observed_value)}
                      </td>
                      <td className="px-4 py-2.5 text-[#9BA3B0]">{METHOD_LABELS[a.method]}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#6C7483]">
                        {formatShortTime(a.timestamp)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-md border border-[#22262E] bg-[#111317]">
          <div className="flex items-center justify-between border-b border-[#22262E] px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold text-[#F1F3F5]">Most affected services</h2>
              <p className="text-[11px] text-[#6C7483]">Ranked by active anomaly volume</p>
            </div>
            <Link to="/service-map" className="text-xs font-medium text-[#3B82F6] hover:text-[#60A5FA]">
              Map
            </Link>
          </div>
          <div className="divide-y divide-[#1C2028]">
            {data.serviceHealth.slice(0, 6).map((svc) => (
              <div key={svc.name} className="flex items-center justify-between px-4 py-2.5 text-xs">
                <div className="min-w-0">
                  <div className="font-mono text-[#F1F3F5] truncate">{svc.name}</div>
                  <div className="mt-0.5 text-[11px] text-[#6C7483] tabular-nums">
                    {svc.avg_latency.toFixed(0)} ms · {svc.avg_error_rate.toFixed(2)}% err · {svc.active_anomalies} open
                  </div>
                </div>
                <div className="text-right shrink-0 pl-3">
                  <div className="font-mono tabular-nums text-[#F1F3F5] font-medium">{svc.health_score}</div>
                  <StatusText status={svc.status} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom Row: Latest Incidents + Activity Timeline */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="rounded-md border border-[#22262E] bg-[#111317]">
          <div className="flex items-center justify-between border-b border-[#22262E] px-4 py-3">
            <h2 className="text-sm font-semibold text-[#F1F3F5]">Latest incidents</h2>
            <Link to="/incidents" className="text-xs font-medium text-[#3B82F6] hover:text-[#60A5FA]">
              View incidents
            </Link>
          </div>
          <div className="divide-y divide-[#1C2028]">
            {data.latestIncidents.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-[#6C7483]">No grouped incidents yet.</div>
            ) : (
              data.latestIncidents.map((inc) => (
                <Link
                  key={inc.id}
                  to={`/incidents?id=${encodeURIComponent(inc.id)}`}
                  className="block px-4 py-3 hover:bg-[#16191F] transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[#F1F3F5] truncate">{inc.title}</span>
                    <SeverityText severity={inc.severity} />
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-[#6C7483] tabular-nums">
                    <span className="font-mono text-[#9BA3B0]">{inc.id}</span>
                    <span>·</span>
                    <span>{inc.status}</span>
                    <span>·</span>
                    <span>{inc.anomaly_count} anomalies</span>
                    <span>·</span>
                    <span>{inc.affected_services.join(', ')}</span>
                  </div>
                </Link>
              ))
            )}
          </div>
        </div>

        <div className="rounded-md border border-[#22262E] bg-[#111317]">
          <div className="border-b border-[#22262E] px-4 py-3">
            <h2 className="text-sm font-semibold text-[#F1F3F5]">System activity timeline</h2>
          </div>
          <div className="divide-y divide-[#1C2028]">
            {data.timeline.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-[#6C7483]">No recent events recorded.</div>
            ) : (
              data.timeline.map((evt) => (
                <div key={`${evt.type}-${evt.id}`} className="flex items-start justify-between gap-4 px-4 py-2.5 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-[#F1F3F5] truncate">{evt.title}</div>
                    <div className="mt-0.5 text-[11px] text-[#6C7483] truncate">
                      {evt.type} · {evt.subtitle}
                    </div>
                  </div>
                  <span className="font-mono tabular-nums text-[11px] text-[#6C7483] whitespace-nowrap shrink-0">
                    {formatDateTime(evt.timestamp)}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ChartPanel({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-md border border-[#22262E] bg-[#111317] p-4">
      <div className="mb-3">
        <h2 className="text-sm font-semibold text-[#F1F3F5]">{title}</h2>
        <p className="text-[11px] text-[#6C7483]">{subtitle}</p>
      </div>
      {children}
    </section>
  );
}
