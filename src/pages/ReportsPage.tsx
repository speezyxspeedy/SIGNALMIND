import { useEffect, useState } from 'react';
import { FileDown, FileJson, FileSpreadsheet, FileText } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatDateTime } from '../lib/format';

interface ReportSummary {
  generatedAt: string;
  dataNotice: string;
  summary: {
    totalDataPoints: number;
    totalServices: number;
    totalAnomalies: number;
    openAnomalies: number;
    criticalAnomalies: number;
    totalIncidents: number;
    openIncidents: number;
    avgCpu: number;
    avgMemory: number;
    avgLatency: number;
    avgErrorRate: number;
    healthScore: number;
  };
  serviceStats: Array<{
    service_name: string;
    samples: number;
    avg_cpu: number;
    avg_memory: number;
    avg_latency: number;
    avg_error_rate: number;
    anomaly_count: number;
  }>;
}

export function ReportsPage({ revision }: { revision: number }) {
  const [data, setData] = useState<ReportSummary | null>(null);

  useEffect(() => {
    apiFetch<ReportSummary>('/api/reports/summary')
      .then(setData)
      .catch(() => undefined);
  }, [revision]);

  const formats = [
    {
      format: 'pdf',
      title: 'PDF Executive Report',
      description: 'Formatted report containing system health summary, service metrics, incidents, recent anomalies, and investigation notes.',
      icon: FileText,
      cta: 'Download PDF',
    },
    {
      format: 'json',
      title: 'JSON Intelligence Export',
      description: 'Structured machine-readable snapshot of summary stats, service breakdowns, anomaly records, incidents, and notes.',
      icon: FileJson,
      cta: 'Download JSON',
    },
    {
      format: 'csv',
      title: 'CSV Anomaly Dataset',
      description: 'Spreadsheet-compatible export of detected anomalies with expected ranges, deviation scores, methods, and explanations.',
      icon: FileSpreadsheet,
      cta: 'Download CSV',
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[#F1F3F5]">Report Generation</h1>
        <p className="mt-1 text-xs text-[#9BA3B0]">
          Export real SQLite-backed observability reports including system health, anomalies, incident history, and investigation notes.
        </p>
      </div>

      {/* Download cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {formats.map(({ format, title, description, icon: Icon, cta }) => (
          <div
            key={format}
            className="flex flex-col justify-between rounded-md border border-[#22262E] bg-[#111317] p-5"
          >
            <div>
              <Icon className="h-5 w-5 text-[#3B82F6]" />
              <h2 className="mt-3 text-sm font-semibold text-[#F1F3F5]">{title}</h2>
              <p className="mt-1.5 text-xs leading-relaxed text-[#9BA3B0]">{description}</p>
            </div>
            <a
              href={`/api/reports/export?format=${format}`}
              download
              className="mt-5 inline-flex items-center justify-center gap-2 rounded-md bg-[#3B82F6] px-4 py-2 text-xs font-medium text-white hover:bg-[#2563EB] transition-colors"
            >
              <FileDown className="h-3.5 w-3.5" />
              {cta}
            </a>
          </div>
        ))}
      </div>

      {/* Live Preview Summary */}
      {data && (
        <section className="rounded-md border border-[#22262E] bg-[#111317] overflow-hidden">
          <div className="border-b border-[#22262E] px-5 py-3.5">
            <h2 className="text-sm font-semibold text-[#F1F3F5]">Current report snapshot</h2>
            <p className="mt-0.5 text-[11px] text-[#6C7483]">
              Preview generated {formatDateTime(data.generatedAt)} · {data.dataNotice}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-4 border-b border-[#22262E] px-5 py-4 md:grid-cols-5 text-xs tabular-nums">
            <div>
              <div className="text-[#6C7483]">Health score</div>
              <div className="mt-1 font-mono text-base font-semibold text-[#F1F3F5]">{data.summary.healthScore}/100</div>
            </div>
            <div>
              <div className="text-[#6C7483]">Data points</div>
              <div className="mt-1 font-mono text-base font-semibold text-[#F1F3F5]">
                {data.summary.totalDataPoints.toLocaleString()}
              </div>
            </div>
            <div>
              <div className="text-[#6C7483]">Open anomalies</div>
              <div className="mt-1 font-mono text-base font-semibold text-[#F97316]">
                {data.summary.openAnomalies} ({data.summary.criticalAnomalies} crit)
              </div>
            </div>
            <div>
              <div className="text-[#6C7483]">Incidents</div>
              <div className="mt-1 font-mono text-base font-semibold text-[#F1F3F5]">
                {data.summary.totalIncidents} ({data.summary.openIncidents} active)
              </div>
            </div>
            <div>
              <div className="text-[#6C7483]">Avg latency / err</div>
              <div className="mt-1 font-mono text-base font-semibold text-[#F1F3F5]">
                {data.summary.avgLatency}ms · {data.summary.avgErrorRate}%
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#22262E] text-[#6C7483]">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Service</th>
                  <th className="px-5 py-2.5 font-medium text-right">Samples</th>
                  <th className="px-5 py-2.5 font-medium text-right">Avg CPU</th>
                  <th className="px-5 py-2.5 font-medium text-right">Avg Mem</th>
                  <th className="px-5 py-2.5 font-medium text-right">Avg Latency</th>
                  <th className="px-5 py-2.5 font-medium text-right">Error Rate</th>
                  <th className="px-5 py-2.5 font-medium text-right">Open Anomalies</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1C2028] font-mono tabular-nums">
                {data.serviceStats.map((s) => (
                  <tr key={s.service_name} className="hover:bg-[#16191F]">
                    <td className="px-5 py-2.5 text-[#F1F3F5]">{s.service_name}</td>
                    <td className="px-5 py-2.5 text-right text-[#9BA3B0]">{s.samples}</td>
                    <td className="px-5 py-2.5 text-right">{s.avg_cpu.toFixed(1)}%</td>
                    <td className="px-5 py-2.5 text-right">{s.avg_memory.toFixed(1)}%</td>
                    <td className="px-5 py-2.5 text-right">{s.avg_latency.toFixed(1)} ms</td>
                    <td className="px-5 py-2.5 text-right">{s.avg_error_rate.toFixed(2)}%</td>
                    <td className="px-5 py-2.5 text-right text-[#F97316]">{s.anomaly_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
