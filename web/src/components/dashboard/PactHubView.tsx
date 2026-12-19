"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowRight,
  ArrowUp,
  Check,
  Circle,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Activity,
  Trash2,
} from "lucide-react";
import {
  WorkspaceData,
  WorkspaceCalendarEvent,
  WorkspaceEmail,
  WorkspaceTask,
} from "@/lib/workspace-service";
import {
  CopilotFeed,
  ChatMessageItem,
  HitlApprovalData,
} from "@/components/dashboard/CopilotFeed";
import { ProactiveAlertsCard } from "@/components/dashboard/ProactiveAlertsCard";
import { DailyAgendaTimeline } from "@/components/dashboard/DailyAgendaTimeline";
import { usePactEvents } from "@/lib/usePactEvents";

interface HubMetrics {
  total_runs: number;
  completed_runs: number;
  failed_runs: number;
  suspended_runs: number;
  success_rate_percent: number;
  average_latency_ms: number;
  total_tool_calls: number;
  active_threats_blocked: number;
}

interface PactHubViewProps {
  greeting: string;
  firstName: string;
  weekdayLabel: string;
  userId: string;
  workspace: WorkspaceData;
  recentEmails: WorkspaceEmail[];
  pendingTasks: WorkspaceTask[];
  filteredEvents: WorkspaceCalendarEvent[];
  isCheckingWorkspace: boolean;
  onRefreshWorkspace: () => void;
  getAuthHeaders: () => Promise<Record<string, string>>;
  chatInput: string;
  onChatInputChange: (val: string) => void;
  onSendChat: (e: React.FormEvent) => Promise<void>;
  chatLoading: boolean;
  chatMessages: ChatMessageItem[];
  onClearChat: () => void;
  onExecuteCommand: (cmd: string) => Promise<void>;
  onApproveAction: (approval: HitlApprovalData, msgIndex: number) => Promise<void>;
  onRejectAction: (approval: HitlApprovalData, msgIndex: number) => Promise<void>;
  onRollbackRun: (runId: string, msgIndex: number) => Promise<void>;
  onOpenApp: (app: "gmail" | "calendar" | "tasks") => void;
  onOpenPreferences: () => void;
  onOpenAudit: () => void;
}

