"use client";

import React, { useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  PauseCircle,
  RotateCcw,
  X,
  XCircle,
} from "lucide-react";

export interface PlanStepData {
  step_id: string;
  tool_name: string;
  risk_tier: "TIER_0_SAFE" | "TIER_1_CONSEQUENTIAL" | string;
  parameters?: Record<string, unknown>;
  dependencies?: string[];
  idempotency_key?: string;
  status: string;
  error?: string | null;
}

export interface ExecutionPlanData {
  plan_id: string;
  run_id: string;
  objective: string;
  steps: PlanStepData[];
  current_step_index?: number;
  is_completed?: boolean;
}

export interface HitlApprovalData {
  approval_id?: string;
  run_id?: string;
  tool_name?: string;
  summary?: string;
  payload_hash?: string;
  payload?: Record<string, unknown>;
  is_reversible?: boolean;
  policy_warnings?: string[];
  compensating_summary?: string;
}

export interface ChatMessageItem {
  sender: "user" | "ai";
  text: string;
  runId?: string | null;
  status?: string | null;
  canRollback?: boolean;
  reverted?: boolean;
  decisionHandled?: "APPROVED" | "REJECTED" | null;
  hitlApproval?: HitlApprovalData | null;
  executionPlan?: ExecutionPlanData | null;
}

interface CopilotFeedProps {
  messages: ChatMessageItem[];
  isLoading?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  quickPrompts?: string[];
  onQuickPrompt?: (prompt: string) => void;
  onApproveAction?: (approval: HitlApprovalData, msgIndex: number) => Promise<void>;
  onRejectAction?: (approval: HitlApprovalData, msgIndex: number) => Promise<void>;
  onRollbackRun?: (runId: string, msgIndex: number) => Promise<void>;
}

function summarizeStepParams(params?: Record<string, unknown>): string {
  if (!params) return "";
  const entries = Object.entries(params)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .slice(0, 2);
  if (entries.length === 0) return "";
  return entries
    .map(([k, v]) => {
      const val = typeof v === "string" ? v : JSON.stringify(v);
      return `${k}: ${val.length > 36 ? `${val.slice(0, 36)}...` : val}`;
    })
    .join(" · ");
}

