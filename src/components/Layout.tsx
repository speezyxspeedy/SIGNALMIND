import { useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Bell,
  FileDown,
  GitBranch,
  LayoutDashboard,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  TrendingUp,
  UploadCloud,
  X,
} from 'lucide-react';
import type { WsStatus } from '../hooks/useRealtime';
import type { RealtimeNotice, SimulatorState } from '../types';
import { SimulatorBar } from './SimulatorBar';

interface LayoutProps {
  children: ReactNode;
  wsStatus: WsStatus;
  simulator: SimulatorState;
  onSimulatorChange: (next: SimulatorState) => void;
  notices: RealtimeNotice[];
  onDismissNotice: (id: string) => void;
}

const NAV_ITEMS = [
  { to: '/', label: 'Overview', icon: LayoutDashboard },
  { to: '/anomalies', label: 'Anomaly Explorer', icon: AlertTriangle },
  { to: '/incidents', label: 'Incidents', icon: Activity },
  { to: '/correlations', label: 'Correlations', icon: GitBranch },
  { to: '/service-map', label: 'Service Map', icon: Network },
  { to: '/forecasting', label: 'Forecasting Lab', icon: TrendingUp },
  { to: '/ingestion', label: 'Data Ingestion', icon: UploadCloud },
  { to: '/alerts', label: 'Alert Rules', icon: Bell },
  { to: '/reports', label: 'Reports', icon: FileDown },
];

const PAGE_TITLES: Record<string, string> = {
  '/': 'Overview',
  '/anomalies': 'Anomaly Explorer',
  '/incidents': 'Incident Investigation',
  '/correlations': 'Correlation Intelligence',
  '/service-map': 'Service Health Map',
  '/forecasting': 'Forecasting Lab',
  '/ingestion': 'Metrics Ingestion',
  '/alerts': 'Alert Management',
  '/reports': 'Report Generation',
};

export function Layout({
  children,
  wsStatus,
  simulator,
  onSimulatorChange,
  notices,
  onDismissNotice,
}: LayoutProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [showSimBar, setShowSimBar] = useState(false);
  const location = useLocation();

  const currentTitle = PAGE_TITLES[location.pathname] ?? 'Overview';

  const wsLabel =
    wsStatus === 'connected'
      ? 'Stream connected'
      : wsStatus === 'reconnecting'
      ? 'Reconnecting'
      : wsStatus === 'connecting'
      ? 'Connecting'
      : 'Disconnected';

  const wsColor =
    wsStatus === 'connected'
      ? 'bg-[#22C55E]'
      : wsStatus === 'reconnecting' || wsStatus === 'connecting'
      ? 'bg-[#EAB308]'
      : 'bg-[#EF4444]';

  return (
    <div className="flex min-h-screen w-full bg-[#0A0B0D] text-[#F1F3F5]">
      {/* Mobile backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/60 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex flex-col border-r border-[#22262E] bg-[#111317] transition-transform duration-200 lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        } ${collapsed ? 'w-16' : 'w-60'}`}
      >
        <div className="flex h-14 items-center justify-between border-b border-[#22262E] px-4">
          {!collapsed && (
            <NavLink
              to="/"
              className="flex items-center gap-2 text-sm font-semibold tracking-tight text-[#F1F3F5] whitespace-nowrap shrink-0"
            >
              <svg viewBox="0 0 24 24" className="h-5 w-5 text-[#3B82F6] shrink-0" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M3 12h4l3-7 4 14 3-7h4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>SIGNALMIND</span>
            </NavLink>
          )}
          {collapsed && (
            <NavLink to="/" aria-label="SIGNALMIND home" className="mx-auto text-[#3B82F6]">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M3 12h4l3-7 4 14 3-7h4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </NavLink>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="hidden lg:inline-flex rounded p-1 text-[#6C7483] hover:bg-[#1C2028] hover:text-[#F1F3F5]"
          >
            {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-2 py-3 space-y-0.5">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              onClick={() => setMobileOpen(false)}
              title={collapsed ? label : undefined}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-md px-3 py-2 text-[13px] font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-[#1C2028] text-[#F1F3F5]'
                    : 'text-[#9BA3B0] hover:bg-[#16191F] hover:text-[#F1F3F5]'
                } ${collapsed ? 'justify-center px-2' : ''}`
              }
            >
              <Icon className="h-4 w-4 shrink-0" />
              {!collapsed && <span className="truncate">{label}</span>}
            </NavLink>
          ))}
        </nav>

        {!collapsed && (
          <div className="border-t border-[#22262E] px-4 py-3 text-[11px] text-[#6C7483] leading-relaxed">
            <div className="font-medium text-[#9BA3B0]">Local SQLite Workspace</div>
            <div>Seeded records are clearly labelled simulated data.</div>
          </div>
        )}
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-[#22262E] bg-[#0A0B0D]/95 px-6 backdrop-blur">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden rounded-md border border-[#22262E] p-1.5 text-[#9BA3B0] hover:text-[#F1F3F5]"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-[#6C7483] hidden sm:inline whitespace-nowrap">SIGNALMIND</span>
              <span className="text-[#3E4552] hidden sm:inline" aria-hidden="true">/</span>
              <span className="font-semibold text-[#F1F3F5] truncate">{currentTitle}</span>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            {/* Real WebSocket connection state */}
            <div className="hidden sm:flex items-center gap-2 text-xs text-[#9BA3B0] whitespace-nowrap shrink-0">
              <span className={`h-2 w-2 rounded-full ${wsColor}`} />
              <span>{wsLabel}</span>
            </div>

            <button
              type="button"
              onClick={() => setShowSimBar((s) => !s)}
              className={`inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                simulator.status === 'running'
                  ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#93C5FD]'
                  : 'border-[#2E3440] bg-[#16191F] text-[#F1F3F5] hover:bg-[#1C2028]'
              }`}
            >
              <Radio className="h-3.5 w-3.5" />
              {simulator.status === 'running' ? 'Simulator Running' : 'Simulator'}
            </button>
          </div>
        </header>

        {showSimBar && (
          <SimulatorBar
            simulator={simulator}
            onUpdate={onSimulatorChange}
            onClose={() => setShowSimBar(false)}
          />
        )}

        {/* Live event notices */}
        {notices.length > 0 && (
          <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-80 max-w-[calc(100vw-2rem)]">
            {notices.map((n) => (
              <div
                key={n.id}
                className="flex items-start justify-between gap-3 rounded-md border border-[#2E3440] bg-[#16191F] px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className={`font-semibold ${n.severity === 'critical' ? 'text-[#EF4444]' : n.severity === 'high' ? 'text-[#F97316]' : 'text-[#F1F3F5]'}`}>
                    {n.title}
                  </div>
                  <div className="mt-0.5 text-[#9BA3B0] truncate">{n.detail}</div>
                </div>
                <button
                  type="button"
                  onClick={() => onDismissNotice(n.id)}
                  aria-label="Dismiss notification"
                  className="text-[#6C7483] hover:text-[#F1F3F5]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <main className="flex-1 p-6">{children}</main>
      </div>
    </div>
  );
}
