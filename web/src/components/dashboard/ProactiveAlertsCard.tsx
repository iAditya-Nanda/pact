"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  RefreshCw,
  X,
} from "lucide-react";

export interface ProactiveAlertItem {
  alert_id: string;
  alert_type: string;
  severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL" | string;
  title: string;
  description: string;
  proposed_resolution?: string | null;
  status: string;
}

interface ProactiveAlertsCardProps {
  userId: string;
  variant?: "banner" | "card";
  getAuthHeaders: () => Promise<Record<string, string>>;
  onResolveWithAi: (prompt: string) => void;
}

export const ProactiveAlertsCard: React.FC<ProactiveAlertsCardProps> = ({
  userId,
  variant = "card",
  getAuthHeaders,
  onResolveWithAi,
}) => {
  const [alerts, setAlerts] = useState<ProactiveAlertItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadAlerts = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/alerts", { headers });
      if (res.ok) {
        const data = await res.json();
        setAlerts(Array.isArray(data) ? data : []);
      }
    } catch {
      setError("Agent alert feed unavailable.");
    } finally {
      setIsLoading(false);
    }
  }, [getAuthHeaders]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadAlerts();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadAlerts]);

  const handleScanNow = async () => {
    setIsScanning(true);
    setError(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/alerts", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "scan", userId }),
      });
      if (res.ok) {
        const data = await res.json();
        setAlerts(Array.isArray(data) ? data : []);
      } else {
        setError("Proactive scan could not reach agent backend.");
      }
    } catch {
      setError("Proactive scan failed.");
    } finally {
      setIsScanning(false);
    }
  };

  const handleDismiss = async (alertId: string) => {
    setAlerts((prev) => prev.filter((a) => a.alert_id !== alertId));
    try {
      const headers = await getAuthHeaders();
      await fetch("/api/alerts", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dismiss", alertId }),
      });
    } catch {
      // Reload if dismiss failed
      loadAlerts();
    }
  };

  const badgeClass = (severity: string) => {
    switch (severity) {
      case "CRITICAL":
        return "bg-[#fce8e6] dark:bg-[#3b1816] text-[#c5221f] dark:text-[#f28b82]";
      case "HIGH":
        return "bg-[#fef7e0] dark:bg-[#332a00] text-[#b06000] dark:text-[#fdd663]";
      default:
        return "bg-[#e8f0fe] dark:bg-[#004a77] text-[#0b57d0] dark:text-[#a8c7fa]";
    }
  };

  if (variant === "banner") {
    if (!isLoading && !error && alerts.length === 0) {
      return (
        <div className="flex items-center justify-between gap-4 px-5 py-3.5 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] text-sm">
          <div className="flex items-center gap-2.5 text-[#475569] dark:text-[#94a3b8]">
            <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>No scheduling conflicts or urgent blockers detected.</span>
          </div>
          <button
            type="button"
            onClick={handleScanNow}
            disabled={isScanning}
            className="text-sm font-medium text-[#2563eb] dark:text-[#60a5fa] hover:underline flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? "animate-spin" : ""}`} />
            <span>{isScanning ? "Checking..." : "Check schedule"}</span>
          </button>
        </div>
      );
    }

    return (
      <section
        aria-label="Schedule Alerts"
        className="rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-6 space-y-4"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              {alerts.length > 0
                ? `${alerts.length} Schedule Alert${alerts.length > 1 ? "s" : ""}`
                : error || "Checking schedule"}
            </span>
          </div>
          <button
            type="button"
            onClick={handleScanNow}
            disabled={isScanning}
            className="text-sm font-medium text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? "animate-spin" : ""}`} />
            <span>{isScanning ? "Checking..." : "Recheck"}</span>
          </button>
        </div>

        {error && (
          <div className="text-sm text-rose-600 dark:text-rose-400">{error}</div>
        )}

        {alerts.slice(0, 3).map((alert) => (
          <div key={alert.alert_id} className="space-y-3.5 pt-2 border-t border-[#f1f5f9] dark:border-white/[0.06] first:border-t-0 first:pt-0">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-[#0f172a] dark:text-[#f8fafc]">
                  {alert.title}
                </h3>
                {alert.description && (
                  <p className="text-sm text-[#64748b] dark:text-[#94a3b8] mt-1">
                    {alert.description}
                  </p>
                )}
              </div>
              <span className="text-xs font-medium uppercase text-[#64748b] dark:text-[#94a3b8] shrink-0">
                {alert.severity}
              </span>
            </div>

            {alert.proposed_resolution && (
              <div className="px-4 py-3 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] text-sm text-[#334155] dark:text-[#cbd5e1]">
                {alert.proposed_resolution}
              </div>
            )}

            <div className="flex items-center gap-3">
              {alert.proposed_resolution && (
                <button
                  type="button"
                  onClick={() =>
                    onResolveWithAi(
                      `${alert.proposed_resolution} (Context: ${alert.title})`
                    )
                  }
                  className="px-4 py-2 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-sm font-medium flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <span>Prepare Resolution</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => handleDismiss(alert.alert_id)}
                className="px-4 py-2 rounded-lg border border-[#cbd5e1] dark:border-white/[0.12] bg-white dark:bg-[#12151c] hover:bg-[#f8fafc] dark:hover:bg-white/[0.05] text-sm font-medium text-[#475569] dark:text-[#cbd5e1] cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        ))}
      </section>
    );
  }

  return (
    <section
      aria-label="Schedule Alerts"
      className="border border-black/[0.08] dark:border-white/[0.08] rounded-xl bg-white dark:bg-[#14161c] p-3.5 flex flex-col gap-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#111827] dark:text-white">
          <span>Alerts</span>
          {alerts.length > 0 && (
            <span className="text-3xs font-mono text-rose-500">({alerts.length})</span>
          )}
        </div>
        <button
          type="button"
          onClick={handleScanNow}
          disabled={isScanning}
          className="px-2.5 py-1 rounded-lg border border-black/[0.08] dark:border-white/[0.08] text-3xs font-medium text-[#374151] dark:text-[#d1d5db] flex items-center gap-1 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3 h-3 ${isScanning ? "animate-spin" : ""}`} />
          <span>{isScanning ? "Checking..." : "Check schedule"}</span>
        </button>
      </div>

      {error && (
        <div className="text-3xs text-rose-600 dark:text-rose-400">{error}</div>
      )}

      {isLoading && alerts.length === 0 ? (
        <div className="text-2xs text-[#6b7280] dark:text-[#9ca3af] py-1">
          Checking schedule...
        </div>
      ) : alerts.length === 0 ? (
        <div className="flex items-center gap-2 text-2xs text-[#6b7280] dark:text-[#9ca3af]">
          <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          <span>No schedule conflicts or blocking deadlines.</span>
        </div>
      ) : (
        <div className="space-y-2 max-h-40 overflow-y-auto pr-0.5">
          {alerts.slice(0, 4).map((alert) => (
            <div
              key={alert.alert_id}
              className="p-2.5 rounded-lg bg-[#f8fafc] dark:bg-[#1a1d24] border border-black/[0.06] dark:border-white/[0.07] space-y-1.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${badgeClass(
                        alert.severity
                      )}`}
                    >
                      {alert.severity}
                    </span>
                    <span className="text-xs font-medium text-[#111827] dark:text-white truncate">
                      {alert.title}
                    </span>
                  </div>
                  <p className="text-3xs text-[#6b7280] dark:text-[#9ca3af] mt-0.5 line-clamp-2">
                    {alert.description}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleDismiss(alert.alert_id)}
                  title="Dismiss alert"
                  aria-label={`Dismiss ${alert.title}`}
                  className="p-1 rounded-md text-[#6b7280] hover:text-[#111827] dark:hover:text-white cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {alert.proposed_resolution && (
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-black/[0.06] dark:border-white/[0.06]">
                  <span className="text-3xs text-[#4b5563] dark:text-[#9ca3af] truncate">
                    {alert.proposed_resolution}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      onResolveWithAi(
                        `${alert.proposed_resolution} (Context: ${alert.title})`
                      )
                    }
                    className="text-[11px] font-medium text-[#2563eb] dark:text-[#60a5fa] hover:underline shrink-0 cursor-pointer flex items-center gap-1"
                  >
                    <span>Resolve</span>
                    <ArrowRight className="w-2.5 h-2.5" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
