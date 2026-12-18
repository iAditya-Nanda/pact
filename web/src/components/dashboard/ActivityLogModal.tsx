"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Activity, CheckCircle2, Clock, RefreshCw, RotateCcw, XCircle } from "lucide-react";

interface TraceItem {
  trace_id: string;
  root_name?: string;
  status: string;
  duration_ms: number;
  start_time: string;
}

interface SystemMetrics {
  total_runs: number;
  success_rate_percent: number;
  average_latency_ms: number;
  total_tool_calls: number;
  active_threats_blocked: number;
}

interface ActivityLogModalProps {
  isOpen: boolean;
  onClose: () => void;
  getAuthHeaders: () => Promise<Record<string, string>>;
}

export const ActivityLogModal: React.FC<ActivityLogModalProps> = ({
  isOpen,
  onClose,
  getAuthHeaders,
}) => {
  const [traces, setTraces] = useState<TraceItem[]>([]);
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [loading, setLoading] = useState(false);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/audit", { headers });
      if (res.ok) {
        const data = await res.json();
        setTraces(Array.isArray(data.traces) ? data.traces : []);
        setMetrics(data.metrics || null);
      }
    } finally {
      setLoading(false);
    }
  }, [getAuthHeaders]);

  useEffect(() => {
    if (!isOpen) return;
    const timer = setTimeout(() => {
      setBanner(null);
      void loadAudit();
    }, 0);
    return () => clearTimeout(timer);
  }, [isOpen, loadAudit]);

  const handleRollback = async (runId: string) => {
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
        setBanner(`Run ${runId}: ${data.status} (${data.reverted_count} action(s)).`);
      } else {
        setBanner(`Rollback note for ${runId}: ${data.error || "No reversible actions"}`);
      }
    } finally {
      setRevertingId(null);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Agent Activity & Audit Log" maxWidth="lg">
      <div className="space-y-4 text-left text-xs">
        {metrics && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="p-2.5 rounded-xl bg-[#f8fafd] dark:bg-[#282a2f] border border-[#e0e3e7] dark:border-[#34373d]">
              <div className="text-3xs text-[#747775] dark:text-[#8e9099]">Total Runs</div>
              <div className="text-base font-extrabold text-[#1f1f1f] dark:text-white">
                {metrics.total_runs}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-[#f8fafd] dark:bg-[#282a2f] border border-[#e0e3e7] dark:border-[#34373d]">
              <div className="text-3xs text-[#747775] dark:text-[#8e9099]">Success Rate</div>
              <div className="text-base font-extrabold text-[#1e8e3e] dark:text-[#81c995]">
                {metrics.success_rate_percent}%
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-[#f8fafd] dark:bg-[#282a2f] border border-[#e0e3e7] dark:border-[#34373d]">
              <div className="text-3xs text-[#747775] dark:text-[#8e9099]">Tool Calls</div>
              <div className="text-base font-extrabold text-[#0b57d0] dark:text-[#a8c7fa]">
                {metrics.total_tool_calls}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-[#f8fafd] dark:bg-[#282a2f] border border-[#e0e3e7] dark:border-[#34373d]">
              <div className="text-3xs text-[#747775] dark:text-[#8e9099]">Threats Blocked</div>
              <div className="text-base font-extrabold text-[#c5221f] dark:text-[#f28b82]">
                {metrics.active_threats_blocked}
              </div>
            </div>
          </div>
        )}

        {banner && (
          <div className="p-2.5 rounded-xl bg-[#e8f0fe] dark:bg-[#004a77] text-2xs font-medium text-[#041e49] dark:text-[#d3e3fd]">
            {banner}
          </div>
        )}

        <div className="flex items-center justify-between">
          <div className="font-bold text-[#1f1f1f] dark:text-white flex items-center gap-1.5">
            <Activity className="w-4 h-4 text-[#0b57d0] dark:text-[#a8c7fa]" />
            <span>Recent Execution Traces</span>
          </div>
          <button
            type="button"
            onClick={loadAudit}
            disabled={loading}
            className="px-2.5 py-1 rounded-lg border border-[#e0e3e7] dark:border-[#34373d] text-3xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>

        {traces.length === 0 ? (
          <div className="p-4 rounded-xl bg-[#f8fafd] dark:bg-[#282a2f] border border-[#e0e3e7] dark:border-[#34373d] text-2xs text-[#747775] dark:text-[#8e9099]">
            No execution traces recorded yet. Run a command in the Copilot to inspect tool calls here.
          </div>
        ) : (
          <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
            {traces.map((t) => (
              <div
                key={t.trace_id}
                className="p-2.5 rounded-xl bg-[#f8fafd] dark:bg-[#282a2f] border border-[#e0e3e7] dark:border-[#34373d] flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    {t.status === "ERROR" ? (
                      <XCircle className="w-3.5 h-3.5 text-[#c5221f] shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#1e8e3e] shrink-0" />
                    )}
                    <span className="font-mono text-2xs font-semibold text-[#1f1f1f] dark:text-white truncate">
                      {t.trace_id}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-3xs text-[#747775] dark:text-[#8e9099] mt-0.5">
                    <span className="inline-flex items-center gap-0.5">
                      <Clock className="w-3 h-3" />
                      {Math.round(t.duration_ms)} ms
                    </span>
                    <span>•</span>
                    <span>{t.status}</span>
                  </div>
                </div>
                {t.trace_id.startsWith("run_") && (
                  <button
                    type="button"
                    disabled={revertingId === t.trace_id}
                    onClick={() => handleRollback(t.trace_id)}
                    className="px-2.5 py-1 rounded-lg border border-[#e0e3e7] dark:border-[#34373d] bg-white dark:bg-[#1d1f24] hover:bg-[#f0f4f9] dark:hover:bg-[#34373d] text-3xs font-semibold flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>{revertingId === t.trace_id ? "Reverting..." : "Rollback"}</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
};
