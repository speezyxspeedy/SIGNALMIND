import { AlertCircle, AlertTriangle, CheckCircle2, Info, ShieldAlert } from 'lucide-react';
import type { Severity } from '../types';

export function SeverityText({ severity }: { severity: Severity }) {
  switch (severity) {
    case 'critical':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#EF4444] whitespace-nowrap shrink-0">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          Critical
        </span>
      );
    case 'high':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#F97316] whitespace-nowrap shrink-0">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          High
        </span>
      );
    case 'medium':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#EAB308] whitespace-nowrap shrink-0">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          Medium
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9BA3B0] whitespace-nowrap shrink-0">
          <Info className="h-3.5 w-3.5 shrink-0" />
          Low
        </span>
      );
  }
}

export function StatusText({ status }: { status: string }) {
  const s = status.toLowerCase();
  if (s === 'resolved' || s === 'healthy' || s === 'completed') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#22C55E] whitespace-nowrap shrink-0">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        {status.charAt(0).toUpperCase() + status.slice(1)}
      </span>
    );
  }
  if (s === 'investigating' || s === 'acknowledged' || s === 'degraded' || s === 'partial') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#EAB308] whitespace-nowrap shrink-0">
        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
        {status.charAt(0).toUpperCase() + status.slice(1)}
      </span>
    );
  }
  if (s === 'critical' || s === 'failed') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#EF4444] whitespace-nowrap shrink-0">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
        {status.charAt(0).toUpperCase() + status.slice(1)}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#F97316] whitespace-nowrap shrink-0">
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  );
}
