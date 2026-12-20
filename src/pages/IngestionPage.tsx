import { useCallback, useEffect, useState } from 'react';
import { FileUp, Play, Plus } from 'lucide-react';
import { StatusText } from '../components/SeverityText';
import { apiFetch } from '../lib/api';
import { formatDateTime } from '../lib/format';
import type { IngestionHistoryItem, ServiceSummary } from '../types';

interface PreviewReport {
  filename: string;
  format: string;
  totalRecords: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  truncated: boolean;
  preview: Array<{
    timestamp: string;
    service_name: string;
    cpu_usage: number;
    memory_usage: number;
    request_latency: number;
    error_rate: number;
    request_count: number;
    network_usage: number;
  }>;
  invalidRecords: Array<{ rowNumber: number; errors: string[] }>;
  duplicateRecords: Array<{ rowNumber: number; timestamp: string; service_name: string; reason: string }>;
}

const SAMPLE_CSV = `timestamp,service_name,cpu_usage,memory_usage,request_latency,error_rate,request_count,network_usage
${new Date().toISOString()},checkout-api,44.2,58.5,62.4,0.35,720,54.2
${new Date(Date.now() + 60000).toISOString()},checkout-api,92.8,71.2,248.0,4.8,940,128.4`;

export function IngestionPage({ revision }: { revision: number }) {
  const [tab, setTab] = useState<'upload' | 'manual' | 'generator' | 'records'>('upload');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [rawContent, setRawContent] = useState('');
  const [rawFormat, setRawFormat] = useState<'csv' | 'json' | 'jsonl'>('csv');
  const [preview, setPreview] = useState<PreviewReport | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const [history, setHistory] = useState<IngestionHistoryItem[]>([]);
  const [services, setServices] = useState<ServiceSummary[]>([]);

  // Manual entry state
  const [manual, setManual] = useState({
    timestamp: new Date().toISOString().slice(0, 16),
    service_name: 'api-gateway',
    cpu_usage: '42.5',
    memory_usage: '54.0',
    request_latency: '48.2',
    error_rate: '0.25',
    request_count: '980',
    network_usage: '72.4',
  });

  // Demo generator state
  const [genService, setGenService] = useState('orders-service');
  const [genPoints, setGenPoints] = useState(36);
  const [genPattern, setGenPattern] = useState<'normal' | 'cpu_spike' | 'memory_leak' | 'latency_surge' | 'error_burst'>('cpu_spike');

  // Filterable stored records
  const [recService, setRecService] = useState('all');
  const [recFrom, setRecFrom] = useState('');
  const [recTo, setRecTo] = useState('');
  const [records, setRecords] = useState<Array<Record<string, unknown>>>([]);

  const loadHistory = useCallback(async () => {
    const res = await apiFetch<{ history: IngestionHistoryItem[] }>('/api/ingestion/history');
    setHistory(res.history);
  }, []);

  const loadRecords = useCallback(async () => {
    const qs = new URLSearchParams({ service: recService, limit: '100' });
    if (recFrom) qs.set('from', recFrom);
    if (recTo) qs.set('to', recTo);
    const res = await apiFetch<{ metrics: Array<Record<string, unknown>> }>(`/api/metrics?${qs.toString()}`);
    setRecords(res.metrics);
  }, [recService, recFrom, recTo]);

  useEffect(() => {
    loadHistory().catch(() => undefined);
    apiFetch<{ services: ServiceSummary[] }>('/api/services')
      .then((res) => setServices(res.services))
      .catch(() => undefined);
  }, [loadHistory, revision]);

  useEffect(() => {
    if (tab === 'records') loadRecords().catch(() => undefined);
  }, [tab, loadRecords, revision]);

  const runPreview = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      let res: PreviewReport;
      if (selectedFile) {
        const fd = new FormData();
        fd.append('file', selectedFile);
        res = await apiFetch<PreviewReport>('/api/ingestion/preview', { method: 'POST', body: fd });
      } else {
        res = await apiFetch<PreviewReport>('/api/ingestion/preview', {
          method: 'POST',
          body: JSON.stringify({ content: rawContent, format: rawFormat, filename: `pasted.${rawFormat}` }),
        });
      }
      setPreview(res);
    } catch (err) {
      setFeedback({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const commitImport = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      let res: { insertedCount: number; duplicateCount: number; invalidCount: number; ingestionId: string };
      if (selectedFile) {
        const fd = new FormData();
        fd.append('file', selectedFile);
        res = await apiFetch('/api/ingestion/commit', { method: 'POST', body: fd });
      } else {
        res = await apiFetch('/api/ingestion/commit', {
          method: 'POST',
          body: JSON.stringify({ content: rawContent, format: rawFormat, filename: `pasted.${rawFormat}` }),
        });
      }
      setFeedback({
        kind: 'ok',
        text: `Imported ${res.insertedCount} valid records (${res.duplicateCount} duplicates, ${res.invalidCount} invalid skipped). Batch ${res.ingestionId}.`,
      });
      setPreview(null);
      setSelectedFile(null);
      setRawContent('');
      await loadHistory();
    } catch (err) {
      setFeedback({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const submitManual = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch('/api/metrics/manual', {
        method: 'POST',
        body: JSON.stringify({
          ...manual,
          timestamp: new Date(manual.timestamp).toISOString(),
        }),
      });
      setFeedback({ kind: 'ok', text: `Stored metric record for ${manual.service_name}.` });
      await loadHistory();
    } catch (err) {
      setFeedback({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const submitGenerator = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ insertedCount: number; service_name: string; pattern: string }>(
        '/api/ingestion/generate-demo',
        {
          method: 'POST',
          body: JSON.stringify({
            service_name: genService,
            points: genPoints,
            pattern: genPattern,
          }),
        }
      );
      setFeedback({
        kind: 'ok',
        text: `Generated ${res.insertedCount} simulated records for ${res.service_name} (${res.pattern}). Run the anomaly detector in Explorer to inspect detections.`,
      });
      await loadHistory();
    } catch (err) {
      setFeedback({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[#F1F3F5]">Metrics Ingestion Engine</h1>
        <p className="mt-1 text-xs text-[#9BA3B0]">
          Import CSV, JSON, or JSONL datasets with schema validation, duplicate detection, and preview before committing to SQLite. Uploaded files are parsed as pure data and never executed.
        </p>
      </div>

      {/* Mode Tabs */}
      <div className="flex flex-wrap items-center gap-1 rounded-md border border-[#22262E] bg-[#111317] p-1 w-fit">
        {(
          [
            ['upload', 'Upload / Paste File'],
            ['manual', 'Manual Entry'],
            ['generator', 'Demo Data Generator'],
            ['records', 'Browse Stored Metrics'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              setTab(id);
              setFeedback(null);
            }}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              tab === id ? 'bg-[#1C2028] text-[#F1F3F5]' : 'text-[#6C7483] hover:text-[#F1F3F5]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {feedback && (
        <div
          className={`rounded-md border px-4 py-2.5 text-xs ${
            feedback.kind === 'ok'
              ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[#4ADE80]'
              : 'border-[#EF4444]/40 bg-[#EF4444]/10 text-[#F87171]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {tab === 'upload' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <section className="rounded-md border border-[#22262E] bg-[#111317] p-4 space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-[#F1F3F5]">Upload CSV, JSON, or JSONL</h2>
                <p className="text-[11px] text-[#6C7483]">
                  Max file size 5 MB · Max 10,000 rows per import · Required: timestamp, service_name, cpu_usage, memory_usage, request_latency, error_rate, request_count, network_usage
                </p>
              </div>

              <label className="flex flex-col items-center justify-center rounded-md border border-dashed border-[#2E3440] bg-[#0A0B0D] px-4 py-8 text-center cursor-pointer hover:border-[#3B82F6]">
                <FileUp className="h-6 w-6 text-[#6C7483]" />
                <span className="mt-2 text-xs font-medium text-[#F1F3F5]">
                  {selectedFile ? selectedFile.name : 'Choose a .csv, .json, or .jsonl file'}
                </span>
                <span className="mt-1 text-[11px] text-[#6C7483]">
                  {selectedFile ? `${(selectedFile.size / 1024).toFixed(1)} KB` : 'Click to browse local file'}
                </span>
                <input
                  type="file"
                  accept=".csv,.json,.jsonl,.ndjson"
                  className="hidden"
                  onChange={(e) => {
                    setSelectedFile(e.target.files?.[0] ?? null);
                    setPreview(null);
                  }}
                />
              </label>

              <div className="flex items-center justify-between text-xs">
                <span className="text-[#6C7483]">Or paste raw payload on the right</span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedFile(null);
                    setRawFormat('csv');
                    setRawContent(SAMPLE_CSV);
                  }}
                  className="text-[#3B82F6] hover:text-[#60A5FA]"
                >
                  Load sample CSV
                </button>
              </div>
            </section>

            <section className="rounded-md border border-[#22262E] bg-[#111317] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[#F1F3F5]">Paste raw metrics payload</h2>
                <select
                  value={rawFormat}
                  onChange={(e) => setRawFormat(e.target.value as 'csv' | 'json' | 'jsonl')}
                  className="rounded border border-[#22262E] bg-[#0A0B0D] px-2 py-1 text-xs text-[#F1F3F5]"
                >
                  <option value="csv">CSV</option>
                  <option value="json">JSON</option>
                  <option value="jsonl">JSONL</option>
                </select>
              </div>
              <textarea
                rows={7}
                value={rawContent}
                onChange={(e) => {
                  setRawContent(e.target.value);
                  setSelectedFile(null);
                }}
                placeholder="timestamp,service_name,cpu_usage,memory_usage,request_latency,error_rate,request_count,network_usage"
                className="w-full rounded-md border border-[#22262E] bg-[#0A0B0D] p-3 font-mono text-[11px] text-[#F1F3F5] focus:border-[#3B82F6] focus:outline-none"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy || (!selectedFile && !rawContent.trim())}
                  onClick={runPreview}
                  className="rounded-md border border-[#2E3440] bg-[#16191F] px-3.5 py-2 text-xs font-medium text-[#F1F3F5] hover:bg-[#1C2028] disabled:opacity-40"
                >
                  Validate & Preview
                </button>
                <button
                  type="button"
                  disabled={busy || !preview || preview.validCount === 0}
                  onClick={commitImport}
                  className="rounded-md bg-[#3B82F6] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#2563EB] disabled:opacity-40"
                >
                  Import Valid Records ({preview?.validCount ?? 0})
                </button>
              </div>
            </section>
          </div>

          {preview && (
            <section className="rounded-md border border-[#2E3440] bg-[#111317] p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="font-semibold text-[#F1F3F5]">Validation preview: {preview.filename}</div>
                <div className="flex flex-wrap gap-3 font-mono tabular-nums">
                  <span className="text-[#9BA3B0]">Total: {preview.totalRecords}</span>
                  <span className="text-[#22C55E]">Valid: {preview.validCount}</span>
                  <span className="text-[#EAB308]">Duplicates: {preview.duplicateCount}</span>
                  <span className="text-[#EF4444]">Invalid: {preview.invalidCount}</span>
                </div>
              </div>

              {preview.preview.length > 0 && (
                <div className="overflow-x-auto border border-[#22262E] rounded">
                  <table className="w-full text-left text-[11px] font-mono">
                    <thead className="bg-[#0A0B0D] text-[#6C7483] border-b border-[#22262E]">
                      <tr>
                        <th className="px-3 py-2">Timestamp</th>
                        <th className="px-3 py-2">Service</th>
                        <th className="px-3 py-2 text-right">CPU</th>
                        <th className="px-3 py-2 text-right">Mem</th>
                        <th className="px-3 py-2 text-right">Latency</th>
                        <th className="px-3 py-2 text-right">Err%</th>
                        <th className="px-3 py-2 text-right">Req</th>
                        <th className="px-3 py-2 text-right">Net</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1C2028] tabular-nums">
                      {preview.preview.map((row, idx) => (
                        <tr key={idx}>
                          <td className="px-3 py-1.5 text-[#9BA3B0]">{row.timestamp.slice(0, 19)}</td>
                          <td className="px-3 py-1.5 text-[#F1F3F5]">{row.service_name}</td>
                          <td className="px-3 py-1.5 text-right">{row.cpu_usage}</td>
                          <td className="px-3 py-1.5 text-right">{row.memory_usage}</td>
                          <td className="px-3 py-1.5 text-right">{row.request_latency}</td>
                          <td className="px-3 py-1.5 text-right">{row.error_rate}</td>
                          <td className="px-3 py-1.5 text-right">{row.request_count}</td>
                          <td className="px-3 py-1.5 text-right">{row.network_usage}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {preview.invalidRecords.length > 0 && (
                <div className="space-y-1 text-xs">
                  <div className="font-medium text-[#EF4444]">Invalid rows skipped</div>
                  <div className="max-h-32 overflow-y-auto space-y-1 font-mono text-[11px] text-[#9BA3B0]">
                    {preview.invalidRecords.map((inv) => (
                      <div key={inv.rowNumber}>
                        Row {inv.rowNumber}: {inv.errors.join(' · ')}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {preview.duplicateRecords.length > 0 && (
                <div className="space-y-1 text-xs">
                  <div className="font-medium text-[#EAB308]">Duplicate records detected</div>
                  <div className="max-h-28 overflow-y-auto space-y-1 font-mono text-[11px] text-[#9BA3B0]">
                    {preview.duplicateRecords.map((dup) => (
                      <div key={`${dup.rowNumber}-${dup.timestamp}`}>
                        Row {dup.rowNumber}: {dup.service_name} @ {dup.timestamp} ({dup.reason})
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {tab === 'manual' && (
        <form onSubmit={submitManual} className="rounded-md border border-[#22262E] bg-[#111317] p-5 max-w-2xl space-y-4">
          <h2 className="text-sm font-semibold text-[#F1F3F5]">Enter a single metric sample</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Timestamp (local)</span>
              <input
                type="datetime-local"
                required
                value={manual.timestamp}
                onChange={(e) => setManual({ ...manual, timestamp: e.target.value })}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 text-[#F1F3F5]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Service name</span>
              <input
                type="text"
                required
                value={manual.service_name}
                onChange={(e) => setManual({ ...manual, service_name: e.target.value })}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 font-mono text-[#F1F3F5]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#9BA3B0]">CPU usage (%)</span>
              <input
                type="number"
                step="0.01"
                min="0"
                max="100"
                required
                value={manual.cpu_usage}
                onChange={(e) => setManual({ ...manual, cpu_usage: e.target.value })}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 font-mono text-[#F1F3F5]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Memory usage (%)</span>
              <input
                type="number"
                step="0.01"
                min="0"
                max="100"
                required
                value={manual.memory_usage}
                onChange={(e) => setManual({ ...manual, memory_usage: e.target.value })}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 font-mono text-[#F1F3F5]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Request latency (ms)</span>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={manual.request_latency}
                onChange={(e) => setManual({ ...manual, request_latency: e.target.value })}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 font-mono text-[#F1F3F5]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Error rate (%)</span>
              <input
                type="number"
                step="0.001"
                min="0"
                max="100"
                required
                value={manual.error_rate}
                onChange={(e) => setManual({ ...manual, error_rate: e.target.value })}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 font-mono text-[#F1F3F5]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Request count</span>
              <input
                type="number"
                step="1"
                min="0"
                required
                value={manual.request_count}
                onChange={(e) => setManual({ ...manual, request_count: e.target.value })}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 font-mono text-[#F1F3F5]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Network usage (MB/s)</span>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={manual.network_usage}
                onChange={(e) => setManual({ ...manual, network_usage: e.target.value })}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 font-mono text-[#F1F3F5]"
              />
            </label>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#3B82F6] px-4 py-2 text-xs font-medium text-white hover:bg-[#2563EB] disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Save Metric Record
          </button>
        </form>
      )}

      {tab === 'generator' && (
        <section className="rounded-md border border-[#22262E] bg-[#111317] p-5 max-w-2xl space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-[#F1F3F5]">Built-in simulated dataset generator</h2>
            <p className="mt-1 text-xs text-[#9BA3B0]">
              Appends explicitly labelled simulated samples so you can test Z-Score, Moving Average, IQR, and Isolation Forest detection on specific incident patterns.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Target service</span>
              <input
                type="text"
                value={genService}
                onChange={(e) => setGenService(e.target.value)}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 font-mono text-[#F1F3F5]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Records count</span>
              <input
                type="number"
                min={10}
                max={200}
                value={genPoints}
                onChange={(e) => setGenPoints(Number(e.target.value))}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 font-mono text-[#F1F3F5]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Anomaly pattern</span>
              <select
                value={genPattern}
                onChange={(e) => setGenPattern(e.target.value as typeof genPattern)}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 text-[#F1F3F5]"
              >
                <option value="normal">Normal baseline</option>
                <option value="cpu_spike">CPU spike burst</option>
                <option value="memory_leak">Gradual memory leak</option>
                <option value="latency_surge">Latency surge</option>
                <option value="error_burst">Error rate burst</option>
              </select>
            </label>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={submitGenerator}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#3B82F6] px-4 py-2 text-xs font-medium text-white hover:bg-[#2563EB]"
          >
            <Play className="h-3.5 w-3.5" />
            Generate Simulated Batch
          </button>
        </section>
      )}

      {tab === 'records' && (
        <section className="rounded-md border border-[#22262E] bg-[#111317] overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-[#22262E] px-4 py-3 text-xs">
            <select
              value={recService}
              onChange={(e) => setRecService(e.target.value)}
              className="rounded border border-[#22262E] bg-[#0A0B0D] px-2.5 py-1.5 text-xs text-[#F1F3F5]"
            >
              <option value="all">All services</option>
              {services.map((s) => (
                <option key={s.name} value={s.name}>
                  {s.name}
                </option>
              ))}
            </select>
            <input
              type="date"
              value={recFrom}
              onChange={(e) => setRecFrom(e.target.value)}
              className="rounded border border-[#22262E] bg-[#0A0B0D] px-2 py-1 text-xs text-[#F1F3F5]"
            />
            <input
              type="date"
              value={recTo}
              onChange={(e) => setRecTo(e.target.value)}
              className="rounded border border-[#22262E] bg-[#0A0B0D] px-2 py-1 text-xs text-[#F1F3F5]"
            />
            <button
              type="button"
              onClick={loadRecords}
              className="rounded border border-[#2E3440] bg-[#16191F] px-3 py-1.5 text-xs text-[#F1F3F5] hover:bg-[#1C2028]"
            >
              Filter
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead className="border-b border-[#22262E] text-[#6C7483]">
                <tr>
                  <th className="px-3 py-2 font-medium">Timestamp</th>
                  <th className="px-3 py-2 font-medium">Service</th>
                  <th className="px-3 py-2 font-medium text-right">CPU%</th>
                  <th className="px-3 py-2 font-medium text-right">Mem%</th>
                  <th className="px-3 py-2 font-medium text-right">Latency</th>
                  <th className="px-3 py-2 font-medium text-right">Error%</th>
                  <th className="px-3 py-2 font-medium text-right">Req</th>
                  <th className="px-3 py-2 font-medium">Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1C2028] tabular-nums">
                {records.map((r, i) => (
                  <tr key={i} className="hover:bg-[#16191F]">
                    <td className="px-3 py-2 text-[#9BA3B0]">{String(r.timestamp).slice(0, 19).replace('T', ' ')}</td>
                    <td className="px-3 py-2 text-[#F1F3F5]">{String(r.service_name)}</td>
                    <td className="px-3 py-2 text-right">{Number(r.cpu_usage).toFixed(1)}</td>
                    <td className="px-3 py-2 text-right">{Number(r.memory_usage).toFixed(1)}</td>
                    <td className="px-3 py-2 text-right">{Number(r.request_latency).toFixed(1)}</td>
                    <td className="px-3 py-2 text-right">{Number(r.error_rate).toFixed(2)}</td>
                    <td className="px-3 py-2 text-right">{Number(r.request_count).toFixed(0)}</td>
                    <td className="px-3 py-2 text-[#6C7483]">
                      {String(r.source)} {Number(r.is_simulated) === 1 ? '(sim)' : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Ingestion History */}
      <section className="rounded-md border border-[#22262E] bg-[#111317] overflow-hidden">
        <div className="border-b border-[#22262E] px-4 py-3">
          <h2 className="text-sm font-semibold text-[#F1F3F5]">Ingestion history</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#22262E] text-[#6C7483]">
              <tr>
                <th className="px-4 py-2.5 font-medium">File / Source</th>
                <th className="px-4 py-2.5 font-medium">Format</th>
                <th className="px-4 py-2.5 font-medium text-right">Valid</th>
                <th className="px-4 py-2.5 font-medium text-right">Invalid</th>
                <th className="px-4 py-2.5 font-medium text-right">Duplicates</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium text-right">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1C2028]">
              {history.map((h) => (
                <tr key={h.id} className="hover:bg-[#16191F]">
                  <td className="px-4 py-2.5">
                    <div className="font-mono text-[#F1F3F5]">{h.filename}</div>
                    <div className="text-[11px] text-[#6C7483]">
                      {h.source} {h.is_simulated === 1 ? '· simulated' : ''}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 font-mono uppercase text-[#9BA3B0]">{h.format}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#22C55E]">{h.valid_records}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#EF4444]">{h.invalid_records}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#EAB308]">{h.duplicate_records}</td>
                  <td className="px-4 py-2.5">
                    <StatusText status={h.status} />
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#6C7483] whitespace-nowrap">
                    {formatDateTime(h.created_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
