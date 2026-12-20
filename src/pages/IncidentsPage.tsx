import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Layers, Plus, X } from 'lucide-react';
import { SeverityText, StatusText } from '../components/SeverityText';
import { apiFetch } from '../lib/api';
import { formatDateTime, formatMetricValue, formatShortTime, getMetricShortLabel } from '../lib/format';
import {
  type AnomalyItem,
  type IncidentItem,
  type IncidentStatus,
  type InvestigationNoteItem,
  METHOD_LABELS,
  type ServiceSummary,
  type Severity,
} from '../types';

interface IncidentDetailPayload {
  incident: IncidentItem;
  relatedAnomalies: AnomalyItem[];
  notes: InvestigationNoteItem[];
  metricSeries: Array<{
    bucket: string;
    cpu_usage: number;
    memory_usage: number;
    request_latency: number;
    error_rate: number;
  }>;
}

export function IncidentsPage({ revision }: { revision: number }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);
  const [services, setServices] = useState<ServiceSummary[]>([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(searchParams.get('id'));
  const [detail, setDetail] = useState<IncidentDetailPayload | null>(null);

  const [noteAuthor, setNoteAuthor] = useState('On-Call Engineer');
  const [noteContent, setNoteContent] = useState('');
  const [resolutionDraft, setResolutionDraft] = useState('');
  const [groupMsg, setGroupMsg] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSummary, setNewSummary] = useState('');
  const [newSeverity, setNewSeverity] = useState<Severity>('high');
  const [newServices, setNewServices] = useState<string[]>([]);

  const loadList = useCallback(async () => {
    const res = await apiFetch<{ incidents: IncidentItem[] }>(
      `/api/incidents?status=${encodeURIComponent(statusFilter)}`
    );
    setIncidents(res.incidents);
    if (!selectedId && res.incidents.length > 0) {
      setSelectedId(res.incidents[0].id);
    }
  }, [statusFilter, selectedId]);

  const loadDetail = useCallback(async (id: string) => {
    const res = await apiFetch<IncidentDetailPayload>(`/api/incidents/${encodeURIComponent(id)}`);
    setDetail(res);
    setResolutionDraft(res.incident.resolution_summary || '');
  }, []);

  useEffect(() => {
    loadList();
  }, [loadList, revision]);

  useEffect(() => {
    apiFetch<{ services: ServiceSummary[] }>('/api/services')
      .then((res) => setServices(res.services))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (selectedId) {
      setSearchParams({ id: selectedId }, { replace: true });
      loadDetail(selectedId).catch(() => undefined);
    }
  }, [selectedId, loadDetail, setSearchParams]);

  const handleAutoGroup = async () => {
    const res = await apiFetch<{ createdCount: number }>('/api/incidents/group', {
      method: 'POST',
      body: JSON.stringify({ windowMinutes: 20 }),
    });
    setGroupMsg(
      res.createdCount > 0
        ? `Grouped ${res.createdCount} new incident(s) from related anomalies.`
        : 'No new ungrouped anomaly clusters found in the 20-minute window.'
    );
    await loadList();
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    const res = await apiFetch<{ incident: IncidentItem }>('/api/incidents', {
      method: 'POST',
      body: JSON.stringify({
        title: newTitle.trim(),
        summary: newSummary.trim(),
        severity: newSeverity,
        affected_services: newServices,
      }),
    });
    setShowCreate(false);
    setNewTitle('');
    setNewSummary('');
    setNewServices([]);
    await loadList();
    setSelectedId(res.incident.id);
  };

  const updateIncident = async (patch: { status?: IncidentStatus; resolution_summary?: string }) => {
    if (!selectedId) return;
    await apiFetch(`/api/incidents/${encodeURIComponent(selectedId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    await loadList();
    await loadDetail(selectedId);
  };

  const addNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !noteContent.trim()) return;
    await apiFetch(`/api/incidents/${encodeURIComponent(selectedId)}/notes`, {
      method: 'POST',
      body: JSON.stringify({ author: noteAuthor.trim() || 'On-Call Engineer', content: noteContent.trim() }),
    });
    setNoteContent('');
    await loadDetail(selectedId);
  };

  const toggleNewSvc = (name: string) => {
    setNewServices((prev) => (prev.includes(name) ? prev.filter((s) => s !== name) : [...prev, name]));
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F1F3F5]">Incident Investigation</h1>
          <p className="mt-1 text-xs text-[#9BA3B0]">
            Automatically clustered anomaly incidents with timelines, affected services, and resolution tracking.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleAutoGroup}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#2E3440] bg-[#16191F] px-3 py-2 text-xs font-medium text-[#F1F3F5] hover:bg-[#1C2028]"
          >
            <Layers className="h-3.5 w-3.5" />
            Auto-Group Anomalies
          </button>
          <button
            type="button"
            onClick={() => setShowCreate((s) => !s)}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#3B82F6] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#2563EB]"
          >
            <Plus className="h-3.5 w-3.5" />
            Create Incident
          </button>
        </div>
      </div>

      {groupMsg && (
        <div className="flex items-center justify-between rounded-md border border-[#2E3440] bg-[#111317] px-4 py-2.5 text-xs text-[#9BA3B0]">
          <span>{groupMsg}</span>
          <button type="button" onClick={() => setGroupMsg(null)} className="text-[#6C7483] hover:text-[#F1F3F5]">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {showCreate && (
        <form onSubmit={handleCreate} className="rounded-md border border-[#2E3440] bg-[#111317] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F1F3F5]">New incident</h2>
            <button type="button" onClick={() => setShowCreate(false)} className="text-[#6C7483] hover:text-[#F1F3F5]">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <input
              type="text"
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Incident title"
              className="md:col-span-2 rounded-md border border-[#22262E] bg-[#0A0B0D] px-3 py-2 text-xs text-[#F1F3F5] focus:border-[#3B82F6] focus:outline-none"
            />
            <select
              value={newSeverity}
              onChange={(e) => setNewSeverity(e.target.value as Severity)}
              className="rounded-md border border-[#22262E] bg-[#0A0B0D] px-3 py-2 text-xs text-[#F1F3F5]"
            >
              <option value="low">Low severity</option>
              <option value="medium">Medium severity</option>
              <option value="high">High severity</option>
              <option value="critical">Critical severity</option>
            </select>
          </div>
          <textarea
            rows={2}
            value={newSummary}
            onChange={(e) => setNewSummary(e.target.value)}
            placeholder="Incident description and initial impact assessment..."
            className="w-full rounded-md border border-[#22262E] bg-[#0A0B0D] px-3 py-2 text-xs text-[#F1F3F5] focus:border-[#3B82F6] focus:outline-none"
          />
          <div className="flex flex-wrap gap-2">
            {services.map((s) => (
              <button
                key={s.name}
                type="button"
                onClick={() => toggleNewSvc(s.name)}
                className={`rounded border px-2.5 py-1 text-[11px] font-mono ${
                  newServices.includes(s.name)
                    ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#93C5FD]'
                    : 'border-[#22262E] bg-[#0A0B0D] text-[#9BA3B0]'
                }`}
              >
                {s.name}
              </button>
            ))}
          </div>
          <div className="flex justify-end">
            <button type="submit" className="rounded-md bg-[#3B82F6] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#2563EB]">
              Save Incident
            </button>
          </div>
        </form>
      )}

      {/* Status filter tabs */}
      <div className="flex items-center gap-1 rounded-md border border-[#22262E] bg-[#111317] p-1 w-fit">
        {['all', 'open', 'investigating', 'resolved'].map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStatusFilter(st)}
            className={`rounded px-3 py-1 text-xs font-medium capitalize transition-colors ${
              statusFilter === st ? 'bg-[#1C2028] text-[#F1F3F5]' : 'text-[#6C7483] hover:text-[#F1F3F5]'
            }`}
          >
            {st}
          </button>
        ))}
      </div>

      {/* Two-pane list + detail */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="xl:col-span-4 rounded-md border border-[#22262E] bg-[#111317] divide-y divide-[#1C2028] h-fit">
          {incidents.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-[#6C7483]">No incidents found for this filter.</div>
          ) : (
            incidents.map((inc) => (
              <button
                key={inc.id}
                type="button"
                onClick={() => setSelectedId(inc.id)}
                className={`block w-full px-4 py-3.5 text-left transition-colors ${
                  selectedId === inc.id ? 'bg-[#1C2028]' : 'hover:bg-[#16191F]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-[#9BA3B0]">{inc.id}</span>
                  <SeverityText severity={inc.severity} />
                </div>
                <div className="mt-1 text-xs font-semibold text-[#F1F3F5] leading-snug">{inc.title}</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[11px] text-[#6C7483] tabular-nums">
                  <StatusText status={inc.status} />
                  <span>·</span>
                  <span>{inc.anomaly_count} anomalies</span>
                  <span>·</span>
                  <span>{formatShortTime(inc.first_detected)} UTC</span>
                </div>
              </button>
            ))
          )}
        </div>

        <div className="xl:col-span-8">
          {!detail ? (
            <div className="rounded-md border border-[#22262E] bg-[#111317] p-12 text-center text-xs text-[#6C7483]">
              Select an incident to inspect its timeline, correlated metrics, and investigation notes.
            </div>
          ) : (
            <div className="rounded-md border border-[#22262E] bg-[#111317] p-5 space-y-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between border-b border-[#22262E] pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#6C7483] font-mono">
                    <span>{detail.incident.id}</span>
                    <span>·</span>
                    <span>{detail.incident.is_auto_grouped ? 'Auto-grouped' : 'Manual'}</span>
                    <span>·</span>
                    <span>First detected {formatDateTime(detail.incident.first_detected)}</span>
                  </div>
                  <h2 className="mt-1.5 text-lg font-semibold text-[#F1F3F5]">{detail.incident.title}</h2>
                  <p className="mt-1 text-xs text-[#9BA3B0] leading-relaxed">{detail.incident.summary}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
                    <SeverityText severity={detail.incident.severity} />
                    <StatusText status={detail.incident.status} />
                    <span className="text-[#6C7483]">
                      Services:{' '}
                      <span className="font-mono text-[#F1F3F5]">
                        {detail.incident.affected_services.join(', ') || 'None specified'}
                      </span>
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1 rounded-md border border-[#22262E] bg-[#0A0B0D] p-1 shrink-0">
                  {(['open', 'investigating', 'resolved'] as IncidentStatus[]).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => updateIncident({ status: st })}
                      className={`rounded px-2.5 py-1 text-xs font-medium capitalize ${
                        detail.incident.status === st
                          ? 'bg-[#3B82F6] text-white'
                          : 'text-[#9BA3B0] hover:text-[#F1F3F5]'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>

              {/* Metric chart during incident window */}
              {detail.metricSeries.length > 0 && (
                <div>
                  <h3 className="mb-2 text-xs font-semibold text-[#F1F3F5]">
                    Affected services metric window (latency ms & CPU %)
                  </h3>
                  <ResponsiveContainer width="100%" height={200}>
                    <LineChart
                      data={detail.metricSeries.map((pt) => ({
                        ...pt,
                        label: formatShortTime(pt.bucket),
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
                      <Line type="monotone" dataKey="cpu_usage" name="CPU %" stroke="#3B82F6" strokeWidth={1.75} dot={false} isAnimationActive={false} />
                      <Line type="monotone" dataKey="request_latency" name="Latency (ms)" stroke="#EAB308" strokeWidth={1.75} dot={false} isAnimationActive={false} />
                      <Line type="monotone" dataKey="error_rate" name="Error %" stroke="#EF4444" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}

              {/* Possible contributing factors */}
              {detail.incident.contributing_factors.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold text-[#F1F3F5]">Possible contributing factors</h3>
                  <ul className="mt-2 space-y-1.5 text-xs text-[#9BA3B0] list-disc list-inside">
                    {detail.incident.contributing_factors.map((f, idx) => (
                      <li key={idx}>{f}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Related anomalies */}
              <div>
                <h3 className="mb-2 text-xs font-semibold text-[#F1F3F5]">
                  Grouped anomalies ({detail.relatedAnomalies.length})
                </h3>
                {detail.relatedAnomalies.length === 0 ? (
                  <p className="text-xs text-[#6C7483]">No anomalies linked to this incident.</p>
                ) : (
                  <div className="overflow-x-auto border border-[#22262E] rounded-md">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#22262E] bg-[#0A0B0D] text-[#6C7483]">
                        <tr>
                          <th className="px-3 py-2 font-medium">Time</th>
                          <th className="px-3 py-2 font-medium">Service</th>
                          <th className="px-3 py-2 font-medium">Metric</th>
                          <th className="px-3 py-2 font-medium text-right">Observed</th>
                          <th className="px-3 py-2 font-medium">Algorithm</th>
                          <th className="px-3 py-2 font-medium">Severity</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1C2028]">
                        {detail.relatedAnomalies.map((a) => (
                          <tr key={a.id}>
                            <td className="px-3 py-2 font-mono tabular-nums text-[#6C7483]">
                              {formatShortTime(a.timestamp)}
                            </td>
                            <td className="px-3 py-2 font-mono text-[#F1F3F5]">{a.service_name}</td>
                            <td className="px-3 py-2 text-[#9BA3B0]">{getMetricShortLabel(a.metric_name)}</td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-[#F1F3F5]">
                              {formatMetricValue(a.metric_name, a.observed_value)}
                            </td>
                            <td className="px-3 py-2 text-[#9BA3B0]">{METHOD_LABELS[a.method]}</td>
                            <td className="px-3 py-2">
                              <SeverityText severity={a.severity} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Resolution Summary */}
              <div className="border-t border-[#22262E] pt-4 space-y-2">
                <h3 className="text-xs font-semibold text-[#F1F3F5]">Resolution summary</h3>
                <textarea
                  rows={2}
                  value={resolutionDraft}
                  onChange={(e) => setResolutionDraft(e.target.value)}
                  placeholder="Document root cause confirmed, mitigation applied, and preventive follow-up..."
                  className="w-full rounded-md border border-[#22262E] bg-[#0A0B0D] px-3 py-2 text-xs text-[#F1F3F5] focus:border-[#3B82F6] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => updateIncident({ resolution_summary: resolutionDraft })}
                  className="rounded-md border border-[#2E3440] bg-[#16191F] px-3 py-1.5 text-xs font-medium text-[#F1F3F5] hover:bg-[#1C2028]"
                >
                  Save Resolution Summary
                </button>
              </div>

              {/* Investigation Notes */}
              <div className="border-t border-[#22262E] pt-4 space-y-3">
                <h3 className="text-xs font-semibold text-[#F1F3F5]">Investigation timeline & notes</h3>
                <form onSubmit={addNote} className="space-y-2">
                  <input
                    type="text"
                    value={noteAuthor}
                    onChange={(e) => setNoteAuthor(e.target.value)}
                    placeholder="Author"
                    className="w-full sm:w-64 rounded-md border border-[#22262E] bg-[#0A0B0D] px-3 py-1.5 text-xs text-[#F1F3F5]"
                  />
                  <textarea
                    rows={2}
                    value={noteContent}
                    onChange={(e) => setNoteContent(e.target.value)}
                    placeholder="Record investigation update..."
                    className="w-full rounded-md border border-[#22262E] bg-[#0A0B0D] px-3 py-1.5 text-xs text-[#F1F3F5]"
                  />
                  <button
                    type="submit"
                    className="rounded-md bg-[#3B82F6] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#2563EB]"
                  >
                    Post Note
                  </button>
                </form>

                <div className="space-y-2">
                  {detail.notes.map((n) => (
                    <div key={n.id} className="rounded border border-[#22262E] bg-[#0A0B0D] px-3.5 py-2.5 text-xs">
                      <div className="flex justify-between text-[11px] text-[#6C7483]">
                        <span className="font-medium text-[#9BA3B0]">{n.author}</span>
                        <span className="font-mono">{formatDateTime(n.created_at)}</span>
                      </div>
                      <p className="mt-1 text-[#F1F3F5] leading-relaxed">{n.content}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
