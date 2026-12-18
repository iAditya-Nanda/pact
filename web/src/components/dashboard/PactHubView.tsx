"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  ArrowRight,
  ArrowUp,
  Check,
  Circle,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { WorkspaceData, WorkspaceCalendarEvent, WorkspaceEmail, WorkspaceTask } from "@/lib/workspace-service";
import { CopilotFeed, ChatMessageItem, HitlApprovalData } from "@/components/dashboard/CopilotFeed";
import { ProactiveAlertsCard } from "@/components/dashboard/ProactiveAlertsCard";
import { DailyAgendaTimeline } from "@/components/dashboard/DailyAgendaTimeline";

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

  const handleRefreshAll = async () => {
    await Promise.all([onRefreshWorkspace(), loadHubTelemetry()]);
  };

  return (
    <div className="w-full px-7 lg:px-9 py-6 space-y-6">
      {/* Greeting & Actions */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#0f172a] dark:text-[#f8fafc]">
            {greeting}, {firstName}.
          </h1>
          <p className="text-sm text-[#64748b] dark:text-[#94a3b8] mt-1">
            PACT Hub · {weekdayLabel} workspace coordination, policy guardrails, and verified execution.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefreshAll}
          className="px-3.5 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#12151c] hover:bg-[#f8fafc] dark:hover:bg-white/[0.04] text-sm font-medium text-[#475569] dark:text-[#cbd5e1] flex items-center gap-2 cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${isCheckingWorkspace ? "animate-spin" : ""}`} />
          <span>Sync workspace</span>
        </button>
      </div>

      {/* Live System Safeguards Strip (Reflects PACT's actual engine telemetry) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={onOpenPreferences}
          className="p-4 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] hover:border-[#2563eb]/50 text-left transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">
            <span>Policy Guard</span>
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#2563eb] dark:text-[#60a5fa]" />
          </div>
          <div className="text-xl font-bold text-[#0f172a] dark:text-white mt-1.5 tabular-nums">
            {policyRulesCount !== null ? `${policyRulesCount} Active` : "Ready"}
          </div>
          <div className="text-xs text-[#64748b] dark:text-[#94a3b8] mt-0.5">
            Enforced before every write
          </div>
        </button>

        <button
          type="button"
          onClick={onOpenAudit}
          className="p-4 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] hover:border-[#2563eb]/50 text-left transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">
            <span>Execution Engine</span>
            <Activity className="w-3.5 h-3.5 text-[#2563eb] dark:text-[#60a5fa]" />
          </div>
          <div className="text-xl font-bold text-[#0f172a] dark:text-white mt-1.5 tabular-nums">
            {metrics ? `${metrics.total_runs} Runs` : "0 Runs"}
          </div>
          <div className="text-xs text-[#64748b] dark:text-[#94a3b8] mt-0.5 tabular-nums">
            {metrics
              ? `${metrics.success_rate_percent.toFixed(0)}% verified · ${Math.round(metrics.average_latency_ms)}ms avg`
              : "Audit & rollback ready"}
          </div>
        </button>

        <button
          type="button"
          onClick={onOpenAudit}
          className="p-4 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] hover:border-[#2563eb]/50 text-left transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">
            <span>Input Sanitizer</span>
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="text-xl font-bold text-[#0f172a] dark:text-white mt-1.5 tabular-nums">
            {(metrics?.active_threats_blocked ?? securityCount) === 0
              ? "Clean"
              : `${metrics?.active_threats_blocked ?? securityCount} Blocked`}
          </div>
          <div className="text-xs text-[#64748b] dark:text-[#94a3b8] mt-0.5">
            Prompt-injection defense active
          </div>
        </button>

        <button
          type="button"
          onClick={onOpenAudit}
          className="p-4 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] hover:border-[#2563eb]/50 text-left transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">
            <span>Clearance Gate</span>
            <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
          </div>
          <div className="text-xl font-bold text-[#0f172a] dark:text-white mt-1.5 tabular-nums">
            SHA-256 Locked
          </div>
          <div className="text-xs text-[#64748b] dark:text-[#94a3b8] mt-0.5 tabular-nums">
            {metrics ? `${metrics.suspended_runs} pending · 1-click undo` : "Every write hash-verified"}
          </div>
        </button>
      </div>

      {/* Live Schedule Conflicts & Proactive Alerts */}
      <ProactiveAlertsCard
        userId={userId}
        variant="banner"
        getAuthHeaders={getAuthHeaders}
        onResolveWithAi={(prompt) => onExecuteCommand(prompt)}
      />

      {/* Core PACT Hub Orchestration & Verification Card */}
      <section
        id="tour-executive-panel"
        aria-label="PACT Hub Orchestration"
        className="rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0f172a] dark:text-[#f8fafc]">
              PACT Hub · Plan, Verify &amp; Execute
            </h2>
            <p className="text-sm text-[#64748b] dark:text-[#94a3b8] mt-0.5">
              Every instruction builds a dependency plan, checks your policy rules, locks external writes with SHA-256 approval, and supports 1-click rollback.
            </p>
          </div>

          {chatMessages.length > 0 && (
            <button
              type="button"
              onClick={onClearChat}
              className="text-sm text-[#64748b] hover:text-[#0f172a] dark:hover:text-white flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <Trash2 className="w-4 h-4" />
              <span>Clear run</span>
            </button>
          )}
        </div>

        {/* When empty: Honest 3-Stage Architecture Overview (no prompt chips, no fake activity) */}
        {chatMessages.length === 0 && !chatLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            <div className="p-4 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] space-y-1.5">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#2563eb] dark:text-[#60a5fa]">
                1. Plan Steps
              </div>
              <div className="text-sm font-semibold text-[#0f172a] dark:text-white">
                Multi-App Dependency Graph
              </div>
              <p className="text-xs text-[#64748b] dark:text-[#94a3b8] leading-relaxed">
                Decomposes your request across Gmail, Calendar, and Tasks with per-step idempotency keys.
              </p>
            </div>

            <div className="p-4 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] space-y-1.5">
              <div className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                2. Policy &amp; Hash Gate
              </div>
              <div className="text-sm font-semibold text-[#0f172a] dark:text-white">
                Explicit Human Confirmation
              </div>
              <p className="text-xs text-[#64748b] dark:text-[#94a3b8] leading-relaxed">
                Read queries execute immediately; writes pause with payload inspection before touching external data.
              </p>
            </div>

            <div className="p-4 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] space-y-1.5">
              <div className="text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                3. Compensating Undo
              </div>
              <div className="text-sm font-semibold text-[#0f172a] dark:text-white">
                Audited &amp; Reversible Execution
              </div>
              <p className="text-xs text-[#64748b] dark:text-[#94a3b8] leading-relaxed">
                Calendar and task mutations log compensating actions so completed runs can be reverted in one click.
              </p>
            </div>
          </div>
        ) : (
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

        {/* Command Input Form + Plain Example Actions */}
        <div className="space-y-2.5">
          <form
            id="tour-chat-interface"
            onSubmit={onSendChat}
            className="flex items-center gap-2.5 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-[#f8fafc] dark:bg-[#161920] px-4 py-2.5 focus-within:border-[#2563eb] transition-colors"
          >
            <input
              type="text"
              aria-label="Orchestration command input"
              value={chatInput}
              onChange={(e) => onChatInputChange(e.target.value)}
              placeholder="e.g., Check today's schedule conflicts, summarize unread priority mail, and create a follow-up task..."
              className="flex-1 bg-transparent text-sm text-[#0f172a] dark:text-[#f8fafc] placeholder:text-[#94a3b8] focus:outline-none"
            />

            <button
              type="submit"
              disabled={!chatInput.trim() || chatLoading}
              aria-label="Execute plan"
              className="px-4 py-2 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] disabled:opacity-40 text-white text-sm font-medium flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
            >
              <span>Execute Plan</span>
              <ArrowUp className="w-4 h-4" />
            </button>
          </form>

          {chatMessages.length === 0 && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-[#64748b] dark:text-[#94a3b8] px-1">
              <span>Quick start:</span>
              <button
                type="button"
                onClick={() => onExecuteCommand("Check today's schedule conflicts and summarize my agenda")}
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
        </div>
      </section>

      {/* Bottom 2-Column Split Grid: Left (Inbox & Tasks) | Right (Daily Agenda Timeline) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left Column: Inbox & Tasks */}
        <section
          aria-label="Inbox and Tasks"
          className="lg:col-span-6 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-6 flex flex-col justify-between gap-6"
        >
          {/* Emails Subsection */}
          <div className="space-y-3.5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#0f172a] dark:text-[#f8fafc]">
                Inbox &amp; Tasks
              </h2>
              <button
                type="button"
                onClick={() => onOpenApp("gmail")}
                className="text-sm font-medium text-[#2563eb] dark:text-[#60a5fa] hover:underline cursor-pointer"
              >
                Open Inbox
              </button>
            </div>

            <div className="text-sm font-medium text-[#64748b] dark:text-[#94a3b8]">
              Recent Mail ({workspace.metrics.unreadEmails} unread)
            </div>

            {recentEmails.length > 0 ? (
              <div className="space-y-3.5">
                {recentEmails.map((em) => (
                  <div
                    key={em.id}
                    className={`pl-3.5 py-1.5 border-l-[3px] flex items-start justify-between gap-3 ${
                      em.status === "unread" ? "border-l-[#2563eb]" : "border-l-emerald-600"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-[#0f172a] dark:text-[#f1f5f9] truncate">
                        {em.sender} · {decodeHtml(em.subject)}
                      </div>
                      <p className="text-xs text-[#64748b] dark:text-[#94a3b8] line-clamp-1 mt-1">
                        {decodeHtml(em.snippet)}
                      </p>
                      <div className="mt-2 flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => onOpenApp("gmail")}
                          className="px-3 py-1 rounded-lg border border-[#e2e8f0] dark:border-white/[0.1] bg-[#f8fafc] dark:bg-[#161920] hover:bg-[#f1f5f9] text-xs font-medium text-[#334155] dark:text-[#cbd5e1] cursor-pointer"
                        >
                          Open Email
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onExecuteCommand(
                              `Summarize email from ${em.sender} regarding "${em.subject}"`
                            )
                          }
                          className="text-xs font-medium text-[#2563eb] dark:text-[#60a5fa] hover:underline cursor-pointer"
                        >
                          Summarize
                        </button>
                      </div>
                    </div>
                    <span className="text-xs text-[#94a3b8] shrink-0 tabular-nums">
                      {em.receivedAt}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="py-4 text-sm text-[#64748b] dark:text-[#94a3b8]">
                No emails synced yet.
              </div>
            )}
          </div>

          {/* Tasks Subsection */}
          <div className="pt-5 border-t border-[#f1f5f9] dark:border-white/[0.06] space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-[#64748b] dark:text-[#94a3b8]">
                Tasks ({workspace.metrics.activeTasks} active)
              </span>
              <button
                type="button"
                onClick={() => onOpenApp("tasks")}
                className="text-sm font-medium text-[#2563eb] dark:text-[#60a5fa] hover:underline cursor-pointer"
              >
                Open Tasks
              </button>
            </div>

            {pendingTasks.length > 0 ? (
              <div className="space-y-2.5">
                {pendingTasks.map((task) => (
                  <button
                    key={task.id}
                    type="button"
                    onClick={() => onOpenApp("tasks")}
                    className="w-full py-2 flex items-center justify-between gap-3 text-left hover:bg-[#f8fafc] dark:hover:bg-white/[0.03] rounded-lg px-2 -mx-2 cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Circle
                        className={`w-4 h-4 shrink-0 ${
                          task.priority === "urgent" ? "text-rose-500" : "text-[#94a3b8]"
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

        {/* Right Column: Daily Agenda Timeline */}
        <div className="lg:col-span-6 flex flex-col min-h-0">
          <DailyAgendaTimeline
            events={filteredEvents}
            onOpenCalendar={() => onOpenApp("calendar")}
            onResolveConflict={(event) =>
              onExecuteCommand(
                `Check conflicts and reschedule "${event.title}" from ${event.startTime} to an open slot.`
              )
            }
            onScheduleClick={() => onOpenApp("calendar")}
          />
        </div>
      </div>
    </div>
  );
};
