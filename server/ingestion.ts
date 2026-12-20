import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { ensureServiceExists } from './db.ts';
import type { MetricRow } from './types.ts';

export const MAX_RECORDS_PER_UPLOAD = 10000;

export const MetricInputSchema = z.object({
  timestamp: z
    .string()
    .min(1, 'timestamp is required')
    .refine((val) => !Number.isNaN(Date.parse(val)), 'invalid timestamp format'),
  service_name: z
    .string()
    .trim()
    .min(1, 'service_name is required')
    .max(64, 'service_name too long')
    .regex(/^[a-zA-Z0-9._-]+$/, 'service_name may only contain letters, numbers, dots, underscores, or hyphens'),
  cpu_usage: z.coerce.number().finite().min(0, 'cpu_usage must be >= 0').max(100, 'cpu_usage must be <= 100'),
  memory_usage: z.coerce.number().finite().min(0, 'memory_usage must be >= 0').max(100, 'memory_usage must be <= 100'),
  request_latency: z.coerce.number().finite().min(0, 'request_latency must be >= 0').max(600000, 'request_latency out of range'),
  error_rate: z.coerce.number().finite().min(0, 'error_rate must be >= 0').max(100, 'error_rate must be <= 100'),
  request_count: z.coerce.number().finite().min(0, 'request_count must be >= 0').max(100000000, 'request_count out of range'),
  network_usage: z.coerce.number().finite().min(0, 'network_usage must be >= 0').max(1000000, 'network_usage out of range'),
});

export interface InvalidRecord {
  rowNumber: number;
  raw: Record<string, unknown>;
  errors: string[];
}

export interface DuplicateRecord {
  rowNumber: number;
  timestamp: string;
  service_name: string;
  reason: 'duplicate_in_batch' | 'already_in_database';
}

export interface ValidationReport {
  format: 'csv' | 'json' | 'jsonl' | 'manual';
  totalRecords: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  preview: MetricRow[];
  invalidRecords: InvalidRecord[];
  duplicateRecords: DuplicateRecord[];
  validRecords: MetricRow[];
  truncated: boolean;
}

/**
 * RFC-4180 aware CSV line splitter (never uses eval or dynamic code execution).
 */
function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function parseRawPayload(
  rawText: string,
  format: 'csv' | 'json' | 'jsonl'
): { records: Array<Record<string, unknown>>; parseErrors: string[]; truncated: boolean } {
  const parseErrors: string[] = [];
  let records: Array<Record<string, unknown>> = [];
  let truncated = false;

  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return { records: [], parseErrors: ['Input content is empty.'], truncated: false };
  }

  if (format === 'csv') {
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) {
      return {
        records: [],
        parseErrors: ['CSV must include a header row and at least one data row.'],
        truncated: false,
      };
    }
    const headers = parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
    const dataLines = lines.slice(1);
    if (dataLines.length > MAX_RECORDS_PER_UPLOAD) {
      truncated = true;
    }
    const limited = dataLines.slice(0, MAX_RECORDS_PER_UPLOAD);
    for (const line of limited) {
      const cells = parseCsvLine(line);
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < headers.length; i++) {
        obj[headers[i]] = cells[i] ?? '';
      }
      records.push(obj);
    }
  } else if (format === 'json') {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { records?: unknown }).records)
        ? (parsed as { records: unknown[] }).records
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { metrics?: unknown }).metrics)
        ? (parsed as { metrics: unknown[] }).metrics
        : [parsed];

      if (arr.length > MAX_RECORDS_PER_UPLOAD) {
        truncated = true;
      }
      records = arr
        .slice(0, MAX_RECORDS_PER_UPLOAD)
        .filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object' && !Array.isArray(item));

      if (records.length === 0) {
        parseErrors.push('JSON payload did not contain any metric objects.');
      }
    } catch (err) {
      parseErrors.push(`Invalid JSON: ${(err as Error).message}`);
    }
  } else if (format === 'jsonl') {
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length > MAX_RECORDS_PER_UPLOAD) {
      truncated = true;
    }
    const limited = lines.slice(0, MAX_RECORDS_PER_UPLOAD);
    limited.forEach((line, idx) => {
      try {
        const parsed = JSON.parse(line) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          records.push(parsed as Record<string, unknown>);
        } else {
          parseErrors.push(`Line ${idx + 1} is not a JSON object.`);
        }
      } catch {
        parseErrors.push(`Line ${idx + 1} failed JSON parsing.`);
      }
    });
  }

  return { records, parseErrors, truncated };
}

