"use client";

import React, { useState } from "react";
import { Plus } from "lucide-react";
import { WorkspaceCalendarEvent } from "@/lib/workspace-service";

interface DailyAgendaTimelineProps {
  events: WorkspaceCalendarEvent[];
  onOpenCalendar: () => void;
  onResolveConflict: (event: WorkspaceCalendarEvent) => void;
  onScheduleClick: () => void;
}

const TIMELINE_HOURS = [
  { label: "9:00 AM", hour24: 9 },
  { label: "10:00 AM", hour24: 10 },
  { label: "11:00 AM", hour24: 11 },
  { label: "12:00 PM", hour24: 12 },
  { label: "1:00 PM", hour24: 13 },
  { label: "2:00 PM", hour24: 14 },
  { label: "3:00 PM", hour24: 15 },
  { label: "4:00 PM", hour24: 16 },
  { label: "5:00 PM", hour24: 17 },
];

function extractHour24(rawTime: string): number | null {
  if (!rawTime) return null;
  if (rawTime.includes("T")) {
    const d = new Date(rawTime);
    if (!Number.isNaN(d.getTime())) return d.getHours();
  }
  const m = rawTime.match(/(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?/i);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const ampm = m[3]?.toUpperCase();
  if (ampm === "PM" && h < 12) h += 12;
  if (ampm === "AM" && h === 12) h = 0;
  return h;
}

function formatClock(rawTime: string): string {
  if (!rawTime) return "";
  if (rawTime.includes("T")) {
    const d = new Date(rawTime);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    }
  }
  return rawTime;
}

export const DailyAgendaTimeline: React.FC<DailyAgendaTimelineProps> = ({
  events,
  onOpenCalendar,
  onResolveConflict,
  onScheduleClick,
}) => {
  const [mode, setMode] = useState<"day" | "list">("day");

  const todayLabel = new Date().toLocaleDateString("en-US", {
    weekday: "long",
  });

  const todayEvents = events.filter((e) => e.isToday !== false);

  const getHourEvents = (targetHour24: number) =>
    todayEvents.filter((ev) => extractHour24(ev.startTime) === targetHour24);

  return (
    <section
      aria-label="Daily Agenda Timeline"
      className="rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-6 flex flex-col min-h-0"
    >
      {/* Header matching mockup: Title + Subtitle left, Day | Agenda switcher right */}
      <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#f1f5f9] dark:border-white/[0.06] shrink-0">
        <div>
          <h2 className="text-base font-semibold text-[#0f172a] dark:text-[#f8fafc]">
            Daily Agenda Timeline
          </h2>
          <p className="text-sm text-[#64748b] dark:text-[#94a3b8] mt-0.5">
            Today · {todayLabel}
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="inline-flex rounded-lg border border-[#e2e8f0] dark:border-white/[0.1] bg-[#f8fafc] dark:bg-[#181b22] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setMode("day")}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                mode === "day"
                  ? "bg-white dark:bg-[#252a34] text-[#0f172a] dark:text-white shadow-2xs"
                  : "text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white"
              }`}
            >
              Day
            </button>
            <button
              type="button"
              onClick={() => setMode("list")}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                mode === "list"
                  ? "bg-white dark:bg-[#252a34] text-[#0f172a] dark:text-white shadow-2xs"
                  : "text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white"
              }`}
            >
              Agenda
            </button>
          </div>
          <button
            type="button"
            onClick={onOpenCalendar}
            className="text-sm font-medium text-[#2563eb] dark:text-[#60a5fa] hover:underline cursor-pointer"
          >
            Open
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto pt-4 pr-1 min-h-0">
        {mode === "day" ? (
          <div className="space-y-1">
            {events.length === 0 && (
              <div className="mb-3 px-4 py-3 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] flex items-center justify-between gap-2 text-sm text-[#64748b] dark:text-[#94a3b8]">
                <span>No meetings scheduled today</span>
                <button
                  type="button"
                  onClick={onScheduleClick}
                  className="text-sm font-medium text-[#2563eb] dark:text-[#60a5fa] hover:underline flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  <span>Schedule</span>
                </button>
              </div>
            )}

            {TIMELINE_HOURS.map((slot) => {
              const slotEvents = getHourEvents(slot.hour24);
              return (
                <div
                  key={slot.label}
                  className="flex items-start gap-4 min-h-[44px] group"
                >
                  <div className="w-16 text-right text-xs font-medium text-[#94a3b8] dark:text-[#64748b] pt-2 shrink-0 tabular-nums">
                    {slot.label}
                  </div>
                  <div className="flex-1 min-w-0 border-t border-[#f1f5f9] dark:border-white/[0.05] pt-1.5 pb-2">
                    {slotEvents.length > 0 ? (
                      <div className="space-y-1.5">
                        {slotEvents.map((evt) => (
                          <div
                            key={evt.id}
                            onClick={() =>
                              evt.conflictDetected
                                ? onResolveConflict(evt)
                                : onOpenCalendar()
                            }
                            className={`px-3.5 py-2.5 rounded-lg border-l-[3px] flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                              evt.conflictDetected
                                ? "border-l-amber-500 bg-amber-50/70 dark:bg-amber-950/25 hover:bg-amber-50 dark:hover:bg-amber-950/35"
                                : "border-l-emerald-600 bg-emerald-50/60 dark:bg-emerald-950/20 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="text-sm font-medium text-[#0f172a] dark:text-[#f1f5f9] truncate">
                                {evt.title}
                              </div>
                              <div className="text-xs text-[#64748b] dark:text-[#94a3b8] tabular-nums truncate">
                                {formatClock(evt.startTime)} – {formatClock(evt.endTime)}
                                {evt.location ? ` · ${evt.location}` : ""}
                              </div>
                            </div>
                            <span
                              className={`text-xs font-medium shrink-0 ${
                                evt.conflictDetected
                                  ? "text-amber-700 dark:text-amber-400"
                                  : "text-emerald-700 dark:text-emerald-400"
                              }`}
                            >
                              {evt.conflictDetected ? "Conflict · Resolve" : "Confirmed"}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={onScheduleClick}
                        className="w-full text-left text-xs text-[#94a3b8] opacity-0 group-hover:opacity-100 transition-opacity py-1.5 cursor-pointer"
                      >
                        + Add at {slot.label}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : events.length > 0 ? (
          <div className="divide-y divide-[#f1f5f9] dark:divide-white/[0.06]">
            {events.map((evt) => (
              <div
                key={evt.id}
                onClick={onOpenCalendar}
                className="py-3 flex items-center justify-between gap-3 cursor-pointer hover:bg-[#f8fafc] dark:hover:bg-white/[0.02] px-1 rounded"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[#0f172a] dark:text-[#f1f5f9] truncate">
                    {evt.title}
                  </div>
                  <div className="text-xs text-[#64748b] dark:text-[#94a3b8] tabular-nums">
                    {formatClock(evt.startTime)} – {formatClock(evt.endTime)}
                    {evt.location ? ` · ${evt.location}` : ""}
                  </div>
                </div>
                {evt.conflictDetected ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onResolveConflict(evt);
                    }}
                    className="text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline shrink-0 cursor-pointer"
                  >
                    Resolve conflict
                  </button>
                ) : (
                  <span className="text-xs text-emerald-700 dark:text-emerald-400 shrink-0">
                    Confirmed
                  </span>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="py-8 text-center text-sm text-[#64748b] dark:text-[#94a3b8]">
            No meetings on your calendar today.
          </div>
        )}
      </div>
    </section>
  );
};
