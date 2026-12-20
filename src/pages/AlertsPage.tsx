import { useCallback, useEffect, useState } from 'react';
import { Check, Edit3, Play, Plus, Trash2, X } from 'lucide-react';
import { SeverityText } from '../components/SeverityText';
import { apiFetch } from '../lib/api';
import { formatDateTime, formatOperator, getMetricShortLabel } from '../lib/format';
import {
  type AlertEventItem,
  type AlertRuleItem,
  METRIC_OPTIONS,
  type ServiceSummary,
  type Severity,
} from '../types';

export function AlertsPage({ revision }: { revision: number }) {
  const [rules, setRules] = useState<AlertRuleItem[]>([]);
  const [events, setEvents] = useState<AlertEventItem[]>([]);
  const [services, setServices] = useState<ServiceSummary[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [form, setForm] = useState({
    name: '',
    description: '',
    service_name: '*',
    metric_name: 'cpu_usage',
    operator: 'gt' as AlertRuleItem['operator'],
    threshold: 85,
    severity: 'high' as Severity,
    cooldown_minutes: 5,
  });

  const load = useCallback(async () => {
    const res = await apiFetch<{ rules: AlertRuleItem[]; events: AlertEventItem[] }>('/api/alerts');
    setRules(res.rules);
    setEvents(res.events);
  }, []);

  useEffect(() => {
    load();
  }, [load, revision]);

  useEffect(() => {
    apiFetch<{ services: ServiceSummary[] }>('/api/services')
      .then((res) => setServices(res.services))
      .catch(() => undefined);
  }, []);

  const resetForm = () => {
    setForm({
      name: '',
      description: '',
      service_name: '*',
      metric_name: 'cpu_usage',
      operator: 'gt',
      threshold: 85,
      severity: 'high',
      cooldown_minutes: 5,
    });
    setEditingId(null);
    setShowForm(false);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (editingId) {
      await apiFetch(`/api/alerts/rules/${encodeURIComponent(editingId)}`, {
        method: 'PATCH',
        body: JSON.stringify(form),
      });
      setMessage('Alert rule updated.');
    } else {
      await apiFetch('/api/alerts/rules', {
        method: 'POST',
        body: JSON.stringify({ ...form, enabled: true }),
      });
      setMessage('Alert rule created.');
    }
    resetForm();
    await load();
  };

  const startEdit = (rule: AlertRuleItem) => {
    setForm({
      name: rule.name,
      description: rule.description,
      service_name: rule.service_name,
      metric_name: rule.metric_name,
      operator: rule.operator,
      threshold: rule.threshold,
      severity: rule.severity,
      cooldown_minutes: rule.cooldown_minutes,
    });
    setEditingId(rule.id);
    setShowForm(true);
  };

  const toggleRule = async (rule: AlertRuleItem) => {
    await apiFetch(`/api/alerts/rules/${encodeURIComponent(rule.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: rule.enabled === 0 }),
    });
    await load();
  };

  const deleteRule = async (id: string) => {
    await apiFetch(`/api/alerts/rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await load();
  };

  const evaluateNow = async () => {
    const res = await apiFetch<{ triggeredCount: number }>('/api/alerts/evaluate', { method: 'POST' });
    setMessage(
      res.triggeredCount > 0
        ? `Triggered ${res.triggeredCount} alert event(s) against recent metrics.`
        : 'All enabled rules evaluated — no new threshold breaches.'
    );
    await load();
  };

  const ackEvent = async (id: string) => {
    await apiFetch(`/api/alerts/events/${encodeURIComponent(id)}/ack`, { method: 'PATCH' });
    await load();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F1F3F5]">Alert Management</h1>
          <p className="mt-1 text-xs text-[#9BA3B0]">
            Configure threshold and critical-anomaly alert rules evaluated automatically on ingestion and simulator ticks.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={evaluateNow}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#2E3440] bg-[#16191F] px-3 py-2 text-xs font-medium text-[#F1F3F5] hover:bg-[#1C2028]"
          >
            <Play className="h-3.5 w-3.5" />
            Evaluate Rules
          </button>
          <button
            type="button"
            onClick={() => {
              resetForm();
              setShowForm(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#3B82F6] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#2563EB]"
          >
            <Plus className="h-3.5 w-3.5" />
            New Rule
          </button>
        </div>
      </div>

      {message && (
        <div className="flex items-center justify-between rounded-md border border-[#2E3440] bg-[#111317] px-4 py-2.5 text-xs text-[#9BA3B0]">
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="text-[#6C7483] hover:text-[#F1F3F5]">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {showForm && (
        <form onSubmit={handleSave} className="rounded-md border border-[#2E3440] bg-[#111317] p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F1F3F5]">
              {editingId ? 'Edit alert rule' : 'Create alert rule'}
            </h2>
            <button type="button" onClick={resetForm} className="text-[#6C7483] hover:text-[#F1F3F5]">
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 text-xs">
            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Rule name</span>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="High API Latency"
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 text-[#F1F3F5]"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Service scope</span>
              <select
                value={form.service_name}
                onChange={(e) => setForm({ ...form, service_name: e.target.value })}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 text-[#F1F3F5]"
              >
                <option value="*">All services (*)</option>
                {services.map((s) => (
                  <option key={s.name} value={s.name}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Metric / trigger</span>
              <select
                value={form.metric_name}
                onChange={(e) => setForm({ ...form, metric_name: e.target.value })}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 text-[#F1F3F5]"
              >
                {METRIC_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
                <option value="critical_anomaly">Critical anomaly detected</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Condition</span>
              <select
                value={form.operator}
                onChange={(e) => setForm({ ...form, operator: e.target.value as AlertRuleItem['operator'] })}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 text-[#F1F3F5]"
              >
                <option value="gt">Greater than (&gt;)</option>
                <option value="gte">Greater or equal (&gt;=)</option>
                <option value="lt">Less than (&lt;)</option>
                <option value="lte">Less or equal (&lt;=)</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Threshold value</span>
              <input
                type="number"
                step="any"
                required
                value={form.threshold}
                onChange={(e) => setForm({ ...form, threshold: Number(e.target.value) })}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 font-mono text-[#F1F3F5]"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[#9BA3B0]">Severity</span>
              <select
                value={form.severity}
                onChange={(e) => setForm({ ...form, severity: e.target.value as Severity })}
                className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 text-[#F1F3F5]"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </label>
          </div>

          <input
            type="text"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="Optional description..."
            className="w-full rounded border border-[#22262E] bg-[#0A0B0D] px-3 py-2 text-xs text-[#F1F3F5]"
          />

          <div className="flex justify-end gap-2">
            <button type="button" onClick={resetForm} className="rounded border border-[#22262E] px-3 py-1.5 text-xs text-[#9BA3B0]">
              Cancel
            </button>
            <button type="submit" className="rounded bg-[#3B82F6] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#2563EB]">
              {editingId ? 'Save Changes' : 'Create Rule'}
            </button>
          </div>
        </form>
      )}

      {/* Rules table */}
      <section className="rounded-md border border-[#22262E] bg-[#111317] overflow-hidden">
        <div className="border-b border-[#22262E] px-4 py-3">
          <h2 className="text-sm font-semibold text-[#F1F3F5]">Configured rules ({rules.length})</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#22262E] text-[#6C7483]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Rule</th>
                <th className="px-4 py-2.5 font-medium">Condition</th>
                <th className="px-4 py-2.5 font-medium">Severity</th>
                <th className="px-4 py-2.5 font-medium">State</th>
                <th className="px-4 py-2.5 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1C2028]">
              {rules.map((r) => (
                <tr key={r.id} className="hover:bg-[#16191F]">
                  <td className="px-4 py-3">
                    <div className="font-medium text-[#F1F3F5]">{r.name}</div>
                    <div className="text-[11px] text-[#6C7483]">{r.description || `Service: ${r.service_name}`}</div>
                  </td>
                  <td className="px-4 py-3 font-mono text-[#9BA3B0]">
                    {r.service_name === '*' ? 'all' : r.service_name} ·{' '}
                    {r.metric_name === 'critical_anomaly' ? 'critical anomaly' : getMetricShortLabel(r.metric_name)}{' '}
                    {formatOperator(r.operator)} {r.threshold}
                  </td>
                  <td className="px-4 py-3">
                    <SeverityText severity={r.severity} />
                  </td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => toggleRule(r)}
                      className={`rounded border px-2.5 py-1 text-[11px] font-medium ${
                        r.enabled === 1
                          ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[#4ADE80]'
                          : 'border-[#2E3440] bg-[#0A0B0D] text-[#6C7483]'
                      }`}
                    >
                      {r.enabled === 1 ? 'Enabled' : 'Disabled'}
                    </button>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => startEdit(r)}
                        aria-label="Edit rule"
                        className="rounded p-1.5 text-[#9BA3B0] hover:bg-[#1C2028] hover:text-[#F1F3F5]"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteRule(r.id)}
                        aria-label="Delete rule"
                        className="rounded p-1.5 text-[#9BA3B0] hover:bg-[#1C2028] hover:text-[#EF4444]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Alert Event History */}
      <section className="rounded-md border border-[#22262E] bg-[#111317] overflow-hidden">
        <div className="border-b border-[#22262E] px-4 py-3">
          <h2 className="text-sm font-semibold text-[#F1F3F5]">Alert event history ({events.length})</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#22262E] text-[#6C7483]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Severity</th>
                <th className="px-4 py-2.5 font-medium">Rule & message</th>
                <th className="px-4 py-2.5 font-medium">Service</th>
                <th className="px-4 py-2.5 font-medium text-right">Triggered</th>
                <th className="px-4 py-2.5 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1C2028]">
              {events.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-[#6C7483]">
                    No alert events triggered yet.
                  </td>
                </tr>
              ) : (
                events.map((evt) => (
                  <tr key={evt.id} className="hover:bg-[#16191F]">
                    <td className="px-4 py-2.5">
                      <SeverityText severity={evt.severity} />
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-[#F1F3F5]">{evt.rule_name}</div>
                      <div className="text-[11px] text-[#6C7483]">{evt.message}</div>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[#9BA3B0]">{evt.service_name}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#6C7483] whitespace-nowrap">
                      {formatDateTime(evt.triggered_at)}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {evt.acknowledged === 1 ? (
                        <span className="text-[11px] text-[#22C55E]">Acknowledged</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => ackEvent(evt.id)}
                          className="inline-flex items-center gap-1 rounded border border-[#2E3440] bg-[#16191F] px-2.5 py-1 text-[11px] text-[#F1F3F5] hover:bg-[#1C2028]"
                        >
                          <Check className="h-3 w-3" />
                          Acknowledge
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