export function validateMetricRecords(
  db: DatabaseSync,
  rawRecords: Array<Record<string, unknown>>,
  format: 'csv' | 'json' | 'jsonl' | 'manual',
  options: { source?: string; isSimulated?: boolean; truncated?: boolean } = {}
): ValidationReport {
  const source = options.source ?? 'upload';
  const isSimulated = options.isSimulated ? 1 : 0;

  const validRecords: MetricRow[] = [];
  const invalidRecords: InvalidRecord[] = [];
  const duplicateRecords: DuplicateRecord[] = [];
  const seenKeys = new Set<string>();

  const existsStmt = db.prepare(
    'SELECT 1 FROM metrics WHERE timestamp = ? AND service_name = ? LIMIT 1'
  );

  rawRecords.forEach((raw, idx) => {
    const rowNumber = idx + 1;
    const parsed = MetricInputSchema.safeParse(raw);
    if (!parsed.success) {
      invalidRecords.push({
        rowNumber,
        raw,
        errors: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'row'}: ${issue.message}`),
      });
      return;
    }

    const normalizedTs = new Date(parsed.data.timestamp).toISOString();
    const key = `${normalizedTs}|${parsed.data.service_name}`;

    if (seenKeys.has(key)) {
      duplicateRecords.push({
        rowNumber,
        timestamp: normalizedTs,
        service_name: parsed.data.service_name,
        reason: 'duplicate_in_batch',
      });
      return;
    }

    const inDb = existsStmt.get(normalizedTs, parsed.data.service_name);
    if (inDb) {
      duplicateRecords.push({
        rowNumber,
        timestamp: normalizedTs,
        service_name: parsed.data.service_name,
        reason: 'already_in_database',
      });
      return;
    }

    seenKeys.add(key);
    validRecords.push({
      timestamp: normalizedTs,
      service_name: parsed.data.service_name,
      cpu_usage: parsed.data.cpu_usage,
      memory_usage: parsed.data.memory_usage,
      request_latency: parsed.data.request_latency,
      error_rate: parsed.data.error_rate,
      request_count: parsed.data.request_count,
      network_usage: parsed.data.network_usage,
      source,
      is_simulated: isSimulated,
    });
  });

  return {
    format,
    totalRecords: rawRecords.length,
    validCount: validRecords.length,
    invalidCount: invalidRecords.length,
    duplicateCount: duplicateRecords.length,
    preview: validRecords.slice(0, 25),
    invalidRecords: invalidRecords.slice(0, 50),
    duplicateRecords: duplicateRecords.slice(0, 50),
    validRecords,
    truncated: Boolean(options.truncated),
  };
}

export function commitValidatedMetrics(
  db: DatabaseSync,
  report: ValidationReport,
  meta: { filename: string; source: string; isSimulated: boolean }
): { ingestionId: string; inserted: MetricRow[] } {
  const ingestionId = `ing-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  const errorSummary =
    report.invalidCount > 0
      ? `${report.invalidCount} invalid row(s) skipped. First: ${report.invalidRecords[0]?.errors.join('; ') ?? ''}`
      : '';

  const status =
    report.validCount === 0 && report.invalidCount > 0
      ? 'failed'
      : report.invalidCount > 0 || report.duplicateCount > 0
      ? 'partial'
      : 'completed';

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO ingestion_history
       (id, filename, format, total_records, valid_records, invalid_records, duplicate_records, source, is_simulated, status, error_summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      ingestionId,
      meta.filename.slice(0, 128),
      report.format,
      report.totalRecords,
      report.validCount,
      report.invalidCount,
      report.duplicateCount,
      meta.source,
      meta.isSimulated ? 1 : 0,
      status,
      errorSummary,
      now
    );

    const insertStmt = db.prepare(
      `INSERT OR IGNORE INTO metrics
       (timestamp, service_name, cpu_usage, memory_usage, request_latency, error_rate, request_count, network_usage, source, is_simulated, ingestion_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const inserted: MetricRow[] = [];
    for (const row of report.validRecords) {
      ensureServiceExists(db, row.service_name, meta.isSimulated ? 1 : 0);
      const result = insertStmt.run(
        row.timestamp,
        row.service_name,
        row.cpu_usage,
        row.memory_usage,
        row.request_latency,
        row.error_rate,
        row.request_count,
        row.network_usage,
        meta.source,
        meta.isSimulated ? 1 : 0,
        ingestionId,
        now
      );
      if (Number(result.changes) > 0) {
        inserted.push({ ...row, ingestion_id: ingestionId, created_at: now });
      }
    }

    db.exec('COMMIT');
    return { ingestionId, inserted };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function detectFormatFromFilename(filename: string, rawText?: string): 'csv' | 'json' | 'jsonl' {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.jsonl') || lower.endsWith('.ndjson')) return 'jsonl';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.csv')) return 'csv';
  if (rawText) {
    const trimmed = rawText.trim();
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      if (trimmed.includes('\n{') && !trimmed.startsWith('[')) return 'jsonl';
      return 'json';
    }
  }
  return 'csv';
}
