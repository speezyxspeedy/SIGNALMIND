# SIGNALMIND

**Detect the unusual. Understand the impact. Prevent the incident.**

SIGNALMIND is a full-stack production observability and statistical anomaly intelligence platform built with React, TypeScript, Tailwind CSS, Recharts, React Flow, Express, SQLite, and WebSockets.

> **Runtime Note:** To run cleanly on port 3000 inside this Node.js runtime environment, the backend, analytics engines, WebSocket server, and SQLite layer are implemented in TypeScript on Node.js (`node:sqlite`, Express, `ws`, `pdfkit`, `zod`) rather than FastAPI/Python. Every statistical algorithm—Z-Score, Rolling Moving Average, IQR, Multivariate Isolation Forest, Pearson correlation, and Holt damped-trend exponential smoothing—is implemented natively with real math and zero mock/random anomaly labels.

## Features

- **Overview Dashboard**: 8 KPI metric cards, 6 time-series and distribution charts (CPU, Memory, Latency, Error Rate, Anomaly Frequency, Service Health Comparison), recent anomalies, most affected services, latest incidents, and system activity timeline.
- **Metrics Ingestion Engine**: Safe CSV, JSON, and JSONL file upload or paste with Zod schema validation, preview before import, invalid-row diagnostics, in-batch and database duplicate detection, manual single-metric entry, built-in demo batch generator, ingestion history, and filterable metric browser.
- **Anomaly Detection Engine**:
  - **Z-Score** (with MAD-scaled robust dispersion fallback)
  - **Rolling Moving Average** (trailing window mean ± σ)
  - **Interquartile Range (IQR)** statistical fence outliers
  - **Multivariate Isolation Forest** (binary isolation trees, Euler-Mascheroni path-length normalization, top contributing feature attribution)
- **Anomaly Explorer**: Full search, severity/service/metric/algorithm/status/date-range filters, sorting, contextual ±90m chart, detection explanation, acknowledge/resolve lifecycle, related anomalies, and investigation notes.
- **Correlation Intelligence**: Interactive Pearson correlation matrix heatmap, click-to-compare scatter plot, strongest metric pairs, and timestamp-aligned cross-service correlation table (with explicit correlation ≠ causation notice).
- **Incident Investigation**: Automatic clustering of related anomalies using time proximity, service dependency proximity, metrics, and severity, plus manual incident creation, status workflow (`open` → `investigating` → `resolved`), metric charts, resolution summaries, and investigation timeline notes.
- **Service Health Map**: Interactive dependency graph powered by `@xyflow/react` displaying service health scores, latency, error rates, and anomaly counts.
- **Forecasting Lab**: Simple Moving Average and Holt damped-trend exponential smoothing with widening residual prediction intervals, MAE/RMSE metrics, and explicit model limitation disclosures.
- **Alert Management**: Create, edit, delete, enable/disable, and evaluate threshold and critical-anomaly rules with full alert event history and acknowledgements.
- **Real-Time Monitoring**: Live WebSocket stream (`/ws`) with automatic reconnection and an interactive demo telemetry simulator (Start, Pause, Stop, Emit 1 Tick, speed interval, anomaly injection patterns). All simulated records are explicitly marked as simulated.
- **Report Generation**: Downloadable real **PDF**, **JSON**, and **CSV** reports compiled directly from SQLite.

## Architecture

