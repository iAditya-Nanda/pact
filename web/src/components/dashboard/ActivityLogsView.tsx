"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Clock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { usePactEvents } from "@/lib/usePactEvents";

interface TraceItem {
  trace_id: string;
  root_name?: string;
  status: string;
  duration_ms: number;
  start_time: string;
}

interface SecurityEventItem {
  event_id?: string;
  event_type?: string;
  severity?: string;
  message?: string;
  created_at?: string;
  source?: string;
}

interface AuditEntry {
  audit_id?: string;
  run_id?: string;
  step_id?: string;
  tool_name?: string;
  status?: string;
  created_at?: string;
  payload?: Record<string, unknown>;
  result?: unknown;
  error?: string;
}

interface SystemMetrics {
  total_runs: number;
  success_rate_percent: number;
  average_latency_ms: number;
  total_tool_calls: number;
  active_threats_blocked: number;
}

interface ActivityLogsViewProps {
  getAuthHeaders: () => Promise<Record<string, string>>;
  onRefreshWorkspace?: () => void;
}

export const ActivityLogsView: React.FC<ActivityLogsViewProps> = ({
  getAuthHeaders,
  onRefreshWorkspace,
}) => {
  const [traces, setTraces] = useState<TraceItem[]>([]);
  const [securityEvents, setSecurityEvents] = useState<SecurityEventItem[]>([]);
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [filterTab, setFilterTab] = useState<"traces" | "errors" | "security">("traces");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [loading, setLoading] = useState(false);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const loadRunAudit = useCallback(
    async (runId: string) => {
      setSelectedRunId(runId);
      setLoadingAudit(true);
      try {
        const headers = await getAuthHeaders();
        const res = await fetch(
          `/api/audit?runId=${encodeURIComponent(runId)}`,
          { headers }
        );
        if (res.ok) {
          const data = await res.json();
          setAuditEntries(Array.isArray(data) ? data : []);
        } else {
          setAuditEntries([]);
        }
      } catch {
        setAuditEntries([]);
      } finally {
        setLoadingAudit(false);
      }
    },
    [getAuthHeaders]
  );

  const loadAuditOverview = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/audit", { headers });
      if (res.ok) {
        const data = await res.json();
        const nextTraces: TraceItem[] = Array.isArray(data.traces) ? data.traces : [];
        setTraces(nextTraces);
        setMetrics(data.metrics || null);
        setSecurityEvents(
          Array.isArray(data.securityEvents) ? data.securityEvents : []
        );
        if (nextTraces.length > 0 && !selectedRunId) {
          void loadRunAudit(nextTraces[0].trace_id);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [getAuthHeaders, loadRunAudit, selectedRunId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadAuditOverview();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadAuditOverview]);

  usePactEvents({
    getAuthHeaders,
    onEvent: (evt) => {
      if (evt.event === "audit_update" || evt.event === "proactive_alert") {
        void loadAuditOverview();
        const payload = evt.data as { run_id?: string } | null;
        if (payload?.run_id && payload.run_id === selectedRunId) {
          void loadRunAudit(selectedRunId);
        }
      }
    },
  });

  const handleRollback = async (runId: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setRevertingId(runId);
    setBanner(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/actions/rollback", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ run_id: runId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setBanner(`Run ${runId}: ${data.status} (${data.reverted_count} action(s) reverted).`);
        await loadAuditOverview();
        if (selectedRunId === runId) {
          await loadRunAudit(runId);
        }
        onRefreshWorkspace?.();
      } else {
        setBanner(`Rollback note for ${runId}: ${data.error || "No reversible actions"}`);
      }
    } finally {
      setRevertingId(null);
    }
  };

  const displayedTraces =
    filterTab === "errors"
      ? traces.filter((t) => t.status === "ERROR" || t.status === "FAILED")
      : traces;

  return (
    <div className="h-full flex flex-col bg-[#f4f7fb] dark:bg-[#0c0d10] text-[#0f172a] dark:text-[#e2e8f0] overflow-hidden">
      {/* Top Header */}
      <div className="px-7 lg:px-9 pt-5 pb-3 flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0f172a] dark:text-[#f8fafc] leading-tight">
            Activity &amp; Logs
          </h1>
          <p className="text-sm text-[#64748b] dark:text-[#94a3b8]">
            Execution traces, audit records, sanitizer events, and 1-click rollback
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadAuditOverview()}
          disabled={loading}
          className="px-3.5 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#12151c] hover:bg-[#f8fafc] text-sm font-medium text-[#334155] dark:text-[#cbd5e1] flex items-center gap-2 cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Underline Tab Bar */}
      <div className="px-7 lg:px-9 border-b border-[#e2e8f0] dark:border-white/[0.08] flex items-center gap-6 text-sm shrink-0">
        <button
          type="button"
          onClick={() => setFilterTab("traces")}
          className={`py-2.5 border-b-2 font-medium transition-colors cursor-pointer ${
            filterTab === "traces"
              ? "border-[#2563eb] text-[#1d4ed8] dark:text-[#60a5fa]"
              : "border-transparent text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white"
          }`}
        >
          All Traces ({traces.length})
        </button>

        <button
          type="button"
          onClick={() => setFilterTab("errors")}
          className={`py-2.5 border-b-2 font-medium transition-colors cursor-pointer ${
            filterTab === "errors"
              ? "border-[#2563eb] text-[#1d4ed8] dark:text-[#60a5fa]"
              : "border-transparent text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white"
          }`}
        >
          Failures ({traces.filter((t) => t.status === "ERROR" || t.status === "FAILED").length})
        </button>

        <button
          type="button"
          onClick={() => setFilterTab("security")}
          className={`py-2.5 border-b-2 font-medium transition-colors cursor-pointer ${
            filterTab === "security"
              ? "border-[#2563eb] text-[#1d4ed8] dark:text-[#60a5fa]"
              : "border-transparent text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white"
          }`}
        >
          Security Events ({securityEvents.length})
        </button>
      </div>

      {/* Body Workspace */}
      <div className="flex-1 px-7 lg:px-9 py-5 flex flex-col gap-5 min-h-0 overflow-hidden">
        {/* Metrics Summary Row */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 shrink-0">
          <div className="p-4 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c]">
            <div className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">Total Runs</div>
            <div className="text-2xl font-bold text-[#0f172a] dark:text-white mt-1 tabular-nums">
              {metrics?.total_runs ?? traces.length}
            </div>
          </div>

          <div className="p-4 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c]">
            <div className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">Success Rate</div>
            <div className="text-2xl font-bold text-emerald-700 dark:text-emerald-400 mt-1 tabular-nums">
              {metrics ? `${metrics.success_rate_percent.toFixed(0)}%` : "—"}
            </div>
          </div>

          <div className="p-4 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c]">
            <div className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">Avg Latency</div>
            <div className="text-2xl font-bold text-[#0f172a] dark:text-white mt-1 tabular-nums">
              {metrics ? `${Math.round(metrics.average_latency_ms)} ms` : "—"}
            </div>
          </div>

          <div className="p-4 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c]">
            <div className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">Threats Blocked</div>
            <div className="text-2xl font-bold text-[#0f172a] dark:text-white mt-1 tabular-nums">
              {metrics?.active_threats_blocked ?? securityEvents.length}
            </div>
          </div>
        </div>

        {banner && (
          <div className="px-4 py-3 rounded-xl border border-[#2563eb]/30 bg-[#eff6ff] dark:bg-[#1e293b] text-sm font-medium text-[#1d4ed8] dark:text-[#93c5fd] shrink-0">
            {banner}
          </div>
        )}

        {/* Main 2-Column Split: Left Trace / Security List | Right Audit Trail Inspector */}
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-6 min-h-0 overflow-hidden">
          {/* Left Panel */}
          <section
            aria-label="Execution Traces List"
            className="lg:col-span-7 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] flex flex-col min-h-0 overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-[#f1f5f9] dark:border-white/[0.06] flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0f172a] dark:text-white">
                {filterTab === "security" ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                ) : (
                  <Activity className="w-4 h-4 text-[#2563eb]" />
                )}
                <span>
                  {filterTab === "security"
                    ? "Security Sanitizer Events"
                    : "Recent Execution Runs"}
                </span>
              </div>
              <span className="text-xs text-[#64748b] dark:text-[#94a3b8]">
                Click a run to inspect audit steps
              </span>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#f1f5f9] dark:divide-white/[0.06]">
              {filterTab === "security" ? (
                securityEvents.length > 0 ? (
                  securityEvents.map((ev, i) => (
                    <div key={ev.event_id || i} className="px-5 py-4 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold text-[#0f172a] dark:text-white">
                          <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0" />
                          <span>{ev.event_type || "Security Check"}</span>
                        </div>
                        <span className="text-xs text-[#64748b] dark:text-[#94a3b8]">
                          {ev.severity || "INFO"}
                        </span>
                      </div>
                      {ev.message && (
                        <p className="text-xs text-[#64748b] dark:text-[#94a3b8]">
                          {ev.message}
                        </p>
                      )}
                      {ev.created_at && (
                        <div className="text-[11px] font-mono text-[#94a3b8]">
                          {ev.created_at}
                        </div>
                      )}
                    </div>
                  ))
                ) : (
                  <div className="p-8 text-center text-sm text-[#64748b] dark:text-[#94a3b8]">
                    No security threats or injection events recorded.
                  </div>
                )
              ) : displayedTraces.length > 0 ? (
                displayedTraces.map((t) => {
                  const isSelected = selectedRunId === t.trace_id;
                  const isError = t.status === "ERROR" || t.status === "FAILED";
                  return (
                    <div
                      key={t.trace_id}
                      onClick={() => void loadRunAudit(t.trace_id)}
                      className={`px-5 py-3.5 flex items-center justify-between gap-4 cursor-pointer transition-colors ${
                        isSelected
                          ? "bg-[#eff6ff]/70 dark:bg-[#1e293b]/60"
                          : "hover:bg-[#f8fafc] dark:hover:bg-white/[0.025]"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          {isError ? (
                            <XCircle className="w-4 h-4 text-rose-500 shrink-0" />
                          ) : (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          )}
                          <span className="font-mono text-sm font-semibold text-[#0f172a] dark:text-white truncate">
                            {t.trace_id}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 text-xs text-[#64748b] dark:text-[#94a3b8] mt-1">
                          {t.root_name && <span className="truncate">{t.root_name}</span>}
                          <span className="inline-flex items-center gap-1 tabular-nums">
                            <Clock className="w-3 h-3" />
                            {Math.round(t.duration_ms)} ms
                          </span>
                          <span>{t.status}</span>
                        </div>
                      </div>

                      {t.trace_id.startsWith("run_") && (
                        <button
                          type="button"
                          disabled={revertingId === t.trace_id}
                          onClick={(e) => void handleRollback(t.trace_id, e)}
                          className="px-3 py-1.5 rounded-lg border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#161920] hover:bg-[#f8fafc] text-xs font-medium text-[#334155] dark:text-[#cbd5e1] flex items-center gap-1.5 cursor-pointer shrink-0"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>{revertingId === t.trace_id ? "Reverting..." : "Rollback"}</span>
                        </button>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="p-8 text-center text-sm text-[#64748b] dark:text-[#94a3b8]">
                  No execution traces recorded yet. Run a command in PACT Hub to inspect traces and audit steps here.
                </div>
              )}
            </div>
          </section>

          {/* Right Panel: Run Audit Trail Inspector */}
          <aside
            aria-label="Run Audit Inspector"
            className="lg:col-span-5 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] flex flex-col min-h-0 overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-[#f1f5f9] dark:border-white/[0.06] flex items-center justify-between gap-2 shrink-0">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-[#0f172a] dark:text-white">
                  Run Audit Inspector
                </h2>
                <p className="text-xs font-mono text-[#64748b] dark:text-[#94a3b8] truncate">
                  {selectedRunId || "No run selected"}
                </p>
              </div>
              {selectedRunId && selectedRunId.startsWith("run_") && (
                <button
                  type="button"
                  disabled={revertingId === selectedRunId}
                  onClick={() => void handleRollback(selectedRunId)}
                  className="px-3 py-1.5 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] disabled:opacity-50 text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{revertingId === selectedRunId ? "Reverting..." : "Undo Run"}</span>
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {loadingAudit ? (
                <div className="text-sm text-[#64748b] dark:text-[#94a3b8]">
                  Loading audit steps...
                </div>
              ) : auditEntries.length > 0 ? (
                auditEntries.map((entry, idx) => (
                  <div
                    key={entry.audit_id || idx}
                    className="p-3.5 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <code className="font-mono font-semibold text-[#0f172a] dark:text-white">
                        {entry.tool_name || entry.step_id || `Step ${idx + 1}`}
                      </code>
                      <span className="font-medium text-[#475569] dark:text-[#cbd5e1]">
                        {entry.status || "RECORDED"}
                      </span>
                    </div>
                    {entry.error && (
                      <div className="text-rose-600 dark:text-rose-400">{entry.error}</div>
                    )}
                    {entry.payload && (
                      <pre className="p-2.5 rounded-lg bg-white dark:bg-[#0d0f14] border border-[#e2e8f0] dark:border-white/[0.08] text-[11px] font-mono overflow-x-auto text-[#0f172a] dark:text-[#e2e8f0]">
                        {JSON.stringify(entry.payload, null, 2)}
                      </pre>
                    )}
                  </div>
                ))
              ) : (
                <div className="py-8 text-center text-sm text-[#64748b] dark:text-[#94a3b8]">
                  {selectedRunId
                    ? "No tool mutation audit records found for this run."
                    : "Select an execution run on the left to view its audit trail."}
                </div>
              )}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
};
