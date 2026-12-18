"use client";

import React, { useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  X,
} from "lucide-react";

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
    <div className="space-y-3">
      {messages.map((m, idx) => {
        const approval = m.hitlApproval;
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

            {/* Horizontal Step & Action Confirmation Block matching Calm Command Center */}
            {approval && (
              <div className="p-5 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-[#f8fafc] dark:bg-[#161920] space-y-3.5 text-left">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#0f172a] dark:text-white">
                    <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                    <span>Action Confirmation Required</span>
                    {approval.tool_name && (
                      <span className="text-xs font-mono font-normal text-[#64748b] dark:text-[#94a3b8]">
                        ({approval.tool_name})
                      </span>
                    )}
                  </div>

                  {approval.payload && (
                    <button
                      type="button"
                      onClick={() => setExpandedPayloadIdx(showPayload ? null : idx)}
                      className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white flex items-center gap-1 cursor-pointer"
                    >
                      <span>{showPayload ? "Hide details" : "Details"}</span>
                      {showPayload ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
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
                  className="px-3 py-1 rounded-lg border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#161920] hover:bg-[#f8fafc] text-xs font-medium text-[#475569] dark:text-[#cbd5e1] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>{busyIdx === idx ? "Undoing..." : "Undo Action"}</span>
                </button>
              </div>
            )}

            {m.reverted && (
              <div className="text-xs text-[#64748b] dark:text-[#94a3b8]">
                Reverted.
              </div>
            )}
          </div>
        );
      })}

      {isLoading && (
        <div role="status" aria-live="polite" className="text-xs text-[#64748b] dark:text-[#94a3b8]">
          Working on your request...
        </div>
      )}
    </div>
  );
};
