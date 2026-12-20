import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
  type Edge,
  Handle,
  MarkerType,
  MiniMap,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { X } from 'lucide-react';
import { SeverityText, StatusText } from '../components/SeverityText';
import { apiFetch } from '../lib/api';
import { formatMetricValue, formatShortTime, getMetricShortLabel } from '../lib/format';
import type { AnomalyItem, ServiceDependency, ServiceSummary } from '../types';

interface ServiceNodeData extends Record<string, unknown> {
  service: ServiceSummary;
  selected: boolean;
}

function ServiceNode({ data }: NodeProps<Node<ServiceNodeData>>) {
  const { service, selected } = data;
  const statusRing =
    service.status === 'critical'
      ? 'border-[#EF4444]/70'
      : service.status === 'degraded'
      ? 'border-[#EAB308]/60'
      : 'border-[#2E3440]';

  return (
    <div
      className={`w-52 rounded-md border bg-[#111317] px-3.5 py-3 transition-colors ${
        selected ? 'border-[#3B82F6]' : statusRing
      }`}
    >
      <Handle type="target" position={Position.Left} className="!bg-[#3B82F6] !border-[#0A0B0D] !w-2 !h-2" />
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs font-semibold text-[#F1F3F5] truncate">{service.name}</span>
        <span className="font-mono text-xs tabular-nums text-[#F1F3F5]">{service.health_score}</span>
      </div>
      <div className="mt-1 flex items-center justify-between text-[11px]">
        <StatusText status={service.status} />
        <span className="text-[#6C7483]">{service.tier}</span>
      </div>
      <div className="mt-2.5 grid grid-cols-3 gap-2 border-t border-[#1C2028] pt-2 text-[10px] tabular-nums">
        <div>
          <div className="text-[#6C7483]">Latency</div>
          <div className="font-mono text-[#F1F3F5]">{service.avg_latency.toFixed(0)}ms</div>
        </div>
        <div>
          <div className="text-[#6C7483]">Errors</div>
          <div className={`font-mono ${service.avg_error_rate > 1 ? 'text-[#EF4444]' : 'text-[#F1F3F5]'}`}>
            {service.avg_error_rate.toFixed(2)}%
          </div>
        </div>
        <div>
          <div className="text-[#6C7483]">Anom.</div>
          <div className={`font-mono ${service.active_anomalies > 0 ? 'text-[#F97316]' : 'text-[#F1F3F5]'}`}>
            {service.active_anomalies}
          </div>
        </div>
      </div>
      <Handle type="source" position={Position.Right} className="!bg-[#3B82F6] !border-[#0A0B0D] !w-2 !h-2" />
    </div>
  );
}

const NODE_TYPES = { serviceNode: ServiceNode };

const INITIAL_POSITIONS: Record<string, { x: number; y: number }> = {
  'api-gateway': { x: 40, y: 210 },
  'auth-service': { x: 320, y: 60 },
  'orders-service': { x: 320, y: 210 },
  'inventory-service': { x: 320, y: 380 },
  'billing-service': { x: 610, y: 120 },
  'notification-worker': { x: 610, y: 380 },
  'postgres-primary': { x: 890, y: 240 },
};

export function ServiceMapPage({ revision }: { revision: number }) {
  const [services, setServices] = useState<ServiceSummary[]>([]);
  const [deps, setDeps] = useState<ServiceDependency[]>([]);
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [serviceAnomalies, setServiceAnomalies] = useState<AnomalyItem[]>([]);

  const load = useCallback(async () => {
    const res = await apiFetch<{ services: ServiceSummary[]; dependencies: ServiceDependency[] }>('/api/services');
    setServices(res.services);
    setDeps(res.dependencies);
  }, []);

  useEffect(() => {
    load();
  }, [load, revision]);

  useEffect(() => {
    if (!selectedName) {
      setServiceAnomalies([]);
      return;
    }
    apiFetch<{ anomalies: AnomalyItem[] }>(`/api/anomalies?service=${encodeURIComponent(selectedName)}`)
      .then((res) => setServiceAnomalies(res.anomalies.slice(0, 12)))
      .catch(() => setServiceAnomalies([]));
  }, [selectedName, revision]);

  const nodes: Node<ServiceNodeData>[] = useMemo(() => {
    return services.map((svc, idx) => {
      const preset = INITIAL_POSITIONS[svc.name];
      const fallback = { x: 80 + (idx % 3) * 280, y: 80 + Math.floor(idx / 3) * 180 };
      return {
        id: svc.name,
        type: 'serviceNode',
        position: preset ?? fallback,
        data: { service: svc, selected: svc.name === selectedName },
      };
    });
  }, [services, selectedName]);

  const edges: Edge[] = useMemo(() => {
    return deps.map((dep) => {
      const highlighted = selectedName === dep.source_service || selectedName === dep.target_service;
      return {
        id: `e-${dep.id}`,
        source: dep.source_service,
        target: dep.target_service,
        label: dep.relationship_type,
        animated: highlighted,
        style: {
          stroke: highlighted ? '#3B82F6' : '#343B49',
          strokeWidth: highlighted ? 2 : 1.25,
        },
        labelStyle: { fill: '#6C7483', fontSize: 10, fontFamily: '"JetBrains Mono", monospace' },
        labelBgStyle: { fill: '#0A0B0D', fillOpacity: 0.85 },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: highlighted ? '#3B82F6' : '#4B5563',
        },
      };
    });
  }, [deps, selectedName]);

  const selectedService = services.find((s) => s.name === selectedName) ?? null;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[#F1F3F5]">Service Health Map</h1>
        <p className="mt-1 text-xs text-[#9BA3B0]">
          Interactive dependency topology populated from stored services and clearly labelled demo dependency edges. Click any node to inspect metrics and anomalies.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div
          className={`${
            selectedService ? 'xl:col-span-8' : 'xl:col-span-12'
          } h-[560px] rounded-md border border-[#22262E] bg-[#0A0B0D] overflow-hidden`}
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onNodeClick={(_evt, node) => setSelectedName(node.id)}
            fitView
            fitViewOptions={{ padding: 0.22 }}
          >
            <Background color="#1E232B" gap={22} size={1} />
            <Controls />
            <MiniMap
              nodeColor={(n) => {
                const svc = (n.data as ServiceNodeData)?.service;
                if (svc?.status === 'critical') return '#EF4444';
                if (svc?.status === 'degraded') return '#EAB308';
                return '#22C55E';
              }}
              maskColor="rgba(10, 11, 13, 0.72)"
            />
          </ReactFlow>
        </div>

        {selectedService && (
          <aside className="xl:col-span-4 rounded-md border border-[#22262E] bg-[#111317] p-5 space-y-4 h-[560px] overflow-y-auto">
            <div className="flex items-start justify-between gap-2 border-b border-[#22262E] pb-3">
              <div>
                <div className="font-mono text-xs text-[#6C7483]">{selectedService.tier} · {selectedService.is_simulated ? 'simulated' : 'imported'}</div>
                <h2 className="text-base font-semibold text-[#F1F3F5]">{selectedService.display_name}</h2>
                <div className="mt-1"><StatusText status={selectedService.status} /></div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedName(null)}
                className="rounded p-1 text-[#6C7483] hover:bg-[#1C2028] hover:text-[#F1F3F5]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-xs text-[#9BA3B0] leading-relaxed">{selectedService.description}</p>

            <div className="grid grid-cols-2 gap-3 text-xs border-y border-[#22262E] py-3 tabular-nums">
              <div>
                <div className="text-[#6C7483]">Health score</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-[#F1F3F5]">{selectedService.health_score}/100</div>
              </div>
              <div>
                <div className="text-[#6C7483]">Samples stored</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-[#F1F3F5]">{selectedService.samples}</div>
              </div>
              <div>
                <div className="text-[#6C7483]">Avg CPU</div>
                <div className="mt-0.5 font-mono text-sm text-[#F1F3F5]">{selectedService.avg_cpu.toFixed(1)}%</div>
              </div>
              <div>
                <div className="text-[#6C7483]">Avg memory</div>
                <div className="mt-0.5 font-mono text-sm text-[#F1F3F5]">{selectedService.avg_memory.toFixed(1)}%</div>
              </div>
              <div>
                <div className="text-[#6C7483]">Avg latency</div>
                <div className="mt-0.5 font-mono text-sm text-[#F1F3F5]">{selectedService.avg_latency.toFixed(1)} ms</div>
              </div>
              <div>
                <div className="text-[#6C7483]">Error rate</div>
                <div className="mt-0.5 font-mono text-sm text-[#F1F3F5]">{selectedService.avg_error_rate.toFixed(2)}%</div>
              </div>
            </div>

            <div>
              <h3 className="mb-2 text-xs font-semibold text-[#F1F3F5]">
                Recent anomalies ({serviceAnomalies.length})
              </h3>
              {serviceAnomalies.length === 0 ? (
                <p className="text-xs text-[#6C7483]">No anomalies recorded for this service.</p>
              ) : (
                <div className="divide-y divide-[#1C2028] border-t border-[#22262E]">
                  {serviceAnomalies.map((a) => (
                    <div key={a.id} className="py-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <SeverityText severity={a.severity} />
                        <span className="font-mono tabular-nums text-[#6C7483]">{formatShortTime(a.timestamp)}</span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between text-[#9BA3B0]">
                        <span>{getMetricShortLabel(a.metric_name)}</span>
                        <span className="font-mono tabular-nums text-[#F1F3F5]">
                          {formatMetricValue(a.metric_name, a.observed_value)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
