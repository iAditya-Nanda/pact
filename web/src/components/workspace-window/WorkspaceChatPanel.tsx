"use client";

import React, { useState } from "react";
import {
  ArrowUp,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  CopilotFeed,
  ChatMessageItem,
  HitlApprovalData,
} from "@/components/dashboard/CopilotFeed";

export type { ChatMessageItem, HitlApprovalData };

interface WorkspaceChatPanelProps {
  activeApp: "gmail" | "calendar" | "tasks";
  userFullName: string;
  onSendMessage: (msg: string) => Promise<void>;
  messages: ChatMessageItem[];
  isLoading?: boolean;
  isSpeaking?: boolean;
  isListening?: boolean;
  onToggleListening?: () => void;
  isAudioMuted?: boolean;
  onToggleMute?: () => void;
  onApproveAction?: (approval: HitlApprovalData, msgIndex: number) => Promise<void>;
  onRejectAction?: (approval: HitlApprovalData, msgIndex: number) => Promise<void>;
  onRollbackRun?: (runId: string, msgIndex: number) => Promise<void>;
}

export const WorkspaceChatPanel: React.FC<WorkspaceChatPanelProps> = ({
  activeApp,
  onSendMessage,
  messages,
  isLoading = false,
  isSpeaking = false,
  isListening = false,
  onToggleListening,
  isAudioMuted = false,
  onToggleMute,
  onApproveAction,
  onRejectAction,
  onRollbackRun,
}) => {
  const [input, setInput] = useState("");

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;
    const msg = input.trim();
    setInput("");
    await onSendMessage(msg);
  };

  const quickPromptsByApp = {
    gmail: [
      "Summarize my unread emails",
      "Search emails for security alerts",
    ],
    calendar: [
      "Check schedule conflicts for today",
      "List my upcoming calendar events",
    ],
    tasks: [
      "List all pending tasks",
      "Add task: Review security audit",
    ],
  };

  const currentPrompts = quickPromptsByApp[activeApp] || quickPromptsByApp.gmail;
  const appNameFormatted =
    activeApp === "gmail"
      ? "Gmail"
      : activeApp === "calendar"
      ? "Calendar"
      : "Tasks";

  return (
    <div className="h-full flex flex-col bg-[#f9fafb] dark:bg-[#0d0e12] border-l border-black/[0.06] dark:border-white/[0.06] text-[#111827] dark:text-[#e5e7eb]">
      {/* Quiet Monochrome Header */}
      <div className="h-12 px-4 border-b border-black/[0.06] dark:border-white/[0.06] flex items-center justify-between shrink-0">
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="text-xs font-semibold text-[#111827] dark:text-[#f3f4f6]">
            Assistant
          </span>
          <span className="text-3xs text-[#6b7280] dark:text-[#71717a] truncate">
            {appNameFormatted}
          </span>
          {isSpeaking && (
            <span className="text-3xs text-[#2563eb] dark:text-[#60a5fa] animate-pulse">
              Speaking
            </span>
          )}
        </div>

        {onToggleMute && (
          <button
            type="button"
            onClick={onToggleMute}
            className={`p-1.5 rounded-md text-[#6b7280] hover:text-[#111827] dark:hover:text-white transition-colors cursor-pointer ${
              isAudioMuted ? "text-rose-500" : ""
            }`}
            aria-label={isAudioMuted ? "Unmute voice response" : "Mute voice response"}
            title={isAudioMuted ? "Unmute voice response" : "Mute voice response"}
          >
            {isAudioMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
        )}
      </div>

      {/* Messages Scroll Area */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        <CopilotFeed
          messages={messages}
          isLoading={isLoading}
          quickPrompts={currentPrompts}
          onQuickPrompt={(prompt) => !isLoading && onSendMessage(prompt)}
          onApproveAction={onApproveAction}
          onRejectAction={onRejectAction}
          onRollbackRun={onRollbackRun}
        />
      </div>

      {/* Bottom Composer */}
      <div className="p-3 border-t border-black/[0.06] dark:border-white/[0.06] shrink-0">
        <form
          onSubmit={handleSend}
          className="flex items-center gap-1.5 rounded-lg border border-black/[0.08] dark:border-white/[0.09] bg-white dark:bg-[#14161c] px-2.5 py-1.5 focus-within:border-black/25 dark:focus-within:border-white/25 transition-colors"
        >
          <input
            type="text"
            aria-label="Write an instruction"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={isListening ? "Listening..." : `Ask about ${appNameFormatted}...`}
            className="flex-1 bg-transparent text-xs text-[#111827] dark:text-[#f3f4f6] placeholder:text-[#71717a] focus:outline-none"
          />

          {onToggleListening && (
            <button
              type="button"
              onClick={onToggleListening}
              aria-label={isListening ? "Stop voice input" : "Start voice input"}
              className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                isListening
                  ? "bg-rose-500 text-white"
                  : "text-[#71717a] hover:text-[#111827] dark:hover:text-white"
              }`}
            >
              {isListening ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
            </button>
          )}

          <button
            type="submit"
            disabled={!input.trim() || isLoading}
            aria-label="Send instruction"
            className="w-6 h-6 rounded-md bg-[#111827] dark:bg-[#f4f4f5] text-white dark:text-[#09090b] hover:opacity-90 disabled:opacity-30 flex items-center justify-center transition-opacity cursor-pointer shrink-0"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
        </form>
      </div>
    </div>
  );
};
