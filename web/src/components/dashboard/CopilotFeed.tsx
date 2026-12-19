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
  compact?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  quickPrompts?: string[];
  onQuickPrompt?: (prompt: string) => void;
  onApproveAction?: (approval: HitlApprovalData, msgIndex: number) => Promise<void>;
  onRejectAction?: (approval: HitlApprovalData, msgIndex: number) => Promise<void>;
  onRollbackRun?: (runId: string, msgIndex: number) => Promise<void>;
}

/**
 * Lightweight, XSS-safe inline Markdown renderer for AI messages:
 * converts **bold**, *italic*, `code`, and bullet prefixes into crisp JSX
 * without letting raw asterisks or markdown tokens leak into the UI.
 */
function renderInlineMarkdown(line: string, keyPrefix: string): React.ReactNode[] {
  const tokens = line.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g);
  return tokens.map((tok, i) => {
    const key = `${keyPrefix}_${i}`;
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return (
        <strong key={key} className="font-semibold text-[#0f172a] dark:text-white">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      return (
        <code
          key={key}
          className="px-1 py-0.5 rounded bg-[#e2e8f0]/70 dark:bg-white/[0.1] font-mono text-[0.9em]"
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    if (tok.startsWith("*") && tok.endsWith("*") && tok.length > 2) {
      return <em key={key}>{tok.slice(1, -1)}</em>;
    }
    return <React.Fragment key={key}>{tok.replace(/\*\*/g, "")}</React.Fragment>;
  });
}

function renderMessageText(text: string): React.ReactNode {
  const lines = text.split(/\r?\n/);
  return (
    <div className="space-y-1">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return <div key={idx} className="h-1" />;
        const bulletMatch = line.match(/^[-*]\s+(.*)$/);
        if (bulletMatch) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-1">
              <span className="text-[#94a3b8] leading-snug">•</span>
              <span className="min-w-0 flex-1">{renderInlineMarkdown(bulletMatch[1], `l${idx}`)}</span>
            </div>
          );
        }
        return <div key={idx}>{renderInlineMarkdown(line, `l${idx}`)}</div>;
      })}
    </div>
  );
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
  compact = false,
  onApproveAction,
  onRejectAction,
  onRollbackRun,
}) => {
  const [expandedPayloadIdx, setExpandedPayloadIdx] = useState<number | null>(null);
  const [expandedPlanIdx, setExpandedPlanIdx] = useState<number | null>(null);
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
        const showPlan = expandedPlanIdx === idx;
        const isHandled = Boolean(m.decisionHandled);

        return (
          <div key={idx} className="space-y-2.5">
            {m.sender === "user" ? (
              <div className="flex justify-end">
                <div className={`${compact ? "max-w-[92%] px-3 py-2 text-xs" : "max-w-[85%] px-4 py-2.5 text-sm"} rounded-xl bg-[#2563eb] text-white leading-relaxed select-text break-words`}>
                  {m.text}
                </div>
              </div>
            ) : (
              <div className={`${compact ? "px-3 py-2.5 text-xs" : "px-4 py-3 text-sm"} rounded-xl bg-[#f8fafc] dark:bg-[#161920] border border-[#e2e8f0] dark:border-white/[0.08] text-[#1e293b] dark:text-[#e2e8f0] leading-relaxed select-text break-words`}>
                {renderMessageText(m.text)}
              </div>
            )}

            {/* Internal execution plan kept hidden by default — opt-in technical toggle */}
            {plan && plan.steps && plan.steps.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setExpandedPlanIdx(showPlan ? null : idx)}
                  className="text-[11px] text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>
                    {showPlan ? "Hide technical details" : "Technical details"}
                  </span>
                  {showPlan ? (
                    <ChevronUp className="w-3 h-3" />
                  ) : (
                    <ChevronDown className="w-3 h-3" />
                  )}
                </button>

                {showPlan && (
                  <div className="mt-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] overflow-hidden">
                    <div className="px-3.5 py-2 border-b border-[#f1f5f9] dark:border-white/[0.06] bg-[#f8fafc] dark:bg-[#161920] flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-medium text-[#475569] dark:text-[#cbd5e1] truncate">
                        Run {plan.run_id.slice(0, 12)}
                      </span>
                      <span className="font-mono text-[#64748b] dark:text-[#94a3b8] shrink-0">
                        {plan.steps.filter((s) => s.status === "SUCCESS").length}/
                        {plan.steps.length} steps
                      </span>
                    </div>

                    <div className="divide-y divide-[#f1f5f9] dark:divide-white/[0.06]">
                      {plan.steps.map((step, sIdx) => {
                        const paramHint = summarizeStepParams(step.parameters);
                        const statusLabel =
                          step.status === "SUSPENDED_APPROVAL"
                            ? "Awaiting Approval"
                            : step.status === "SUCCESS"
                            ? "Done"
                            : step.status;
                        return (
                          <div
                            key={step.step_id || sIdx}
                            className="px-3.5 py-2 flex items-start gap-2 text-[11px]"
                          >
                            {step.status === "SUCCESS" || step.status === "APPROVED" ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                            ) : step.status === "SUSPENDED_APPROVAL" ? (
                              <PauseCircle className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
                            ) : step.status === "FAILED" || step.status === "REJECTED" ? (
                              <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0 mt-0.5" />
                            ) : (
                              <Clock className="w-3.5 h-3.5 text-[#94a3b8] shrink-0 mt-0.5" />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <code className="font-mono font-medium text-[#0f172a] dark:text-[#f8fafc] truncate">
                                  {step.tool_name}
                                </code>
                                <span className="font-medium text-[#475569] dark:text-[#cbd5e1] shrink-0">
                                  {statusLabel}
                                </span>
                              </div>
                              {paramHint && (
                                <div className="text-[10px] text-[#64748b] dark:text-[#94a3b8] truncate mt-0.5">
                                  {paramHint}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Clean Human-Readable Action Confirmation Card */}
            {approval && (
              <div className={`${compact ? "p-3.5 space-y-2.5" : "p-5 space-y-3.5"} rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-[#f8fafc] dark:bg-[#161920] text-left`}>
                <div className="flex items-center justify-between gap-3">
                  <div className={`flex items-center gap-1.5 ${compact ? "text-xs" : "text-sm"} font-semibold text-[#0f172a] dark:text-white`}>
                    <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                    <span>Please Confirm</span>
                  </div>

                  {approval.payload && (
                    <button
                      type="button"
                      onClick={() => setExpandedPayloadIdx(showPayload ? null : idx)}
                      className="text-[11px] font-medium text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <span>{showPayload ? "Hide details" : "Details"}</span>
                      {showPayload ? (
                        <ChevronUp className="w-3 h-3" />
                      ) : (
                        <ChevronDown className="w-3 h-3" />
                      )}
                    </button>
                  )}
                </div>

                <div className={`${compact ? "p-2.5 text-xs" : "p-3.5 text-sm"} rounded-lg bg-white dark:bg-[#12151c] border border-[#e2e8f0] dark:border-white/[0.07] space-y-1 text-[#334155] dark:text-[#cbd5e1]`}>
                  <div className="font-medium text-[#0f172a] dark:text-white break-words">
                    {renderMessageText(approval.summary || "Confirm this action to continue.")}
                  </div>
                  {approval.compensating_summary && (
                    <div className="text-[11px] text-[#64748b] dark:text-[#94a3b8]">
                      Can be undone after execution.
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
                    Note: Sent emails cannot be undone.
                  </div>
                )}

                {showPayload && approval.payload && (
                  <div className="space-y-1.5">
                    {approval.payload_hash && (
                      <div className="text-[10px] font-mono text-[#64748b] dark:text-[#94a3b8] break-all">
                        sha256: {approval.payload_hash}
                      </div>
                    )}
                    <pre className="p-2.5 rounded-lg bg-white dark:bg-[#0d0f14] border border-[#e2e8f0] dark:border-white/[0.08] text-[11px] font-mono overflow-x-auto text-[#0f172a] dark:text-[#e2e8f0] select-text">
                      {JSON.stringify(approval.payload, null, 2)}
                    </pre>
                  </div>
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