```
server.ts                     HTTP + WebSocket (/ws) + Vite/Static entry point on port 3000
server/
  db.ts                       SQLite schema (10 tables, foreign keys, indexes) via node:sqlite
  types.ts                    Shared backend types
  ingestion.ts                RFC-4180 CSV / JSON / JSONL parser, Zod validation, duplicate checks
  reports.ts                  PDF (pdfkit), JSON, and CSV report generators
  simulator.ts                Real-time simulated telemetry emitter with anomaly injection
  seed.ts                     Realistic 6-hour multi-service demo dataset (7 services, 504+ rows)
  app.ts                      Express REST API router
  analytics/
    anomalyEngine.ts          Z-Score, Moving Average, IQR, Isolation Forest
    correlationEngine.ts      Pearson correlation matrix & cross-service correlations
    incidentGrouper.ts        Automatic incident clustering engine
    forecastEngine.ts         SMA & Holt damped exponential smoothing
    alertEngine.ts            Rule evaluation & alert event persistence
src/
  App.tsx                     React Router configuration (9 views)
  hooks/useRealtime.ts        WebSocket client with auto-reconnect & live notices
  components/                 Layout, SeverityText, SimulatorBar
  pages/                      Overview, Anomalies, Incidents, Correlations, ServiceMap,
                              Forecasting, Ingestion, Alerts, Reports
tests/
  signalmind.test.ts          Automated test suite (Node test runner + tsx)
```

## Prerequisites

- **Node.js** `22.5+` (uses built-in `node:sqlite` — no native C++ build tools required)
- **npm** `10+`

## Environment Variables

Copy `.env.example` to `.env` if you want to override defaults (no external API keys are required to run SIGNALMIND):

| Variable | Default | Purpose |
| -------- | ------- | ------- |
| `PORT` | `3000` | HTTP and WebSocket server port |
| `DATABASE_PATH` | `data/signalmind.db` | SQLite database file path (use `:memory:` for tests) |
| `NODE_ENV` | `development` | Set to `production` to serve built assets from `dist/` |

## Getting Started

1. Install dependencies:
   ```bash
   npm install
   ```
2. Start the development server (automatically initializes SQLite at `data/signalmind.db` and seeds clearly labelled simulated telemetry on first launch):
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000` in your browser.
3. Run the automated test suite:
   ```bash
   node --import tsx --test tests/signalmind.test.ts
   ```
4. Type-check, build, and run in production mode:
   ```bash
   npm run lint
   npm run build
   NODE_ENV=production npm start
   ```

## Database Schema (SQLite)

Initialized automatically in `server/db.ts` with foreign keys, WAL mode, and indexes:

| Table | Purpose |
| ----- | ------- |
| `services` | Registered services, display metadata, tier, and simulated flag |
| `metrics` | Time-series samples (`UNIQUE(timestamp, service_name)`) |
| `anomalies` | Detected anomalies with expected ranges, algorithm, score, and explanation |
| `incidents` | Auto-grouped and manual incidents with severity, status, and resolution summary |
| `incident_anomalies` | Join table linking anomalies to incidents |
| `alert_rules` | Configurable threshold and critical-anomaly alert rules |
| `alert_events` | Triggered alert history with acknowledgement status |
| `ingestion_history` | Audit log of CSV, JSON, JSONL, manual, and demo imports |
| `investigation_notes` | Engineer notes attached to anomalies and incidents |
| `service_dependencies` | Directed dependency edges used by the Service Health Map and incident grouper |

## Metric Ingestion Schema

Accepted formats: `.csv`, `.json`, and `.jsonl` (max **5 MB** / **10,000 rows** per upload).

```csv
timestamp,service_name,cpu_usage,memory_usage,request_latency,error_rate,request_count,network_usage
2026-12-20T10:00:00Z,checkout-api,44.2,58.5,62.4,0.35,720,54.2
2026-12-20T10:05:00Z,checkout-api,92.8,71.2,248.0,4.80,940,128.4
```

## REST API Overview

| Method | Endpoint | Purpose |
| ------ | -------- | ------- |
| `GET` | `/api/health` | Server health, DB metric count, WS clients, simulator status |
| `GET` | `/api/dashboard` | KPIs, time-series, anomaly frequency, service health, timeline |
| `GET` | `/api/services` | Services with computed health scores & dependency edges |
| `GET` | `/api/metrics` | Query stored metrics by service, date range, and limit |
| `POST` | `/api/metrics/manual` | Insert a single validated metric sample |
| `POST` | `/api/ingestion/preview` | Validate CSV/JSON/JSONL file or payload before import |
| `POST` | `/api/ingestion/commit` | Commit validated records transactionally into SQLite |
| `POST` | `/api/ingestion/generate-demo` | Generate a clearly labelled simulated metric batch |
| `GET` | `/api/ingestion/history` | List previous ingestion batches |
| `POST` | `/api/anomalies/detect` | Run Z-Score, Moving Average, IQR, and Isolation Forest |
| `GET` | `/api/anomalies` | Filterable and sortable anomaly explorer query |
| `GET` | `/api/anomalies/:id` | Detailed anomaly with ±90m context series and notes |
| `PATCH` | `/api/anomalies/:id` | Update anomaly status (`open`/`acknowledged`/`resolved`) |
| `POST` | `/api/anomalies/:id/notes` | Add investigation note to anomaly |
| `GET` | `/api/correlations` | Pearson matrix, metric pairs, cross-service correlation |
| `GET` | `/api/incidents` | List incidents by status |
| `POST` | `/api/incidents/group` | Auto-group related anomalies into incidents |
| `POST` | `/api/incidents` | Create a manual incident |
| `GET` | `/api/incidents/:id` | Incident details, metric series, grouped anomalies, notes |
| `PATCH` | `/api/incidents/:id` | Update incident status, severity, or resolution summary |
| `POST` | `/api/incidents/:id/notes` | Add note to incident timeline |
| `GET` | `/api/forecast` | SMA & Holt damped-trend exponential smoothing forecast |
| `GET` | `/api/alerts` | List configured alert rules and triggered events |
| `POST` | `/api/alerts/rules` | Create alert rule |
| `PATCH` | `/api/alerts/rules/:id` | Edit or enable/disable alert rule |
| `DELETE` | `/api/alerts/rules/:id` | Delete alert rule |
| `POST` | `/api/alerts/evaluate` | Manually evaluate enabled rules against latest metrics |
| `PATCH` | `/api/alerts/events/:id/ack` | Acknowledge triggered alert event |
| `POST` | `/api/simulator/{start,pause,stop,configure,tick}` | Control live demo telemetry simulator |
| `GET` | `/api/reports/summary` | Live report preview summary |
| `GET` | `/api/reports/export?format={pdf,json,csv}` | Download full generated report |

### WebSocket Events (`ws://<host>:3000/ws`)