export const CopilotFeed: React.FC<CopilotFeedProps> = ({
  messages,
  isLoading = false,
  onApproveAction,
  onRejectAction,
  onRollbackRun,
}) => {
  const [expandedPayloadIdx, setExpandedPayloadIdx] = useState<number | null>(null);
  const [busyIdx, setBusyIdx] = useState<number | null>(null);

  const runAction = async (idx: number, fn?: () => Promise<void>) => {
    if (!fn || busyIdx !== null) return;
    setBusyIdx(idx);
    try {
      await fn();
    } finally {
      setBusyIdx(null);
    }
  };

  if (messages.length === 0 && !isLoading) {
    return null;
  }

  return (
    <div className="space-y-3.5">
      {messages.map((m, idx) => {
        const approval = m.hitlApproval;
        const plan = m.executionPlan;
        const showPayload = expandedPayloadIdx === idx;
        const isHandled = Boolean(m.decisionHandled);

        return (
          <div key={idx} className="space-y-2.5">
            {m.sender === "user" ? (
              <div className="flex justify-end">
                <div className="max-w-[85%] px-4 py-2.5 rounded-xl bg-[#2563eb] text-white text-sm leading-relaxed select-text">
                  {m.text}
                </div>
              </div>
            ) : (
              <div className="px-4 py-3 rounded-xl bg-[#f8fafc] dark:bg-[#161920] border border-[#e2e8f0] dark:border-white/[0.08] text-sm text-[#1e293b] dark:text-[#e2e8f0] leading-relaxed select-text whitespace-pre-wrap">
                {m.text}
              </div>
            )}

            {/* Live Multi-Step Execution Plan Table (DAG Planner Output) */}
            {plan && plan.steps && plan.steps.length > 0 && (
              <div className="rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] overflow-hidden">
                <div className="px-4 py-2.5 border-b border-[#f1f5f9] dark:border-white/[0.06] bg-[#f8fafc] dark:bg-[#161920] flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="font-semibold text-[#0f172a] dark:text-white truncate">
                    Execution Plan: {plan.objective}
                  </div>
                  <div className="font-mono text-[#64748b] dark:text-[#94a3b8] shrink-0">
                    {plan.steps.filter((s) => s.status === "SUCCESS").length}/
                    {plan.steps.length} steps · Run {plan.run_id.slice(0, 8)}
                  </div>
                </div>

                <div className="divide-y divide-[#f1f5f9] dark:divide-white/[0.06]">
                  {plan.steps.map((step, sIdx) => {
                    const paramHint = summarizeStepParams(step.parameters);
                    const isWrite = step.risk_tier === "TIER_1_CONSEQUENTIAL";
                    return (
                      <div
                        key={step.step_id || sIdx}
                        className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {step.status === "SUCCESS" || step.status === "APPROVED" ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          ) : step.status === "SUSPENDED_APPROVAL" ? (
                            <PauseCircle className="w-4 h-4 text-amber-500 shrink-0" />
                          ) : step.status === "FAILED" || step.status === "REJECTED" ? (
                            <XCircle className="w-4 h-4 text-rose-500 shrink-0" />
                          ) : (
                            <Clock className="w-4 h-4 text-[#94a3b8] shrink-0" />
                          )}

                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-[#64748b] dark:text-[#94a3b8] font-medium">
                                Step {sIdx + 1}
                              </span>
                              <code className="font-mono font-semibold text-[#0f172a] dark:text-[#f8fafc]">
                                {step.tool_name}
                              </code>
                              <span className="text-[#64748b] dark:text-[#94a3b8]">
                                · {isWrite ? "Write (Approval gated)" : "Read-only"}
                              </span>
                            </div>
                            {paramHint && (
                              <div className="text-[11px] text-[#64748b] dark:text-[#94a3b8] truncate mt-0.5">
                                {paramHint}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-3 shrink-0 text-[11px] font-mono text-[#64748b] dark:text-[#94a3b8]">
                          {step.idempotency_key && (
                            <span
                              title={`Idempotency SHA-256: ${step.idempotency_key}`}
                              className="hidden sm:inline"
                            >
                              key:{step.idempotency_key.slice(0, 8)}
                            </span>
                          )}
                          <span className="font-sans font-medium text-[#0f172a] dark:text-[#cbd5e1]">
                            {step.status === "SUSPENDED_APPROVAL"
                              ? "Awaiting Approval"
                              : step.status === "SUCCESS"
                              ? "Done"
                              : step.status}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* SHA-256 Verified Action Confirmation Card */}
            {approval && (
              <div className="p-5 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-[#f8fafc] dark:bg-[#161920] space-y-3.5 text-left">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#0f172a] dark:text-white">
                    <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                    <span>Action Confirmation Required</span>
                    {approval.tool_name && (
                      <code className="text-xs font-mono font-normal text-[#64748b] dark:text-[#94a3b8]">
                        ({approval.tool_name})
                      </code>
                    )}
                  </div>

                  <div className="flex items-center gap-3">
                    {approval.payload_hash && (
                      <span
                        title={`SHA-256 Verification Hash: ${approval.payload_hash}`}
                        className="text-[11px] font-mono text-[#64748b] dark:text-[#94a3b8]"
                      >
                        sha256:{approval.payload_hash.slice(0, 10)}
                      </span>
                    )}
                    {approval.payload && (
                      <button
                        type="button"
                        onClick={() => setExpandedPayloadIdx(showPayload ? null : idx)}
                        className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white flex items-center gap-1 cursor-pointer"
                      >
                        <span>{showPayload ? "Hide details" : "Inspect payload"}</span>
                        {showPayload ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </div>
                </div>

                <div className="p-3.5 rounded-lg bg-white dark:bg-[#12151c] border border-[#e2e8f0] dark:border-white/[0.07] space-y-1.5 text-sm text-[#334155] dark:text-[#cbd5e1]">
                  <div className="font-medium text-[#0f172a] dark:text-white">
                    {approval.summary || `Run ${approval.tool_name}`}
                  </div>
                  {approval.compensating_summary && (
                    <div className="text-xs text-[#64748b] dark:text-[#94a3b8]">
                      Rollback plan: {approval.compensating_summary}
                    </div>
                  )}
                </div>

                {approval.policy_warnings && approval.policy_warnings.length > 0 && (
                  <div className="text-xs text-amber-700 dark:text-amber-300">
                    {approval.policy_warnings.join(" • ")}
                  </div>
                )}

                {approval.is_reversible === false && (
                  <div className="text-xs text-rose-600 dark:text-rose-400">
                    Note: External email delivery cannot be undone once sent.
                  </div>
                )}

                {showPayload && approval.payload && (
                  <pre className="p-3 rounded-lg bg-white dark:bg-[#0d0f14] border border-[#e2e8f0] dark:border-white/[0.08] text-xs font-mono overflow-x-auto text-[#0f172a] dark:text-[#e2e8f0] select-text">
                    {JSON.stringify(approval.payload, null, 2)}
                  </pre>
                )}

                {isHandled ? (
                  <div className="text-xs font-medium text-[#475569] dark:text-[#94a3b8]">
                    Status: {m.decisionHandled === "APPROVED" ? "Approved and executed" : "Declined"}
                  </div>
                ) : (
                  <div className="flex items-center gap-2.5 pt-0.5 flex-wrap">
                    {onApproveAction && (
                      <button
                        type="button"
                        disabled={busyIdx === idx}
                        onClick={() =>
                          runAction(idx, () => onApproveAction(approval, idx))
                        }
                        className="px-4 py-2 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] disabled:opacity-50 text-white text-sm font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
                      >
                        <Check className="w-4 h-4" />
                        <span>{busyIdx === idx ? "Executing..." : "Approve & Execute"}</span>
                      </button>
                    )}
                    {onRejectAction && (
                      <button
                        type="button"
                        disabled={busyIdx === idx}
                        onClick={() =>
                          runAction(idx, () => onRejectAction(approval, idx))
                        }
                        className="px-4 py-2 rounded-lg border border-[#cbd5e1] dark:border-white/[0.15] bg-white dark:bg-[#12151c] hover:bg-[#f1f5f9] dark:hover:bg-white/[0.05] disabled:opacity-50 text-[#334155] dark:text-[#e2e8f0] text-sm font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
                      >
                        <X className="w-4 h-4" />
                        <span>Decline</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {m.sender === "ai" && m.canRollback && m.runId && !m.reverted && onRollbackRun && (
              <div>
                <button
                  type="button"
                  disabled={busyIdx === idx}
                  onClick={() =>
                    runAction(idx, () => onRollbackRun(m.runId as string, idx))
                  }
                  className="px-3.5 py-1.5 rounded-lg border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#161920] hover:bg-[#f8fafc] text-xs font-medium text-[#475569] dark:text-[#cbd5e1] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{busyIdx === idx ? "Undoing..." : "Undo Action"}</span>
                </button>
              </div>
            )}

            {m.reverted && (
              <div className="text-xs text-[#64748b] dark:text-[#94a3b8]">
                Reverted via compensating rollback.
              </div>
            )}
          </div>
        );
      })}

      {isLoading && (
        <div role="status" aria-live="polite" className="text-sm text-[#64748b] dark:text-[#94a3b8]">
          Planning and verifying steps...
        </div>
      )}
    </div>
  );
};
