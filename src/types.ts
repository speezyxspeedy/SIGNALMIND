export type Severity = 'low' | 'medium' | 'high' | 'critical';
export type AnomalyStatus = 'open' | 'acknowledged' | 'resolved';
export type IncidentStatus = 'open' | 'investigating' | 'resolved';
export type DetectionMethod = 'zscore' | 'moving_average' | 'iqr' | 'isolation_forest';
export type MetricName =
  | 'cpu_usage'
  | 'memory_usage'
  | 'request_latency'
  | 'error_rate'
  | 'request_count'
  | 'network_usage';

export const METRIC_OPTIONS: Array<{ value: MetricName; label: string; short: string; unit: string }> = [
  { value: 'cpu_usage', label: 'CPU Usage (%)', short: 'CPU', unit: '%' },
  { value: 'memory_usage', label: 'Memory Usage (%)', short: 'Memory', unit: '%' },
  { value: 'request_latency', label: 'Request Latency (ms)', short: 'Latency', unit: 'ms' },
  { value: 'error_rate', label: 'Error Rate (%)', short: 'Errors', unit: '%' },
  { value: 'request_count', label: 'Request Count', short: 'Requests', unit: 'req' },
  { value: 'network_usage', label: 'Network Usage (MB/s)', short: 'Network', unit: 'MB/s' },
];

export const METHOD_LABELS: Record<DetectionMethod, string> = {
  zscore: 'Z-Score',
  moving_average: 'Moving Average',
  iqr: 'IQR Outlier',
  isolation_forest: 'Isolation Forest',
};

export interface SimulatorState {
  status: 'stopped' | 'running' | 'paused';
  speedMs: number;
  pattern: 'normal' | 'cpu_spike' | 'memory_leak' | 'latency_surge' | 'error_burst' | 'mixed';
  ticksEmitted: number;
  lastTickAt: string | null;
}

export interface ServiceSummary {
  id: string;
  name: string;
  display_name: string;
  tier: string;
  description: string;
  is_simulated: number;
  samples: number;
  avg_cpu: number;
  avg_memory: number;
  avg_latency: number;
  avg_error_rate: number;
  avg_rps: number;
  last_seen: string | null;
  active_anomalies: number;
  critical_anomalies: number;
  total_anomalies: number;
  health_score: number;
  status: 'healthy' | 'degraded' | 'critical';
}

export interface ServiceDependency {
  id: number;
  source_service: string;
  target_service: string;
  relationship_type: string;
  is_demo: number;
}

export interface AnomalyItem {
  id: string;
  metric_name: MetricName;
  service_name: string;
  timestamp: string;
  observed_value: number;
  expected_min: number;
  expected_max: number;
  expected_mean: number;
  severity: Severity;
  method: DetectionMethod;
  confidence_score: number;
  explanation: string;
  status: AnomalyStatus;
  is_simulated: number;
  created_at: string;
  updated_at: string;
}

export interface IncidentItem {
  id: string;
  title: string;
  summary: string;
  severity: Severity;
  status: IncidentStatus;
  affected_services: string[];
  first_detected: string;
  last_updated: string;
  anomaly_count: number;
  contributing_factors: string[];
  resolution_summary: string;
  is_auto_grouped: number;
}

export interface AlertRuleItem {
  id: string;
  name: string;
  description: string;
  service_name: string;
  metric_name: string;
  operator: 'gt' | 'gte' | 'lt' | 'lte' | 'eq';
  threshold: number;
  severity: Severity;
  enabled: number;
  cooldown_minutes: number;
  last_triggered_at: string | null;
}

export interface AlertEventItem {
  id: string;
  rule_id: string;
  rule_name: string;
  service_name: string;
  metric_name: string;
  observed_value: number;
  threshold: number;
  severity: Severity;
  message: string;
  triggered_at: string;
  acknowledged: number;
  is_simulated: number;
}

export interface InvestigationNoteItem {
  id: string;
  entity_type: 'anomaly' | 'incident';
  entity_id: string;
  author: string;
  content: string;
  created_at: string;
}

export interface IngestionHistoryItem {
  id: string;
  filename: string;
  format: string;
  total_records: number;
  valid_records: number;
  invalid_records: number;
  duplicate_records: number;
  source: string;
  is_simulated: number;
  status: string;
  error_summary: string;
  created_at: string;
}

export interface DashboardPayload {
  hasSimulatedData: boolean;
  metrics: {
    totalDataPoints: number;
    activeAnomalies: number;
    criticalAnomalies: number;
    avgCpuUsage: number;
    avgMemoryUsage: number;
    avgRequestLatency: number;
    errorRate: number;
    healthScore: number;
  };
  timeSeries: Array<{
    bucket: string;
    cpu_usage: number;
    memory_usage: number;
    request_latency: number;
    error_rate: number;
    request_count: number;
    network_usage: number;
  }>;
  anomalyFrequency: Array<{
    bucket: string;
    critical: number;
    high: number;
    medium: number;
    low: number;
    total: number;
  }>;
  serviceHealth: Array<ServiceSummary & { sample_count: number }>;
  recentAnomalies: AnomalyItem[];
  latestIncidents: IncidentItem[];
  timeline: Array<{
    id: string;
    type: 'incident' | 'alert' | 'ingestion';
    title: string;
    subtitle: string;
    timestamp: string;
    severity: Severity;
  }>;
}

export interface RealtimeNotice {
  id: string;
  title: string;
  detail: string;
  severity: Severity | 'info';
  timestamp: string;
}