- `connection:init` — initial simulator state, connected client count, and server timestamp
- `metrics:ingested` — emitted whenever new metrics are imported or simulated
- `anomaly:detected` / `anomaly:updated` — live detection and status transitions
- `incident:created` / `incident:updated` — auto-grouped or manual incident lifecycle updates
- `alert:triggered` — emitted when an enabled rule matches incoming data
- `simulator:state` / `presence:count` — simulator state and active viewer count

## Limitations & Analytical Notes

- Statistical confidence and Isolation Forest scores represent relative deviation magnitudes, **not** calibrated probabilities.
- Pearson correlation identifies linear co-movement and does **not** prove causation.
- Moving average and Holt damped-trend exponential smoothing forecasts are short-horizon extrapolations, not guaranteed outcomes; they do not capture sudden deployments or weekly seasonality.
- Seeded telemetry and dependency edges are explicitly marked as simulated and do not represent live external monitoring connections.

## Security & Reliability

- All SQLite queries use parameterized prepared statements and strict column allowlists.
- File uploads are strictly constrained to 5 MB, extension-allowlisted (`.csv`, `.json`, `.jsonl`), row-capped (10,000 rows), parsed strictly as data (never executed), and validated with Zod.
- Malformed timestamps, out-of-bounds values, and duplicates are safely caught and surfaced in the preview report.
- WebSocket clients auto-reconnect with exponential backoff on disconnection.

## Screenshots

- Overview Dashboard (dark infrastructure console with KPIs and 6 live charts)
- Anomaly Explorer (multi-algorithm filtering and ±90m contextual inspection drawer)
- Incident Investigation (auto-grouped clusters, timelines, and resolution summaries)
- Service Health Map (interactive `@xyflow/react` dependency topology)
- Forecasting Lab (SMA & exponential smoothing with residual prediction intervals)
