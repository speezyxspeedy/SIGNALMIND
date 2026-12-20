import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

let dbInstance: DatabaseSync | null = null;
let currentDbPath: string | null = null;

export function getDb(customPath?: string): DatabaseSync {
  const targetPath = customPath ?? process.env.DATABASE_PATH ?? path.resolve(process.cwd(), 'data', 'signalmind.db');
  if (dbInstance && currentDbPath === targetPath) {
    return dbInstance;
  }

  if (targetPath !== ':memory:') {
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new DatabaseSync(targetPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  initializeSchema(db);
  dbInstance = db;
  currentDbPath = targetPath;
  return db;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
    currentDbPath = null;
  }
}

export function initializeSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS services (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      tier TEXT NOT NULL DEFAULT 'backend',
      description TEXT NOT NULL DEFAULT '',
      is_simulated INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ingestion_history (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      format TEXT NOT NULL,
      total_records INTEGER NOT NULL DEFAULT 0,
      valid_records INTEGER NOT NULL DEFAULT 0,
      invalid_records INTEGER NOT NULL DEFAULT 0,
      duplicate_records INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'upload',
      is_simulated INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'completed',
      error_summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      service_name TEXT NOT NULL,
      cpu_usage REAL NOT NULL,
      memory_usage REAL NOT NULL,
      request_latency REAL NOT NULL,
      error_rate REAL NOT NULL,
      request_count REAL NOT NULL,
      network_usage REAL NOT NULL,
      source TEXT NOT NULL DEFAULT 'upload',
      is_simulated INTEGER NOT NULL DEFAULT 0,
      ingestion_id TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(timestamp, service_name),
      FOREIGN KEY (service_name) REFERENCES services(name) ON DELETE CASCADE,
      FOREIGN KEY (ingestion_id) REFERENCES ingestion_history(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_metrics_service_ts ON metrics(service_name, timestamp);
    CREATE INDEX IF NOT EXISTS idx_metrics_ts ON metrics(timestamp);

    CREATE TABLE IF NOT EXISTS anomalies (
      id TEXT PRIMARY KEY,
      metric_name TEXT NOT NULL,
      service_name TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      observed_value REAL NOT NULL,
      expected_min REAL NOT NULL,
      expected_max REAL NOT NULL,
      expected_mean REAL NOT NULL,
      severity TEXT NOT NULL CHECK(severity IN ('low', 'medium', 'high', 'critical')),
      method TEXT NOT NULL CHECK(method IN ('zscore', 'moving_average', 'iqr', 'isolation_forest')),
      confidence_score REAL NOT NULL,
      explanation TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'acknowledged', 'resolved')),
      is_simulated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(metric_name, service_name, timestamp, method),
      FOREIGN KEY (service_name) REFERENCES services(name) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_anomalies_service ON anomalies(service_name);
    CREATE INDEX IF NOT EXISTS idx_anomalies_severity ON anomalies(severity);
    CREATE INDEX IF NOT EXISTS idx_anomalies_ts ON anomalies(timestamp);
    CREATE INDEX IF NOT EXISTS idx_anomalies_status ON anomalies(status);

    CREATE TABLE IF NOT EXISTS incidents (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      severity TEXT NOT NULL CHECK(severity IN ('low', 'medium', 'high', 'critical')),
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'investigating', 'resolved')),
      affected_services TEXT NOT NULL DEFAULT '[]',
      first_detected TEXT NOT NULL,
      last_updated TEXT NOT NULL,
      anomaly_count INTEGER NOT NULL DEFAULT 0,
      contributing_factors TEXT NOT NULL DEFAULT '[]',
      resolution_summary TEXT NOT NULL DEFAULT '',
      is_auto_grouped INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status);
    CREATE INDEX IF NOT EXISTS idx_incidents_severity ON incidents(severity);

    CREATE TABLE IF NOT EXISTS incident_anomalies (
      incident_id TEXT NOT NULL,
      anomaly_id TEXT NOT NULL,
      linked_at TEXT NOT NULL,
      PRIMARY KEY (incident_id, anomaly_id),
      FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE,
      FOREIGN KEY (anomaly_id) REFERENCES anomalies(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS alert_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      service_name TEXT NOT NULL DEFAULT '*',
      metric_name TEXT NOT NULL,
      operator TEXT NOT NULL CHECK(operator IN ('gt', 'gte', 'lt', 'lte', 'eq')),
      threshold REAL NOT NULL,
      severity TEXT NOT NULL CHECK(severity IN ('low', 'medium', 'high', 'critical')),
      enabled INTEGER NOT NULL DEFAULT 1,
      cooldown_minutes INTEGER NOT NULL DEFAULT 5,
      last_triggered_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS alert_events (
      id TEXT PRIMARY KEY,
      rule_id TEXT NOT NULL,
      rule_name TEXT NOT NULL,
      service_name TEXT NOT NULL,
      metric_name TEXT NOT NULL,
      observed_value REAL NOT NULL,
      threshold REAL NOT NULL,
      severity TEXT NOT NULL CHECK(severity IN ('low', 'medium', 'high', 'critical')),
      message TEXT NOT NULL,
      triggered_at TEXT NOT NULL,
      acknowledged INTEGER NOT NULL DEFAULT 0,
      is_simulated INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (rule_id) REFERENCES alert_rules(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_alert_events_ts ON alert_events(triggered_at);

    CREATE TABLE IF NOT EXISTS investigation_notes (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL CHECK(entity_type IN ('anomaly', 'incident')),
      entity_id TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT 'On-Call Engineer',
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notes_entity ON investigation_notes(entity_type, entity_id);

    CREATE TABLE IF NOT EXISTS service_dependencies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_service TEXT NOT NULL,
      target_service TEXT NOT NULL,
      relationship_type TEXT NOT NULL DEFAULT 'calls',
      is_demo INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      UNIQUE(source_service, target_service),
      FOREIGN KEY (source_service) REFERENCES services(name) ON DELETE CASCADE,
      FOREIGN KEY (target_service) REFERENCES services(name) ON DELETE CASCADE
    );
  `);
}

export function ensureServiceExists(db: DatabaseSync, serviceName: string, isSimulated = 0): void {
  const existing = db.prepare('SELECT id FROM services WHERE name = ?').get(serviceName);
  if (existing) return;

  const displayName = serviceName
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  const id = `svc-${serviceName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  db.prepare(
    `INSERT OR IGNORE INTO services (id, name, display_name, tier, description, is_simulated, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    serviceName,
    displayName || serviceName,
    'service',
    isSimulated ? 'Simulated observability service' : 'Registered via metric ingestion',
    isSimulated,
    new Date().toISOString()
  );
}
