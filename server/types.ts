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

export const METRIC_NAMES: MetricName[] = [
  'cpu_usage',
  'memory_usage',
  'request_latency',
  'error_rate',
  'request_count',
  'network_usage',
];

export const METRIC_LABELS: Record<MetricName, string> = {
  cpu_usage: 'CPU Usage (%)',
  memory_usage: 'Memory Usage (%)',
  request_latency: 'Request Latency (ms)',
  error_rate: 'Error Rate (%)',
  request_count: 'Request Count',
  network_usage: 'Network Usage (MB/s)',
};

export const METRIC_UNITS: Record<MetricName, string> = {
  cpu_usage: '%',
  memory_usage: '%',
  request_latency: 'ms',
  error_rate: '%',
  request_count: 'req',
  network_usage: 'MB/s',
};

export interface ServiceRow {
  id: string;
  name: string;
  display_name: string;
  tier: string;
  description: string;
  is_simulated: number;
  created_at: string;
}

export interface MetricRow {
  id?: number;
  timestamp: string;
  service_name: string;
  cpu_usage: number;
  memory_usage: number;
  request_latency: number;
  error_rate: number;
  request_count: number;
  network_usage: number;
  source: string;
  is_simulated: number;
  ingestion_id?: string | null;
  created_at?: string;
}

export interface AnomalyRow {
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

export interface IncidentRow {
  id: string;
  title: string;
  summary: string;
  severity: Severity;
  status: IncidentStatus;
  affected_services: string; // JSON array string
  first_detected: string;
  last_updated: string;
  anomaly_count: number;
  contributing_factors: string; // JSON array string
  resolution_summary: string;
  is_auto_grouped: number;
  created_at: string;
  updated_at: string;
}

export interface AlertRuleRow {
  id: string;
  name: string;
  description: string;
  service_name: string; // '*' for all services
  metric_name: string; // metric name or 'critical_anomaly'
  operator: 'gt' | 'gte' | 'lt' | 'lte' | 'eq';
  threshold: number;
  severity: Severity;
  enabled: number;
  cooldown_minutes: number;
  last_triggered_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AlertEventRow {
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

export interface IngestionHistoryRow {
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

export interface InvestigationNoteRow {
  id: string;
  entity_type: 'anomaly' | 'incident';
  entity_id: string;
  author: string;
  content: string;
  created_at: string;
}

export interface ServiceDependencyRow {
  id: number;
  source_service: string;
  target_service: string;
  relationship_type: string;
  is_demo: number;
  created_at: string;
}

export type RealtimeEvent =
  | { type: 'connection:init'; payload: { simulator: SimulatorState; connectedClients: number; serverTime: string } }
  | { type: 'metrics:ingested'; payload: { count: number; latest: MetricRow[]; source: string; isSimulated: boolean } }
  | { type: 'anomaly:detected'; payload: AnomalyRow }
  | { type: 'anomaly:updated'; payload: AnomalyRow }
  | { type: 'incident:updated'; payload: IncidentRow }
  | { type: 'incident:created'; payload: IncidentRow }
  | { type: 'alert:triggered'; payload: AlertEventRow }
  | { type: 'simulator:state'; payload: SimulatorState }
  | { type: 'presence:count'; payload: { connectedClients: number } };

export interface SimulatorState {
  status: 'stopped' | 'running' | 'paused';
  speedMs: number;
  pattern: 'normal' | 'cpu_spike' | 'memory_leak' | 'latency_surge' | 'error_burst' | 'mixed';
  ticksEmitted: number;
  lastTickAt: string | null;
}
