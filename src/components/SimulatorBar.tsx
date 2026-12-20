import { useState } from 'react';
import { FastForward, Pause, Play, Square, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { SimulatorState } from '../types';

interface SimulatorBarProps {
  simulator: SimulatorState;
  onUpdate: (next: SimulatorState) => void;
  onClose: () => void;
}

const PATTERNS: Array<{ value: SimulatorState['pattern']; label: string }> = [
  { value: 'normal', label: 'Normal baseline' },
  { value: 'cpu_spike', label: 'CPU spike' },
  { value: 'memory_leak', label: 'Memory leak ramp' },
  { value: 'latency_surge', label: 'Latency surge' },
  { value: 'error_burst', label: 'Error rate burst' },
  { value: 'mixed', label: 'Mixed incidents' },
];

export function SimulatorBar({ simulator, onUpdate, onClose }: SimulatorBarProps) {
  const [busy, setBusy] = useState(false);

  const call = async (path: string, body?: Record<string, unknown>) => {
    setBusy(true);
    try {
      const res = await apiFetch<{ simulator: SimulatorState }>(path, {
        method: 'POST',
        body: body ? JSON.stringify(body) : undefined,
      });
      onUpdate(res.simulator);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-b border-[#22262E] bg-[#111317] px-6 py-3">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-4">
          <div className="text-xs text-[#9BA3B0]">
            <span className="font-semibold text-[#F1F3F5]">Demo telemetry simulator</span>
            <span className="mx-2 text-[#4B5563]" aria-hidden="true">·</span>
            <span>Simulated data only (not live production traffic)</span>
          </div>

          <div className="flex items-center gap-1.5">
            {simulator.status !== 'running' ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => call('/api/simulator/start', { speedMs: simulator.speedMs, pattern: simulator.pattern })}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#3B82F6] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#2563EB] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Play className="h-3.5 w-3.5" />
                Start
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => call('/api/simulator/pause')}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#2E3440] bg-[#16191F] px-3 py-1.5 text-xs font-medium text-[#F1F3F5] transition-colors hover:bg-[#1C2028] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Pause className="h-3.5 w-3.5" />
                Pause
              </button>
            )}

            <button
              type="button"
              disabled={busy || simulator.status === 'stopped'}
              onClick={() => call('/api/simulator/stop')}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#2E3440] bg-[#16191F] px-3 py-1.5 text-xs font-medium text-[#F1F3F5] transition-colors hover:bg-[#1C2028] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Square className="h-3 w-3" />
              Stop
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => call('/api/simulator/tick')}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#2E3440] bg-[#16191F] px-3 py-1.5 text-xs font-medium text-[#F1F3F5] transition-colors hover:bg-[#1C2028] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <FastForward className="h-3.5 w-3.5" />
              Emit 1 Tick
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-[#9BA3B0]">
            <span>Pattern</span>
            <select
              value={simulator.pattern}
              onChange={(e) => call('/api/simulator/configure', { pattern: e.target.value })}
              className="rounded-md border border-[#2E3440] bg-[#16191F] px-2.5 py-1.5 text-xs text-[#F1F3F5] focus:border-[#3B82F6] focus:outline-none"
            >
              {PATTERNS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-2 text-xs text-[#9BA3B0]">
            <span>Interval</span>
            <select
              value={simulator.speedMs}
              onChange={(e) => call('/api/simulator/configure', { speedMs: Number(e.target.value) })}
              className="rounded-md border border-[#2E3440] bg-[#16191F] px-2.5 py-1.5 text-xs font-mono tabular-nums text-[#F1F3F5] focus:border-[#3B82F6] focus:outline-none"
            >
              <option value={1000}>1.0s</option>
              <option value={2500}>2.5s</option>
              <option value={5000}>5.0s</option>
              <option value={10000}>10.0s</option>
            </select>
          </label>

          <span className="text-xs font-mono tabular-nums text-[#6C7483]">
            Ticks: {simulator.ticksEmitted}
          </span>

          <button
            type="button"
            onClick={onClose}
            aria-label="Hide simulator controls"
            className="rounded-md p-1 text-[#6C7483] hover:bg-[#1C2028] hover:text-[#F1F3F5]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
