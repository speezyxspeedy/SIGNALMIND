import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { useRealtime } from './hooks/useRealtime';
import { AlertsPage } from './pages/AlertsPage';
import { AnomaliesPage } from './pages/AnomaliesPage';
import { CorrelationsPage } from './pages/CorrelationsPage';
import { ForecastingPage } from './pages/ForecastingPage';
import { IncidentsPage } from './pages/IncidentsPage';
import { IngestionPage } from './pages/IngestionPage';
import { OverviewPage } from './pages/OverviewPage';
import { ReportsPage } from './pages/ReportsPage';
import { ServiceMapPage } from './pages/ServiceMapPage';

export default function App() {
  const { wsStatus, simulator, setSimulator, revision, notices, dismissNotice } = useRealtime();

  return (
    <BrowserRouter>
      <Layout
        wsStatus={wsStatus}
        simulator={simulator}
        onSimulatorChange={setSimulator}
        notices={notices}
        onDismissNotice={dismissNotice}
      >
        <Routes>
          <Route path="/" element={<OverviewPage revision={revision} />} />
          <Route path="/anomalies" element={<AnomaliesPage revision={revision} />} />
          <Route path="/incidents" element={<IncidentsPage revision={revision} />} />
          <Route path="/correlations" element={<CorrelationsPage revision={revision} />} />
          <Route path="/service-map" element={<ServiceMapPage revision={revision} />} />
          <Route path="/forecasting" element={<ForecastingPage revision={revision} />} />
          <Route path="/ingestion" element={<IngestionPage revision={revision} />} />
          <Route path="/alerts" element={<AlertsPage revision={revision} />} />
          <Route path="/reports" element={<ReportsPage revision={revision} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Layout>
    </BrowserRouter>
  );
}