function decodeHtml(value: string): string {
  return value
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

export const PactHubView: React.FC<PactHubViewProps> = ({
  greeting,
  firstName,
  weekdayLabel,
  userId,
  workspace,
  recentEmails,
  pendingTasks,
  filteredEvents,
  isCheckingWorkspace,
  onRefreshWorkspace,
  getAuthHeaders,
  chatInput,
  onChatInputChange,
  onSendChat,
  chatLoading,
  chatMessages,
  onClearChat,
  onExecuteCommand,
  onApproveAction,
  onRejectAction,
  onRollbackRun,
  onOpenApp,
  onOpenPreferences,
  onOpenAudit,
}) => {
  const [metrics, setMetrics] = useState<HubMetrics | null>(null);
  const [policyRulesCount, setPolicyRulesCount] = useState<number | null>(null);
  const [securityCount, setSecurityCount] = useState<number>(0);

  const loadHubTelemetry = useCallback(async () => {
    try {
      const headers = await getAuthHeaders();
      const [auditRes, prefsRes] = await Promise.all([
        fetch("/api/audit", { headers }),
        fetch(`/api/preferences?userId=${encodeURIComponent(userId)}`, { headers }),
      ]);
      if (auditRes.ok) {
        const auditData = await auditRes.json();
        if (auditData.metrics) setMetrics(auditData.metrics);
        if (Array.isArray(auditData.securityEvents)) {
          setSecurityCount(auditData.securityEvents.length);
        }
      }
      if (prefsRes.ok) {
        const prefsData = await prefsRes.json();
        if (Array.isArray(prefsData)) setPolicyRulesCount(prefsData.length);
      }
    } catch {
      // Non-fatal if telemetry isn't reachable yet
    }
  }, [getAuthHeaders, userId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadHubTelemetry();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadHubTelemetry]);

  usePactEvents({
    getAuthHeaders,
    onEvent: (evt) => {
      if (evt.event === "audit_update" || evt.event === "proactive_alert") {
        void loadHubTelemetry();
      }
    },
  });

  const handleRefreshAll = async () => {
    await Promise.all([onRefreshWorkspace(), loadHubTelemetry()]);
  };

  const visibleEmails = recentEmails.slice(0, 3);
  const visibleTasks = pendingTasks.slice(0, 4);

  return (
    <div className="w-full px-7 lg:px-10 py-7 space-y-6">
      {/* Greeting & Sync */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#0f172a] dark:text-[#f8fafc]">
            {greeting}, {firstName}.
          </h1>
          <p className="text-sm text-[#64748b] dark:text-[#94a3b8] mt-1">
            Workspace summary for {weekdayLabel}
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefreshAll}
          className="px-4 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#12151c] hover:bg-[#f8fafc] dark:hover:bg-white/[0.04] text-sm font-medium text-[#334155] dark:text-[#cbd5e1] flex items-center gap-2 cursor-pointer transition-colors"
        >
          <RefreshCw className={`w-4 h-4 ${isCheckingWorkspace ? "animate-spin" : ""}`} />
          <span>Sync</span>
        </button>
      </div>

      {/* Unified Live System Telemetry Strip */}
      <div className="rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#f1f5f9] dark:divide-white/[0.06] overflow-hidden">
        <button
          type="button"
          onClick={onOpenPreferences}
          className="px-5 py-4 text-left hover:bg-[#f8fafc] dark:hover:bg-white/[0.025] transition-colors cursor-pointer flex items-center justify-between gap-3"
        >
          <div>
            <div className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">
              Policy Guard
            </div>
            <div className="text-lg font-semibold text-[#0f172a] dark:text-white mt-0.5 tabular-nums">
              {policyRulesCount !== null ? `${policyRulesCount} Rules` : "Active"}
            </div>
          </div>
          <SlidersHorizontal className="w-4 h-4 text-[#2563eb] dark:text-[#60a5fa] shrink-0" />
        </button>

        <button
          type="button"
          onClick={onOpenAudit}
          className="px-5 py-4 text-left hover:bg-[#f8fafc] dark:hover:bg-white/[0.025] transition-colors cursor-pointer flex items-center justify-between gap-3"
        >
          <div>
            <div className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">
              Execution Runs
            </div>
            <div className="text-lg font-semibold text-[#0f172a] dark:text-white mt-0.5 tabular-nums">
              {metrics ? `${metrics.total_runs} · ${metrics.success_rate_percent.toFixed(0)}%` : "0 Runs"}
            </div>
          </div>
          <Activity className="w-4 h-4 text-[#2563eb] dark:text-[#60a5fa] shrink-0" />
        </button>

        <button
          type="button"
          onClick={onOpenAudit}
          className="px-5 py-4 text-left hover:bg-[#f8fafc] dark:hover:bg-white/[0.025] transition-colors cursor-pointer flex items-center justify-between gap-3"
        >
          <div>
            <div className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">
              Input Sanitizer
            </div>
            <div className="text-lg font-semibold text-[#0f172a] dark:text-white mt-0.5 tabular-nums">
              {(metrics?.active_threats_blocked ?? securityCount) === 0
                ? "Clean"
                : `${metrics?.active_threats_blocked ?? securityCount} Blocked`}
            </div>
          </div>
          <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
        </button>

        <button
          type="button"
          onClick={onOpenAudit}
          className="px-5 py-4 text-left hover:bg-[#f8fafc] dark:hover:bg-white/[0.025] transition-colors cursor-pointer flex items-center justify-between gap-3"
        >
          <div>
            <div className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">
              Approval Gate
            </div>
            <div className="text-lg font-semibold text-[#0f172a] dark:text-white mt-0.5 tabular-nums">
              {metrics && metrics.suspended_runs > 0
                ? `${metrics.suspended_runs} Pending`
                : "SHA-256 Verified"}
            </div>
          </div>
          <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
        </button>
      </div>

      {/* Proactive Schedule & Conflict Check */}
      <ProactiveAlertsCard
        userId={userId}
        variant="banner"
        getAuthHeaders={getAuthHeaders}
        onResolveWithAi={(prompt) => onExecuteCommand(prompt)}
      />

      {/* Streamlined Command & Approval Surface */}
      <section
        id="tour-executive-panel"
        aria-label="PACT Hub Orchestration"
        className="rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-6 lg:p-7 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h2 className="text-base font-semibold text-[#0f172a] dark:text-[#f8fafc]">
              PACT Hub
            </h2>
            <span className="hidden sm:inline-block text-xs text-[#94a3b8]">·</span>
            <span className="hidden sm:inline-block text-xs text-[#64748b] dark:text-[#94a3b8]">
              Plan &rarr; Policy Check &rarr; SHA-256 Approval &rarr; Audited Undo
            </span>
          </div>

          {chatMessages.length > 0 && (
            <button
              type="button"
              onClick={onClearChat}
              className="text-xs font-medium text-[#64748b] hover:text-[#0f172a] dark:hover:text-white flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear run</span>
            </button>
          )}
        </div>

        {(chatMessages.length > 0 || chatLoading) && (
          <div className="max-h-[420px] overflow-y-auto pr-1">
            <CopilotFeed
              messages={chatMessages}
              isLoading={chatLoading}
              onApproveAction={onApproveAction}
              onRejectAction={onRejectAction}
              onRollbackRun={onRollbackRun}
            />
          </div>
        )}

        <form
          id="tour-chat-interface"
          onSubmit={onSendChat}
          className="flex items-center gap-3 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-[#f8fafc] dark:bg-[#161920] px-4 py-3 focus-within:border-[#2563eb] transition-colors"
        >
          <input
            type="text"
            aria-label="Orchestration command input"
            value={chatInput}
            onChange={(e) => onChatInputChange(e.target.value)}
            placeholder="Coordinate across Gmail, Calendar, and Tasks — external writes pause here for confirmation..."
            className="flex-1 bg-transparent text-sm text-[#0f172a] dark:text-[#f8fafc] placeholder:text-[#94a3b8] focus:outline-none"
          />

          <button
            type="submit"
            disabled={!chatInput.trim() || chatLoading}
            aria-label="Execute plan"
            className="px-4 py-2 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] disabled:opacity-40 text-white text-sm font-medium flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
          >
            <span>Run</span>
            <ArrowUp className="w-4 h-4" />
          </button>
        </form>

        {chatMessages.length === 0 && (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-[#64748b] dark:text-[#94a3b8]">
            <button
              type="button"
              onClick={() =>
                onExecuteCommand("Check today's schedule conflicts and summarize my agenda")
              }
              className="text-[#2563eb] dark:text-[#60a5fa] hover:underline flex items-center gap-1 cursor-pointer"
            >
              <span>Check schedule conflicts</span>
              <ArrowRight className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onExecuteCommand("Summarize my unread priority emails")}
              className="text-[#2563eb] dark:text-[#60a5fa] hover:underline flex items-center gap-1 cursor-pointer"
            >
              <span>Summarize unread mail</span>
              <ArrowRight className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onExecuteCommand("List pending tasks due today")}
              className="text-[#2563eb] dark:text-[#60a5fa] hover:underline flex items-center gap-1 cursor-pointer"
            >
              <span>Review pending tasks</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>
        )}
      </section>

      {/* Bottom 2-Column Split: Inbox & Tasks | Daily Agenda Timeline */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <section
          aria-label="Inbox and Tasks"
          className="lg:col-span-6 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-6 flex flex-col justify-between gap-6"
        >
          {/* Recent Mail */}
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-baseline gap-2.5">
                <h2 className="text-base font-semibold text-[#0f172a] dark:text-[#f8fafc]">
                  Inbox
                </h2>
                <span className="text-xs text-[#64748b] dark:text-[#94a3b8] tabular-nums">
                  {workspace.metrics.unreadEmails} unread
                </span>
              </div>
              <button
                type="button"
                onClick={() => onOpenApp("gmail")}
                className="text-sm font-medium text-[#2563eb] dark:text-[#60a5fa] hover:underline cursor-pointer"
              >
                View all
              </button>
            </div>

            {visibleEmails.length > 0 ? (
              <div className="divide-y divide-[#f1f5f9] dark:divide-white/[0.06]">
                {visibleEmails.map((em) => (
                  <div
                    key={em.id}
                    className="py-3 first:pt-1 last:pb-1 flex items-start justify-between gap-4 group"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenApp("gmail")}
                      className={`pl-3 border-l-2 text-left min-w-0 flex-1 cursor-pointer ${
                        em.status === "unread"
                          ? "border-l-[#2563eb]"
                          : "border-l-[#cbd5e1] dark:border-l-white/20"
                      }`}
                    >
                      <div className="text-sm font-medium text-[#0f172a] dark:text-[#f1f5f9] truncate group-hover:text-[#2563eb] dark:group-hover:text-[#60a5fa] transition-colors">
                        <span className="font-semibold">{em.sender}</span>
                        <span className="text-[#94a3b8] mx-1.5">·</span>
                        <span>{decodeHtml(em.subject)}</span>
                      </div>
                      <p className="text-xs text-[#64748b] dark:text-[#94a3b8] truncate mt-0.5">
                        {decodeHtml(em.snippet)}
                      </p>
                    </button>

                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span className="text-xs text-[#94a3b8] tabular-nums">
                        {em.receivedAt}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onExecuteCommand(
                            `Summarize email from ${em.sender} regarding "${em.subject}"`
                          )
                        }
                        className="text-xs font-medium text-[#2563eb] dark:text-[#60a5fa] opacity-80 hover:opacity-100 hover:underline cursor-pointer"
                      >
                        Summarize
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="py-4 text-sm text-[#64748b] dark:text-[#94a3b8]">
                No emails synced yet.
              </div>
            )}
          </div>

          {/* Active Tasks */}
          <div className="pt-5 border-t border-[#f1f5f9] dark:border-white/[0.06] space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-baseline gap-2.5">
                <h3 className="text-base font-semibold text-[#0f172a] dark:text-[#f8fafc]">
                  Tasks
                </h3>
                <span className="text-xs text-[#64748b] dark:text-[#94a3b8] tabular-nums">
                  {workspace.metrics.activeTasks} active
                </span>
              </div>
              <button
                type="button"
                onClick={() => onOpenApp("tasks")}
                className="text-sm font-medium text-[#2563eb] dark:text-[#60a5fa] hover:underline cursor-pointer"
              >
                Open board
              </button>
            </div>

            {visibleTasks.length > 0 ? (
              <div className="space-y-1">
                {visibleTasks.map((task) => (
                  <button
                    key={task.id}
                    type="button"
                    onClick={() => onOpenApp("tasks")}
                    className="w-full py-2 px-2.5 -mx-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#f8fafc] dark:hover:bg-white/[0.03] rounded-lg cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Circle
                        className={`w-4 h-4 shrink-0 ${
                          task.priority === "urgent"
                            ? "text-rose-500"
                            : "text-[#94a3b8]"
                        }`}
                      />
                      <span className="text-sm font-medium text-[#0f172a] dark:text-[#e2e8f0] truncate">
                        {task.title}
                      </span>
                    </div>
                    <span className="text-xs text-[#64748b] dark:text-[#94a3b8] shrink-0 tabular-nums">
                      {task.dueDate || "No due date"}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="py-2 flex items-center justify-between text-sm text-[#64748b] dark:text-[#94a3b8]">
                <span className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-600" />
                  All tasks completed
                </span>
                <button
                  type="button"
                  onClick={() => onOpenApp("tasks")}
                  className="text-sm font-medium text-[#2563eb] dark:text-[#60a5fa] hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add task</span>
                </button>
              </div>
            )}
          </div>
        </section>

        <div className="lg:col-span-6 flex flex-col min-h-0">
          <DailyAgendaTimeline
            events={filteredEvents}
            onOpenCalendar={() => onOpenApp("calendar")}
            onScheduleClick={() => onOpenApp("calendar")}
            onResolveConflict={(event) =>
              onExecuteCommand(
                `Check conflicts and reschedule "${event.title}" from ${event.startTime} to an open slot.`
              )
            }
          />
        </div>
      </div>
    </div>
  );
};
