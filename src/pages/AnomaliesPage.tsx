import { useCallback, useEffect, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Check, CheckCircle2, Play, Search, X } from 'lucide-react';
import { SeverityText, StatusText } from '../components/SeverityText';
import { apiFetch } from '../lib/api';
import { formatDateTime, formatMetricValue, formatShortTime, getMetricLabel, getMetricShortLabel } from '../lib/format';
import {
  type AnomalyItem,
  type DetectionMethod,
  type InvestigationNoteItem,
  METHOD_LABELS,
  METRIC_OPTIONS,
  type ServiceSummary,
} from '../types';

interface AnomalyDetailPayload {
  anomaly: AnomalyItem;
  contextSeries: Array<{ timestamp: string; value: number }>;
  relatedAnomalies: AnomalyItem[];
  notes: InvestigationNoteItem[];
}

export function AnomaliesPage({ revision }: { revision: number }) {
  const [anomalies, setAnomalies] = useState<AnomalyItem[]>([]);
  const [services, setServices] = useState<ServiceSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [severity, setSeverity] = useState('all');
  const [service, setService] = useState('all');
  const [metric, setMetric] = useState('all');
  const [method, setMethod] = useState('all');
  const [status, setStatus] = useState('all');
  const [sort, setSort] = useState<'timestamp' | 'severity'>('timestamp');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AnomalyDetailPayload | null>(null);
  const [noteText, setNoteText] = useState('');
  const [noteAuthor, setNoteAuthor] = useState('On-Call Engineer');

  const [showDetector, setShowDetector] = useState(false);
  const [detMethods, setDetMethods] = useState<DetectionMethod[]>(['zscore', 'moving_average', 'iqr', 'isolation_forest']);
  const [zThreshold, setZThreshold] = useState(2.6);
  const [iqrMultiplier, setIqrMultiplier] = useState(1.5);
  const [isoThreshold, setIsoThreshold] = useState(0.62);
  const [detectMsg, setDetectMsg] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        q: search,
        severity,
        service,
        metric,
        method,
        status,
        sort,
      });
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);

      const res = await apiFetch<{ anomalies: AnomalyItem[] }>(`/api/anomalies?${qs.toString()}`);
      setAnomalies(res.anomalies);
    } finally {
      setLoading(false);
    }
  }, [search, severity, service, metric, method, status, sort, fromDate, toDate]);

  useEffect(() => {
    loadList();
  }, [loadList, revision]);

  useEffect(() => {
    apiFetch<{ services: ServiceSummary[] }>('/api/services')
      .then((res) => setServices(res.services))
      .catch(() => undefined);
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    const res = await apiFetch<AnomalyDetailPayload>(`/api/anomalies/${encodeURIComponent(id)}`);
    setDetail(res);
  }, []);

  useEffect(() => {
    if (selectedId) {
      loadDetail(selectedId).catch(() => undefined);
    } else {
      setDetail(null);
    }
  }, [selectedId, loadDetail]);

  const updateAnomalyStatus = async (id: string, nextStatus: 'open' | 'acknowledged' | 'resolved') => {
    await apiFetch(`/api/anomalies/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus }),
    });
    await loadList();
    if (selectedId === id) await loadDetail(id);
  };

  const addNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !noteText.trim()) return;
    await apiFetch(`/api/anomalies/${encodeURIComponent(selectedId)}/notes`, {
      method: 'POST',
      body: JSON.stringify({ author: noteAuthor.trim() || 'On-Call Engineer', content: noteText.trim() }),
    });
    setNoteText('');
    await loadDetail(selectedId);
  };

  const runDetection = async () => {
    setDetecting(true);
    setDetectMsg(null);
    try {
      const res = await apiFetch<{ evaluatedCandidates: number; newlyStored: number; createdIncidents: number }>(
        '/api/anomalies/detect',
        {
          method: 'POST',
          body: JSON.stringify({
            methods: detMethods,
            zThreshold,
            iqrMultiplier,
            isolationThreshold: isoThreshold,
            autoGroup: true,
          }),
        }
      );
      setDetectMsg(
        `Evaluated ${res.evaluatedCandidates} candidates · stored ${res.newlyStored} new anomalies · grouped ${res.createdIncidents} new incidents.`
      );
      await loadList();
    } catch (err) {
      setDetectMsg((err as Error).message);
    } finally {
      setDetecting(false);
    }
  };

  const toggleMethod = (m: DetectionMethod) => {
    setDetMethods((prev) =>
      prev.includes(m) ? (prev.length > 1 ? prev.filter((x) => x !== m) : prev) : [...prev, m]
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F1F3F5]">Anomaly Explorer</h1>
          <p className="mt-1 text-xs text-[#9BA3B0]">
            Statistical confidence scores represent relative deviation magnitudes, not calibrated probabilities.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowDetector((s) => !s)}
          className="inline-flex items-center gap-2 rounded-md bg-[#3B82F6] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#2563EB] whitespace-nowrap shrink-0"
        >
          <Play className="h-3.5 w-3.5" />
          Run Detection Engine
        </button>
      </div>

      {/* Run Detector Config Panel */}
      {showDetector && (
        <section className="rounded-md border border-[#2E3440] bg-[#111317] p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F1F3F5]">Detection algorithm configuration</h2>
            <button
              type="button"
              onClick={() => setShowDetector(false)}
              className="text-[#6C7483] hover:text-[#F1F3F5]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {(['zscore', 'moving_average', 'iqr', 'isolation_forest'] as DetectionMethod[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => toggleMethod(m)}
                className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                  detMethods.includes(m)
                    ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#93C5FD]'
                    : 'border-[#22262E] bg-[#16191F] text-[#9BA3B0]'
                }`}
              >
                {METHOD_LABELS[m]}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 text-xs">
            <label className="space-y-1">
              <div className="flex justify-between text-[#9BA3B0]">
                <span>Z-Score threshold (σ)</span>
                <span className="font-mono text-[#F1F3F5]">{zThreshold.toFixed(1)}</span>
              </div>
              <input
                type="range"
                min={1.8}
                max={4.5}
                step={0.1}
                value={zThreshold}
                onChange={(e) => setZThreshold(Number(e.target.value))}
                className="w-full accent-[#3B82F6]"
              />
            </label>
            <label className="space-y-1">
              <div className="flex justify-between text-[#9BA3B0]">
                <span>IQR multiplier (k)</span>
                <span className="font-mono text-[#F1F3F5]">{iqrMultiplier.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={1.1}
                max={3.0}
                step={0.05}
                value={iqrMultiplier}
                onChange={(e) => setIqrMultiplier(Number(e.target.value))}
                className="w-full accent-[#3B82F6]"
              />
            </label>
            <label className="space-y-1">
              <div className="flex justify-between text-[#9BA3B0]">
                <span>Isolation Forest score</span>
                <span className="font-mono text-[#F1F3F5]">{isoThreshold.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.55}
                max={0.82}
                step={0.01}
                value={isoThreshold}
                onChange={(e) => setIsoThreshold(Number(e.target.value))}
                className="w-full accent-[#3B82F6]"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              disabled={detecting}
              onClick={runDetection}
              className="rounded-md bg-[#3B82F6] px-4 py-2 text-xs font-medium text-white hover:bg-[#2563EB] disabled:opacity-50"
            >
              {detecting ? 'Running algorithms...' : 'Execute Detection & Group Incidents'}
            </button>
            {detectMsg && <span className="text-xs text-[#22C55E]">{detectMsg}</span>}
          </div>
        </section>
      )}

      {/* Search & Filters */}
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
        <div className="relative xl:col-span-2">
          <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-[#6C7483]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search ID, service, metric, explanation..."
            className="w-full rounded-md border border-[#22262E] bg-[#111317] pl-8 pr-3 py-2 text-xs text-[#F1F3F5] placeholder-[#6C7483] focus:border-[#3B82F6] focus:outline-none"
          />
        </div>

        <select
          value={severity}
          onChange={(e) => setSeverity(e.target.value)}
          className="rounded-md border border-[#22262E] bg-[#111317] px-2.5 py-2 text-xs text-[#F1F3F5] focus:border-[#3B82F6] focus:outline-none"
        >
          <option value="all">All severities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>

        <select
          value={service}
          onChange={(e) => setService(e.target.value)}
          className="rounded-md border border-[#22262E] bg-[#111317] px-2.5 py-2 text-xs text-[#F1F3F5] focus:border-[#3B82F6] focus:outline-none"
        >
          <option value="all">All services</option>
          {services.map((s) => (
            <option key={s.name} value={s.name}>
              {s.name}
            </option>
          ))}
        </select>

        <select
          value={metric}
          onChange={(e) => setMetric(e.target.value)}
          className="rounded-md border border-[#22262E] bg-[#111317] px-2.5 py-2 text-xs text-[#F1F3F5] focus:border-[#3B82F6] focus:outline-none"
        >
          <option value="all">All metrics</option>
          {METRIC_OPTIONS.map((m) => (
            <option key={m.value} value={m.value}>
              {m.short}
            </option>
          ))}
        </select>

        <select
          value={method}
          onChange={(e) => setMethod(e.target.value)}
          className="rounded-md border border-[#22262E] bg-[#111317] px-2.5 py-2 text-xs text-[#F1F3F5] focus:border-[#3B82F6] focus:outline-none"
        >
          <option value="all">All algorithms</option>
          <option value="zscore">Z-Score</option>
          <option value="moving_average">Moving Average</option>
          <option value="iqr">IQR Outlier</option>
          <option value="isolation_forest">Isolation Forest</option>
        </select>

        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="rounded-md border border-[#22262E] bg-[#111317] px-2.5 py-2 text-xs text-[#F1F3F5] focus:border-[#3B82F6] focus:outline-none"
        >
          <option value="all">All statuses</option>
          <option value="open">Open</option>
          <option value="acknowledged">Acknowledged</option>
          <option value="resolved">Resolved</option>
        </select>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-3 text-[#9BA3B0]">
          <span>
            Showing <span className="font-mono text-[#F1F3F5]">{anomalies.length}</span> anomalies
          </span>
          <label className="flex items-center gap-1.5">
            <span>From</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="rounded border border-[#22262E] bg-[#111317] px-2 py-1 text-xs text-[#F1F3F5]"
            />
          </label>
          <label className="flex items-center gap-1.5">
            <span>To</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="rounded border border-[#22262E] bg-[#111317] px-2 py-1 text-xs text-[#F1F3F5]"
            />
          </label>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[#6C7483]">Sort by</span>
          <button
            type="button"
            onClick={() => setSort('timestamp')}
            className={`rounded px-2.5 py-1 ${sort === 'timestamp' ? 'bg-[#1C2028] text-[#F1F3F5]' : 'text-[#6C7483] hover:text-[#F1F3F5]'}`}
          >
            Newest
          </button>
          <button
            type="button"
            onClick={() => setSort('severity')}
            className={`rounded px-2.5 py-1 ${sort === 'severity' ? 'bg-[#1C2028] text-[#F1F3F5]' : 'text-[#6C7483] hover:text-[#F1F3F5]'}`}
          >
            Severity
          </button>
        </div>
      </div>

      {/* Table + Detail Split */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className={`${selectedId ? 'xl:col-span-7' : 'xl:col-span-12'} rounded-md border border-[#22262E] bg-[#111317] overflow-hidden`}>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#22262E] text-[#6C7483]">
                <tr>
                  <th className="px-3.5 py-2.5 font-medium">Severity</th>
                  <th className="px-3.5 py-2.5 font-medium">Service</th>
                  <th className="px-3.5 py-2.5 font-medium">Metric</th>
                  <th className="px-3.5 py-2.5 font-medium text-right">Observed</th>
                  <th className="px-3.5 py-2.5 font-medium text-right">Expected range</th>
                  <th className="px-3.5 py-2.5 font-medium">Algorithm</th>
                  <th className="px-3.5 py-2.5 font-medium text-right">Score</th>
                  <th className="px-3.5 py-2.5 font-medium">Status</th>
                  <th className="px-3.5 py-2.5 font-medium text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1C2028]">
                {loading && anomalies.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-10 text-center text-[#6C7483]">
                      Loading anomalies...
                    </td>
                  </tr>
                ) : anomalies.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-10 text-center text-[#6C7483]">
                      No anomalies match the current filters.
                    </td>
                  </tr>
                ) : (
                  anomalies.map((a) => (
                    <tr
                      key={a.id}
                      onClick={() => setSelectedId(a.id)}
                      className={`cursor-pointer transition-colors ${
                        selectedId === a.id ? 'bg-[#1C2028]' : 'hover:bg-[#16191F]'
                      }`}
                    >
                      <td className="px-3.5 py-2.5">
                        <SeverityText severity={a.severity} />
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-[#F1F3F5]">{a.service_name}</td>
                      <td className="px-3.5 py-2.5 text-[#9BA3B0]">{getMetricShortLabel(a.metric_name)}</td>
                      <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-[#F1F3F5]">
                        {formatMetricValue(a.metric_name, a.observed_value)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-[#6C7483]">
                        {a.expected_min.toFixed(1)}–{a.expected_max.toFixed(1)}
                      </td>
                      <td className="px-3.5 py-2.5 text-[#9BA3B0]">{METHOD_LABELS[a.method]}</td>
                      <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-[#9BA3B0]">
                        {a.confidence_score.toFixed(2)}
                      </td>
                      <td className="px-3.5 py-2.5">
                        <StatusText status={a.status} />
                      </td>
                      <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-[#6C7483] whitespace-nowrap">
                        {formatShortTime(a.timestamp)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Anomaly Detail Panel */}
        {selectedId && detail && (
          <aside className="xl:col-span-5 rounded-md border border-[#22262E] bg-[#111317] p-5 space-y-5 h-fit">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-xs text-[#6C7483] font-mono">
                  <span>{detail.anomaly.id}</span>
                  <span>·</span>
                  <span>{METHOD_LABELS[detail.anomaly.method]}</span>
                  {detail.anomaly.is_simulated === 1 && (
                    <>
                      <span>·</span>
                      <span className="text-[#EAB308]">Simulated</span>
                    </>
                  )}
                </div>
                <h2 className="mt-1 text-base font-semibold text-[#F1F3F5]">
                  {detail.anomaly.service_name} — {getMetricLabel(detail.anomaly.metric_name)}
                </h2>
                <div className="mt-1.5 flex items-center gap-3">
                  <SeverityText severity={detail.anomaly.severity} />
                  <StatusText status={detail.anomaly.status} />
                  <span className="text-[11px] font-mono text-[#6C7483]">
                    {formatDateTime(detail.anomaly.timestamp)}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="rounded p-1 text-[#6C7483] hover:bg-[#1C2028] hover:text-[#F1F3F5]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Action buttons */}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => updateAnomalyStatus(detail.anomaly.id, 'acknowledged')}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#2E3440] bg-[#16191F] px-3 py-1.5 text-xs font-medium text-[#F1F3F5] hover:bg-[#1C2028]"
              >
                <Check className="h-3.5 w-3.5" />
                Acknowledge
              </button>
              <button
                type="button"
                onClick={() => updateAnomalyStatus(detail.anomaly.id, 'resolved')}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#22C55E]/15 border border-[#22C55E]/40 px-3 py-1.5 text-xs font-medium text-[#4ADE80] hover:bg-[#22C55E]/25"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Mark Resolved
              </button>
            </div>

            {/* Expected vs Observed numbers */}
            <div className="grid grid-cols-3 gap-3 border-y border-[#22262E] py-3 text-xs">
              <div>
                <div className="text-[#6C7483]">Observed</div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#EF4444]">
                  {formatMetricValue(detail.anomaly.metric_name, detail.anomaly.observed_value)}
                </div>
              </div>
              <div>
                <div className="text-[#6C7483]">Expected range</div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#F1F3F5]">
                  {detail.anomaly.expected_min.toFixed(1)}–{detail.anomaly.expected_max.toFixed(1)}
                </div>
              </div>
              <div>
                <div className="text-[#6C7483]">Deviation score</div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#F1F3F5]">
                  {detail.anomaly.confidence_score.toFixed(3)}
                </div>
              </div>
            </div>

            {/* Historical Context Chart */}
            <div>
              <h3 className="mb-2 text-xs font-semibold text-[#F1F3F5]">Historical context (±90m)</h3>
              <ResponsiveContainer width="100%" height={180}>
                <LineChart
                  data={detail.contextSeries.map((pt) => ({
                    ...pt,
                    label: formatShortTime(pt.timestamp),
                  }))}
                >
                  <CartesianGrid stroke="#1C2028" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="label" stroke="#6C7483" fontSize={10} tickLine={false} axisLine={false} />
                  <YAxis stroke="#6C7483" fontSize={10} tickLine={false} axisLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0A0B0D',
                      border: '1px solid #2E3440',
                      borderRadius: '6px',
                      fontSize: '11px',
                    }}
                  />
                  <ReferenceLine y={detail.anomaly.expected_max} stroke="#EAB308" strokeDasharray="4 4" />
                  <ReferenceLine y={detail.anomaly.expected_mean} stroke="#6C7483" strokeDasharray="2 2" />
                  <Line type="monotone" dataKey="value" name="Observed" stroke="#3B82F6" strokeWidth={1.75} dot={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>

            {/* Explanation */}
            <div>
              <h3 className="text-xs font-semibold text-[#F1F3F5]">Detection explanation</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#9BA3B0]">
                {detail.anomaly.explanation}
              </p>
            </div>

            {/* Related anomalies */}
            {detail.relatedAnomalies.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold text-[#F1F3F5]">Related anomalies</h3>
                <div className="mt-2 divide-y divide-[#1C2028] border-t border-[#22262E]">
                  {detail.relatedAnomalies.slice(0, 5).map((rel) => (
                    <button
                      key={rel.id}
                      type="button"
                      onClick={() => setSelectedId(rel.id)}
                      className="flex w-full items-center justify-between py-2 text-left text-xs hover:text-white"
                    >
                      <span className="font-mono text-[#9BA3B0] truncate">
                        {rel.service_name} · {getMetricShortLabel(rel.metric_name)}
                      </span>
                      <span className="font-mono text-[#6C7483] tabular-nums shrink-0 ml-2">
                        {formatShortTime(rel.timestamp)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Notes */}
            <div className="space-y-3 border-t border-[#22262E] pt-4">
              <h3 className="text-xs font-semibold text-[#F1F3F5]">Investigation notes</h3>
              <form onSubmit={addNote} className="space-y-2">
                <input
                  type="text"
                  value={noteAuthor}
                  onChange={(e) => setNoteAuthor(e.target.value)}
                  placeholder="Author name"
                  className="w-full rounded-md border border-[#22262E] bg-[#0A0B0D] px-3 py-1.5 text-xs text-[#F1F3F5] focus:border-[#3B82F6] focus:outline-none"
                />
                <textarea
                  rows={2}
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  placeholder="Add observation, hypothesis, or remediation note..."
                  className="w-full rounded-md border border-[#22262E] bg-[#0A0B0D] px-3 py-1.5 text-xs text-[#F1F3F5] focus:border-[#3B82F6] focus:outline-none"
                />
                <button
                  type="submit"
                  className="rounded-md bg-[#3B82F6] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#2563EB]"
                >
                  Save Note
                </button>
              </form>
              <div className="space-y-2">
                {detail.notes.map((n) => (
                  <div key={n.id} className="rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 text-xs">
                    <div className="flex justify-between text-[11px] text-[#6C7483]">
                      <span className="font-medium text-[#9BA3B0]">{n.author}</span>
                      <span className="font-mono">{formatShortTime(n.created_at)}</span>
                    </div>
                    <p className="mt-1 text-[#F1F3F5]">{n.content}</p>
                  </div>
                ))}
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
