"use client";

import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  MapPin,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { WorkspaceCalendarEvent } from "@/lib/workspace-service";
import { Modal } from "@/components/ui/Modal";
import {
  CopilotFeed,
  ChatMessageItem,
  HitlApprovalData,
} from "@/components/dashboard/CopilotFeed";

interface CalendarViewProps {
  events: WorkspaceCalendarEvent[];
  meetingsTodayCount: number;
  thisWeekHours: string;
  conflictsCount: number;
  userEmail: string;
  onRefresh?: () => void;
  isRefreshing?: boolean;
  onResolveConflict?: (event: WorkspaceCalendarEvent) => void;
  onCreateEventViaAgent?: (event: {
    title: string;
    startTime: string;
    endTime: string;
  }) => void;
  onRunCommand?: (prompt: string) => Promise<void>;
  chatMessages?: ChatMessageItem[];
  chatLoading?: boolean;
  onApproveAction?: (approval: HitlApprovalData, msgIndex: number) => Promise<void>;
  onRejectAction?: (approval: HitlApprovalData, msgIndex: number) => Promise<void>;
  onRollbackRun?: (runId: string, msgIndex: number) => Promise<void>;
  getAuthHeaders?: () => Promise<Record<string, string>>;
}

const WORK_HOURS = [
  { label: "8:00 AM", hour24: 8 },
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

function toYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getEventDateYmd(evt: WorkspaceCalendarEvent, todayYmd: string): string {
  if (evt.startTime && /^\d{4}-\d{2}-\d{2}/.test(evt.startTime)) {
    return evt.startTime.slice(0, 10);
  }
  return evt.isToday ? todayYmd : todayYmd;
}

function getEventMinutesFromStart(rawTime: string, startHour = 8): number {
  if (!rawTime) return (9 - startHour) * 60;
  let h = 9;
  let mins = 0;
  if (rawTime.includes("T")) {
    const d = new Date(rawTime);
    if (!Number.isNaN(d.getTime())) {
      h = d.getHours();
      mins = d.getMinutes();
    }
  } else {
    const m = rawTime.match(/(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?/i);
    if (m) {
      h = parseInt(m[1], 10);
      mins = m[2] ? parseInt(m[2], 10) : 0;
      const ampm = m[3]?.toUpperCase();
      if (ampm === "PM" && h < 12) h += 12;
      if (ampm === "AM" && h === 12) h = 0;
    }
  }
  return Math.max(0, (h - startHour) * 60 + mins);
}

const HOUR_ROW_PX = 76;

function formatEventClock(rawTime: string): string {
  if (!rawTime) return "";
  if (rawTime.includes("T")) {
    const d = new Date(rawTime);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit",
      });
    }
  }
  return rawTime.replace(/^Today,\s*/i, "");
}

export const CalendarView: React.FC<CalendarViewProps> = ({
  events: initialEvents,
  meetingsTodayCount,
  thisWeekHours,
  conflictsCount,
  onRefresh,
  isRefreshing = false,
  onResolveConflict,
  onCreateEventViaAgent,
  onRunCommand,
  chatMessages = [],
  chatLoading = false,
  onApproveAction,
  onRejectAction,
  onRollbackRun,
  getAuthHeaders,
}) => {
  const [events, setEvents] = useState<WorkspaceCalendarEvent[]>(initialEvents);
  const [calendarView, setCalendarView] = useState<"day" | "week" | "month">("week");
  const [anchorDate, setAnchorDate] = useState<Date>(() => new Date());
  const [selectedEvent, setSelectedEvent] = useState<WorkspaceCalendarEvent | null>(
    initialEvents.length > 0 ? initialEvents[0] : null
  );
  const [isCreatingEvent, setIsCreatingEvent] = useState(false);
  const [newEventTitle, setNewEventTitle] = useState("");
  const [newEventStartTime, setNewEventStartTime] = useState("3:00 PM");
  const [newEventEndTime, setNewEventEndTime] = useState("4:00 PM");
  const [newEventLocation, setNewEventLocation] = useState("Google Meet");
  const [quickCmd, setQuickCmd] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [isDeletingEvent, setIsDeletingEvent] = useState(false);
  const [isEventDetailsOpen, setIsEventDetailsOpen] = useState(false);
  const [calendarNotice, setCalendarNotice] = useState<string | null>(null);

  const openEventDetails = (evt: WorkspaceCalendarEvent) => {
    setSelectedEvent(evt);
    setConfirmDeleteId(null);
    setIsEventDetailsOpen(true);
  };

  const handleDeleteSelectedEvent = async (evt: WorkspaceCalendarEvent) => {
    setIsDeletingEvent(true);
    setCalendarNotice(null);
    const previousEvents = events;
    setEvents((prev) => prev.filter((item) => item.id !== evt.id));
    setSelectedEvent(null);
    setConfirmDeleteId(null);
    setIsEventDetailsOpen(false);

    try {
      if (getAuthHeaders) {
        const headers = await getAuthHeaders();
        const res = await fetch(
          `/api/workspace/sync/events/${encodeURIComponent(evt.id)}`,
          { method: "DELETE", headers }
        );
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          setEvents(previousEvents);
          setSelectedEvent(evt);
          setCalendarNotice(err?.detail || "Could not delete event from Google Calendar.");
          return;
        }
        setCalendarNotice(`Deleted "${evt.title}" from Calendar.`);
        setTimeout(() => setCalendarNotice(null), 4000);
        onRefresh?.();
      } else if (onRunCommand) {
        await onRunCommand(`Cancel calendar event "${evt.title}"`);
      }
    } catch {
      setEvents(previousEvents);
      setSelectedEvent(evt);
      setCalendarNotice("Network error deleting event.");
    } finally {
      setIsDeletingEvent(false);
    }
  };

  React.useEffect(() => {
    const timer = setTimeout(() => {
      setEvents(initialEvents);
      setSelectedEvent((prev) =>
        prev ?? (initialEvents.length > 0 ? initialEvents[0] : null)
      );
    }, 0);
    return () => clearTimeout(timer);
  }, [initialEvents]);

  const todayYmd = useMemo(() => toYmd(new Date()), []);

  const weekDays = useMemo(() => {
    const base = new Date(anchorDate);
    const day = base.getDay();
    const diffToMonday = day === 0 ? -6 : 1 - day;
    const monday = new Date(base);
    monday.setDate(base.getDate() + diffToMonday);
    const count = day === 0 || day === 6 ? 7 : 5;
    return Array.from({ length: count }, (_, idx) => {
      const d = new Date(monday);
      d.setDate(monday.getDate() + idx);
      return {
        date: d,
        ymd: toYmd(d),
        weekday: d.toLocaleDateString("en-US", { weekday: "short" }),
        dateText: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
        isToday: toYmd(d) === todayYmd,
      };
    });
  }, [anchorDate, todayYmd]);

  const monthCells = useMemo(() => {
    const year = anchorDate.getFullYear();
    const month = anchorDate.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<{ date: Date | null; ymd: string | null }> = [];
    for (let i = 0; i < firstDay; i++) cells.push({ date: null, ymd: null });
    for (let d = 1; d <= daysInMonth; d++) {
      const dt = new Date(year, month, d);
      cells.push({ date: dt, ymd: toYmd(dt) });
    }
    return cells;
  }, [anchorDate]);

  const headerSubtitle = useMemo(() => {
    if (calendarView === "week") {
      const first = weekDays[0]?.dateText || "";
      const last = weekDays[weekDays.length - 1]?.dateText || "";
      return `Week View · ${first} – ${last}`;
    }
    if (calendarView === "day") {
      return anchorDate.toLocaleDateString("en-US", {
        weekday: "long",
        month: "short",
        day: "numeric",
        year: "numeric",
      });
    }
    return anchorDate.toLocaleDateString("en-US", {
      month: "long",
      year: "numeric",
    });
  }, [calendarView, weekDays, anchorDate]);

  const stepAnchor = (direction: -1 | 1) => {
    const next = new Date(anchorDate);
    if (calendarView === "week") next.setDate(anchorDate.getDate() + direction * 7);
    else if (calendarView === "day") next.setDate(anchorDate.getDate() + direction);
    else next.setMonth(anchorDate.getMonth() + direction);
    setAnchorDate(next);
  };

  const handleCreateEvent = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEventTitle.trim()) return;

    const newEvt: WorkspaceCalendarEvent = {
      id: `evt_user_${Date.now()}`,
      title: newEventTitle.trim(),
      description: "Pending schedule confirmation",
      startTime: newEventStartTime,
      endTime: newEventEndTime,
      location: newEventLocation,
      status: "confirmed",
      conflictDetected: false,
      isToday: true,
      hours: 1,
    };

    setEvents((prev) => [newEvt, ...prev]);
    setSelectedEvent(newEvt);
    if (onCreateEventViaAgent) {
      onCreateEventViaAgent({
        title: newEventTitle.trim(),
        startTime: newEventStartTime,
        endTime: newEventEndTime,
      });
    }
    setIsCreatingEvent(false);
    setNewEventTitle("");
  };

  const handleLaunchPopout = () => {
    if (typeof window !== "undefined") {
      window.open(
        "https://calendar.google.com/calendar/u/0/r",
        "GoogleCalendarApp",
        "width=1200,height=850"
      );
    }
  };

  const handleQuickSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickCmd.trim() || chatLoading || !onRunCommand) return;
    const msg = quickCmd.trim();
    setQuickCmd("");
    await onRunCommand(msg);
  };

  return (
    <div className="h-full flex flex-col bg-[#f4f7fb] dark:bg-[#0c0d10] text-[#0f172a] dark:text-[#e2e8f0] overflow-hidden">
      {/* Top Toolbar matching reference layout */}
      <div className="px-7 lg:px-9 pt-5 pb-4 flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-4 min-w-0">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-[#0f172a] dark:text-[#f8fafc] leading-tight">
              Calendar
            </h1>
            <p className="text-sm text-[#64748b] dark:text-[#94a3b8]">
              {headerSubtitle}
            </p>
          </div>

          <div className="flex items-center gap-1 ml-2">
            <button
              type="button"
              onClick={() => stepAnchor(-1)}
              aria-label="Previous"
              className="p-1.5 rounded-lg border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#12151c] hover:bg-[#f8fafc] text-[#475569] dark:text-[#cbd5e1] cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => stepAnchor(1)}
              aria-label="Next"
              className="p-1.5 rounded-lg border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#12151c] hover:bg-[#f8fafc] text-[#475569] dark:text-[#cbd5e1] cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setAnchorDate(new Date())}
              className="ml-1 px-3 py-1.5 rounded-lg border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#12151c] hover:bg-[#f8fafc] text-xs font-medium text-[#0f172a] dark:text-white cursor-pointer"
            >
              Today
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <div className="inline-flex rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#12151c] p-0.5 text-sm">
            {(["day", "week", "month"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setCalendarView(mode)}
                className={`px-3.5 py-1.5 rounded-lg font-medium capitalize transition-colors cursor-pointer ${
                  calendarView === mode
                    ? "bg-[#eff6ff] dark:bg-[#1e293b] text-[#1d4ed8] dark:text-[#60a5fa]"
                    : "text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white"
                }`}
              >
                {mode}
              </button>
            ))}
          </div>

          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={isRefreshing}
              title="Refresh Calendar"
              aria-label="Refresh Calendar"
              className="p-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#12151c] text-[#475569] dark:text-[#cbd5e1] hover:bg-[#f8fafc] cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? "animate-spin" : ""}`} />
            </button>
          )}

          <button
            type="button"
            onClick={handleLaunchPopout}
            title="Open Google Calendar in new tab"
            aria-label="Open Google Calendar in new tab"
            className="p-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#12151c] text-[#475569] dark:text-[#cbd5e1] hover:bg-[#f8fafc] cursor-pointer"
          >
            <ExternalLink className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setIsCreatingEvent(true)}
            className="px-4 py-2 rounded-xl bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-sm font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>New Event</span>
          </button>
        </div>
      </div>

      {/* Main 2-Column Workspace: Left Calendar Grid | Right Agenda Safeguards Panel */}
      <div className="flex-1 px-7 lg:px-9 pb-6 flex flex-col xl:flex-row gap-6 min-h-0 overflow-hidden">
        {/* Left/Center Calendar Grid Card */}
        <div className="flex-1 min-w-0 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] flex flex-col overflow-hidden">
          {calendarView === "week" && (
            <div className="flex-1 flex flex-col overflow-auto">
              {/* Weekday Date Column Headers */}
              <div
                className="grid border-b border-[#e2e8f0] dark:border-white/[0.08] sticky top-0 bg-white dark:bg-[#12151c] z-10 shrink-0"
                style={{
                  gridTemplateColumns: `72px repeat(${weekDays.length}, minmax(0, 1fr))`,
                }}
              >
                <div className="py-3 px-2 border-r border-[#e2e8f0] dark:border-white/[0.08] text-right text-[11px] font-medium text-[#94a3b8] uppercase tracking-wider flex items-end justify-end">
                  Time
                </div>
                {weekDays.map((col) => (
                  <button
                    key={col.ymd}
                    type="button"
                    onClick={() => {
                      setAnchorDate(col.date);
                      setCalendarView("day");
                    }}
                    className={`py-3 px-2 text-center border-r border-[#f1f5f9] dark:border-white/[0.06] last:border-r-0 hover:bg-[#f8fafc] dark:hover:bg-white/[0.03] transition-colors cursor-pointer ${
                      col.isToday ? "bg-[#eff6ff]/80 dark:bg-[#1e293b]/60" : ""
                    }`}
                  >
                    <div
                      className={`text-xs font-medium ${
                        col.isToday
                          ? "text-[#2563eb] dark:text-[#60a5fa]"
                          : "text-[#64748b] dark:text-[#94a3b8]"
                      }`}
                    >
                      {col.weekday}
                    </div>
                    <div
                      className={`text-base font-bold mt-0.5 ${
                        col.isToday
                          ? "text-[#1d4ed8] dark:text-white"
                          : "text-[#0f172a] dark:text-[#f8fafc]"
                      }`}
                    >
                      {col.dateText}
                    </div>
                  </button>
                ))}
              </div>

              {/* Continuous Time Axis + Continuous Vertical Date Columns */}
              <div
                className="grid flex-1"
                style={{
                  gridTemplateColumns: `72px repeat(${weekDays.length}, minmax(0, 1fr))`,
                  minHeight: `${WORK_HOURS.length * HOUR_ROW_PX}px`,
                }}
              >
                {/* Leftmost Time Axis Column */}
                <div className="border-r border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c]">
                  {WORK_HOURS.map((slot) => (
                    <div
                      key={slot.label}
                      style={{ height: `${HOUR_ROW_PX}px` }}
                      className="px-2.5 pt-1.5 text-right text-xs font-medium text-[#94a3b8] dark:text-[#64748b] border-b border-[#f1f5f9] dark:border-white/[0.05] last:border-b-0 tabular-nums"
                    >
                      {slot.label}
                    </div>
                  ))}
                </div>

                {/* Vertical Date Columns */}
                {weekDays.map((col) => {
                  const colEvents = events.filter(
                    (ev) => getEventDateYmd(ev, todayYmd) === col.ymd
                  );
                  return (
                    <div
                      key={col.ymd}
                      className={`relative border-r border-[#f1f5f9] dark:border-white/[0.06] last:border-r-0 ${
                        col.isToday ? "bg-[#eff6ff]/25 dark:bg-[#1e293b]/20" : ""
                      }`}
                    >
                      {/* Hour Slots Backdrop (clickable to create event at that hour) */}
                      {WORK_HOURS.map((slot) => (
                        <div
                          key={`${col.ymd}-${slot.hour24}`}
                          style={{ height: `${HOUR_ROW_PX}px` }}
                          onClick={() => {
                            setNewEventStartTime(slot.label);
                            setIsCreatingEvent(true);
                          }}
                          className="border-b border-[#f1f5f9] dark:border-white/[0.05] last:border-b-0 hover:bg-[#f8fafc]/80 dark:hover:bg-white/[0.025] cursor-pointer transition-colors"
                        />
                      ))}

                      {/* Event Blocks positioned proportionally inside their Date Column */}
                      {colEvents.map((evt) => {
                        const minsFrom8am = getEventMinutesFromStart(evt.startTime, 8);
                        const durationHours = Math.max(0.75, Math.min(4, evt.hours || 1));
                        const topPx = Math.min(
                          (WORK_HOURS.length - 0.75) * HOUR_ROW_PX,
                          (minsFrom8am / 60) * HOUR_ROW_PX + 2
                        );
                        const heightPx = Math.max(70, durationHours * HOUR_ROW_PX - 6);
                        const isSelected = selectedEvent?.id === evt.id;
                        const startLabel = formatEventClock(evt.startTime);
                        const endLabel = formatEventClock(evt.endTime);
                        const timeRange = endLabel && endLabel !== startLabel
                          ? `${startLabel} – ${endLabel}`
                          : startLabel;
                        const locationLabel = evt.location || "Online";

                        return (
                          <button
                            key={evt.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEventDetails(evt);
                            }}
                            style={{
                              top: `${topPx}px`,
                              height: `${heightPx}px`,
                            }}
                            className={`absolute left-1 right-1 text-left px-2.5 py-2 rounded-xl border transition-all cursor-pointer overflow-hidden flex flex-col justify-between gap-1 ${
                              evt.conflictDetected
                                ? "border-amber-400 bg-amber-50/95 dark:bg-amber-950/70 shadow-2xs"
                                : isSelected
                                ? "border-[#2563eb] bg-[#eff6ff] dark:bg-[#1e293b] shadow-xs"
                                : "border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#161920] hover:border-[#94a3b8] shadow-2xs"
                            }`}
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="text-[10px] font-medium text-[#64748b] dark:text-[#94a3b8] tabular-nums truncate">
                                  {timeRange}
                                </span>
                                <span
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                    evt.conflictDetected ? "bg-amber-500" : "bg-emerald-500"
                                  }`}
                                  title={evt.conflictDetected ? "Conflict" : "Confirmed"}
                                />
                              </div>
                              <div className="text-xs font-semibold text-[#0f172a] dark:text-[#f8fafc] line-clamp-2 leading-snug">
                                {evt.title}
                              </div>
                            </div>
                            <div className="flex items-center justify-between gap-1.5 text-[10px] leading-tight">
                              <span className="text-[#64748b] dark:text-[#94a3b8] truncate">
                                {locationLabel}
                              </span>
                              <span
                                className={`font-medium shrink-0 ${
                                  evt.conflictDetected
                                    ? "text-amber-700 dark:text-amber-400"
                                    : "text-emerald-700 dark:text-emerald-400"
                                }`}
                              >
                                {evt.conflictDetected ? "Conflict" : "Confirmed"}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {calendarView === "day" && (
            <div className="flex-1 overflow-y-auto p-5 space-y-2">
              <div className="pb-3 border-b border-[#f1f5f9] dark:border-white/[0.06] flex items-center justify-between">
                <div className="text-base font-semibold text-[#0f172a] dark:text-white">
                  {anchorDate.toLocaleDateString("en-US", {
                    weekday: "long",
                    month: "long",
                    day: "numeric",
                  })}
                </div>
                <span className="text-sm text-[#64748b] dark:text-[#94a3b8]">
                  {meetingsTodayCount} today · {thisWeekHours} this week
                </span>
              </div>

              <div className="divide-y divide-[#f1f5f9] dark:divide-white/[0.05]">
                {WORK_HOURS.map((slot) => {
                  const anchorYmd = toYmd(anchorDate);
                  const matched = events.filter(
                    (ev) =>
                      getEventDateYmd(ev, todayYmd) === anchorYmd &&
                      Math.floor(getEventMinutesFromStart(ev.startTime, 0) / 60) === slot.hour24
                  );
                  return (
                    <div
                      key={slot.label}
                      className="flex items-start gap-4 py-3 min-h-[60px] group"
                    >
                      <div className="w-20 text-right text-sm font-medium text-[#94a3b8] shrink-0 tabular-nums pt-1">
                        {slot.label}
                      </div>
                      <div className="flex-1 min-w-0">
                        {matched.length > 0 ? (
                          <div className="space-y-2">
                            {matched.map((evt) => (
                              <div
                                key={evt.id}
                                onClick={() => openEventDetails(evt)}
                                className={`p-3.5 rounded-xl border-l-[3px] border cursor-pointer flex items-center justify-between gap-3 ${
                                  evt.conflictDetected
                                    ? "border-amber-400 border-l-amber-500 bg-amber-50/70 dark:bg-amber-950/30"
                                    : "border-[#e2e8f0] dark:border-white/[0.1] border-l-emerald-600 bg-white dark:bg-[#161920]"
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="text-sm font-semibold text-[#0f172a] dark:text-white truncate">
                                    {evt.title}
                                  </div>
                                  <div className="text-xs text-[#64748b] dark:text-[#94a3b8] mt-0.5">
                                    {formatEventClock(evt.startTime)} –{" "}
                                    {formatEventClock(evt.endTime)}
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
                                  {evt.conflictDetected ? "Conflict" : "Confirmed"}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setNewEventStartTime(slot.label);
                              setIsCreatingEvent(true);
                            }}
                            className="text-xs text-[#94a3b8] opacity-0 group-hover:opacity-100 py-1 cursor-pointer transition-opacity"
                          >
                            + Schedule at {slot.label}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {calendarView === "month" && (
            <div className="flex-1 overflow-y-auto p-5 flex flex-col">
              <div className="grid grid-cols-7 text-center text-xs font-semibold text-[#64748b] dark:text-[#94a3b8] pb-2 border-b border-[#f1f5f9] dark:border-white/[0.06]">
                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                  <div key={d}>{d}</div>
                ))}
              </div>
              <div className="grid grid-cols-7 flex-1 divide-x divide-y divide-[#f1f5f9] dark:divide-white/[0.05]">
                {monthCells.map((cell, i) => {
                  if (!cell.date || !cell.ymd) {
                    return <div key={`empty-${i}`} className="min-h-[92px] bg-[#f8fafc]/40 dark:bg-black/10" />;
                  }
                  const dayEvents = events.filter(
                    (ev) => getEventDateYmd(ev, todayYmd) === cell.ymd
                  );
                  const isToday = cell.ymd === todayYmd;
                  return (
                    <button
                      key={cell.ymd}
                      type="button"
                      onClick={() => {
                        setAnchorDate(cell.date as Date);
                        setCalendarView("day");
                      }}
                      className={`min-h-[92px] p-2 text-left flex flex-col gap-1 hover:bg-[#f8fafc] dark:hover:bg-white/[0.03] cursor-pointer ${
                        isToday ? "bg-[#eff6ff]/60 dark:bg-[#1e293b]/40" : ""
                      }`}
                    >
                      <span
                        className={`text-xs font-semibold w-6 h-6 rounded-full flex items-center justify-center ${
                          isToday
                            ? "bg-[#2563eb] text-white"
                            : "text-[#0f172a] dark:text-[#f8fafc]"
                        }`}
                      >
                        {cell.date.getDate()}
                      </span>
                      {dayEvents.slice(0, 2).map((ev) => (
                        <div
                          key={ev.id}
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            openEventDetails(ev);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.stopPropagation();
                              openEventDetails(ev);
                            }
                          }}
                          className={`text-[11px] truncate px-1.5 py-0.5 rounded cursor-pointer transition-colors ${
                            selectedEvent?.id === ev.id
                              ? "bg-[#2563eb] text-white"
                              : "bg-[#eff6ff] dark:bg-[#1e293b] text-[#1d4ed8] dark:text-[#93c5fd] hover:bg-[#dbeafe]"
                          }`}
                        >
                          {ev.title}
                        </div>
                      ))}
                      {dayEvents.length > 2 && (
                        <span className="text-[10px] text-[#64748b]">
                          +{dayEvents.length - 2} more
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right Panel: Agenda Safeguards & Schedule Actions (Matches reference card, zero chips) */}
        <aside
          aria-label="Agenda Safeguards"
          className="w-full xl:w-80 2xl:w-96 shrink-0 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-5 flex flex-col gap-4 overflow-y-auto"
        >
          <div className="pb-3 border-b border-[#f1f5f9] dark:border-white/[0.06]">
            <h2 className="text-base font-semibold text-[#0f172a] dark:text-[#f8fafc]">
              Agenda Safeguards
            </h2>
            <p className="text-xs text-[#64748b] dark:text-[#94a3b8] mt-0.5">
              PACT Hub ·{" "}
              {conflictsCount > 0
                ? `${conflictsCount} conflict${conflictsCount > 1 ? "s" : ""} detected`
                : "No schedule conflicts"}
            </p>
          </div>

          {calendarNotice && (
            <div className="px-3 py-2 rounded-xl border border-[#2563eb]/25 bg-[#eff6ff] dark:bg-[#1e293b] text-xs font-medium text-[#1d4ed8] dark:text-[#93c5fd]">
              {calendarNotice}
            </div>
          )}

          {selectedEvent ? (
            <div className="p-4 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] space-y-3">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-sm font-semibold text-[#0f172a] dark:text-white">
                  {selectedEvent.title}
                </h3>
                <span
                  className={`text-xs font-medium shrink-0 ${
                    selectedEvent.conflictDetected
                      ? "text-amber-700 dark:text-amber-400"
                      : "text-emerald-700 dark:text-emerald-400"
                  }`}
                >
                  {selectedEvent.conflictDetected ? "Conflict" : "Confirmed"}
                </span>
              </div>

              <div className="space-y-1.5 text-xs text-[#475569] dark:text-[#94a3b8]">
                <div className="flex items-center gap-2">
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {formatEventClock(selectedEvent.startTime)} –{" "}
                    {formatEventClock(selectedEvent.endTime)}
                  </span>
                </div>
                {selectedEvent.location && (
                  <div className="flex items-center gap-2">
                    <MapPin className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{selectedEvent.location}</span>
                  </div>
                )}
              </div>

              {selectedEvent.description && (
                <p className="text-xs text-[#64748b] dark:text-[#94a3b8] leading-relaxed">
                  {selectedEvent.description}
                </p>
              )}

              {selectedEvent.conflictDetected && onResolveConflict && (
                <button
                  type="button"
                  onClick={() => onResolveConflict(selectedEvent)}
                  className="w-full py-2 px-3 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Propose Alternative Time</span>
                </button>
              )}

              <div className="pt-2 border-t border-[#e2e8f0] dark:border-white/[0.08] flex items-center justify-between gap-2">
                {confirmDeleteId === selectedEvent.id ? (
                  <>
                    <button
                      type="button"
                      disabled={isDeletingEvent}
                      onClick={() => void handleDeleteSelectedEvent(selectedEvent)}
                      className="flex-1 py-1.5 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                    >
                      {isDeletingEvent ? "Deleting..." : "Confirm Delete"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="py-1.5 px-3 rounded-lg border border-[#cbd5e1] dark:border-white/[0.15] text-xs font-medium text-[#475569] dark:text-[#cbd5e1] hover:bg-white dark:hover:bg-white/[0.05] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(selectedEvent.id)}
                    className="w-full py-1.5 px-3 rounded-lg border border-rose-200 dark:border-rose-500/30 bg-white dark:bg-[#12151c] hover:bg-rose-50 dark:hover:bg-rose-500/10 text-rose-600 dark:text-rose-400 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Event</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] text-sm text-[#64748b] dark:text-[#94a3b8] space-y-2">
              <div className="font-medium text-[#0f172a] dark:text-white">
                {meetingsTodayCount} meetings today · {thisWeekHours} scheduled
              </div>
              <p className="text-xs leading-relaxed">
                Select any block on the calendar grid to inspect details, or ask PACT below to check availability and schedule meetings.
              </p>
            </div>
          )}

          {(chatMessages.length > 0 || chatLoading) && (
            <div className="flex-1 min-h-0 overflow-y-auto pr-0.5">
              <CopilotFeed
                compact
                messages={chatMessages}
                isLoading={chatLoading}
                onApproveAction={onApproveAction}
                onRejectAction={onRejectAction}
                onRollbackRun={onRollbackRun}
              />
            </div>
          )}

          {onRunCommand && (
            <form
              onSubmit={handleQuickSubmit}
              className="mt-auto pt-2 flex items-center gap-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-[#f8fafc] dark:bg-[#161920] px-3 py-2 focus-within:border-[#2563eb]"
            >
              <input
                type="text"
                aria-label="Schedule command"
                value={quickCmd}
                onChange={(e) => setQuickCmd(e.target.value)}
                placeholder="Ask to reschedule or check conflicts..."
                className="flex-1 bg-transparent text-xs text-[#0f172a] dark:text-white placeholder:text-[#94a3b8] focus:outline-none"
              />
              <button
                type="submit"
                disabled={!quickCmd.trim() || chatLoading}
                aria-label="Run schedule command"
                className="p-1.5 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] disabled:opacity-40 text-white cursor-pointer"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
            </form>
          )}
        </aside>
      </div>

      {/* Create Event Modal (Native Dialog) */}
      <Modal
        isOpen={isCreatingEvent}
        onClose={() => setIsCreatingEvent(false)}
        title="Schedule New Event"
        maxWidth="md"
      >
        <form onSubmit={handleCreateEvent} className="space-y-4">
          <div>
            <label
              htmlFor="new-event-title"
              className="block text-xs font-semibold text-[#475569] dark:text-[#94a3b8] mb-1.5"
            >
              Event Title
            </label>
            <input
              id="new-event-title"
              type="text"
              required
              value={newEventTitle}
              onChange={(e) => setNewEventTitle(e.target.value)}
              placeholder="e.g., Product Roadmap Sync"
              className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#161920] text-sm text-[#0f172a] dark:text-white focus:outline-none focus:border-[#2563eb]"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="new-event-start"
                className="block text-xs font-semibold text-[#475569] dark:text-[#94a3b8] mb-1.5"
              >
                Start Time
              </label>
              <input
                id="new-event-start"
                type="text"
                value={newEventStartTime}
                onChange={(e) => setNewEventStartTime(e.target.value)}
                placeholder="3:00 PM"
                className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#161920] text-sm text-[#0f172a] dark:text-white focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="new-event-end"
                className="block text-xs font-semibold text-[#475569] dark:text-[#94a3b8] mb-1.5"
              >
                End Time
              </label>
              <input
                id="new-event-end"
                type="text"
                value={newEventEndTime}
                onChange={(e) => setNewEventEndTime(e.target.value)}
                placeholder="4:00 PM"
                className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#161920] text-sm text-[#0f172a] dark:text-white focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="new-event-location"
              className="block text-xs font-semibold text-[#475569] dark:text-[#94a3b8] mb-1.5"
            >
              Location / Meeting Link
            </label>
            <input
              id="new-event-location"
              type="text"
              value={newEventLocation}
              onChange={(e) => setNewEventLocation(e.target.value)}
              placeholder="Google Meet"
              className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#161920] text-sm text-[#0f172a] dark:text-white focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => setIsCreatingEvent(false)}
              className="px-4 py-2 rounded-lg border border-[#e2e8f0] dark:border-white/[0.12] text-xs font-medium text-[#475569] dark:text-[#cbd5e1] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-xs font-semibold cursor-pointer"
            >
              Save Event
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={isEventDetailsOpen && Boolean(selectedEvent)}
        onClose={() => {
          setIsEventDetailsOpen(false);
          setConfirmDeleteId(null);
        }}
        title="Event Details"
        maxWidth="md"
      >
        {selectedEvent && (
          <div className="space-y-4 text-left">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-lg font-semibold text-[#0f172a] dark:text-white leading-snug">
                {selectedEvent.title}
              </h3>
              <span
                className={`text-xs font-semibold shrink-0 pt-1 ${
                  selectedEvent.conflictDetected
                    ? "text-amber-700 dark:text-amber-400"
                    : "text-emerald-700 dark:text-emerald-400"
                }`}
              >
                {selectedEvent.conflictDetected ? "Conflict" : "Confirmed"}
              </span>
            </div>

            <div className="p-3.5 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] space-y-2 text-sm text-[#334155] dark:text-[#cbd5e1]">
              <div className="flex items-center gap-2.5">
                <Clock className="w-4 h-4 text-[#64748b] shrink-0" />
                <span>
                  {formatEventClock(selectedEvent.startTime)} –{" "}
                  {formatEventClock(selectedEvent.endTime)}
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <MapPin className="w-4 h-4 text-[#64748b] shrink-0" />
                <span className="truncate">{selectedEvent.location || "Online"}</span>
              </div>
            </div>

            {selectedEvent.description && (
              <div className="space-y-1">
                <div className="text-xs font-semibold uppercase tracking-wider text-[#64748b] dark:text-[#94a3b8]">
                  Details
                </div>
                <p className="text-sm text-[#475569] dark:text-[#cbd5e1] leading-relaxed whitespace-pre-wrap">
                  {selectedEvent.description}
                </p>
              </div>
            )}

            {selectedEvent.conflictDetected && onResolveConflict && (
              <button
                type="button"
                onClick={() => {
                  const target = selectedEvent;
                  setIsEventDetailsOpen(false);
                  onResolveConflict(target);
                }}
                className="w-full py-2.5 px-4 rounded-xl bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-sm font-medium flex items-center justify-center gap-2 cursor-pointer"
              >
                <AlertTriangle className="w-4 h-4" />
                <span>Propose Alternative Time</span>
              </button>
            )}

            <div className="pt-3 border-t border-[#e2e8f0] dark:border-white/[0.08] flex items-center justify-between gap-2.5">
              {confirmDeleteId === selectedEvent.id ? (
                <div className="flex items-center gap-2 w-full">
                  <button
                    type="button"
                    disabled={isDeletingEvent}
                    onClick={() => void handleDeleteSelectedEvent(selectedEvent)}
                    className="flex-1 py-2 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-sm font-medium cursor-pointer"
                  >
                    {isDeletingEvent ? "Deleting..." : "Confirm Delete"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(null)}
                    className="py-2 px-4 rounded-xl border border-[#cbd5e1] dark:border-white/[0.15] text-sm font-medium text-[#475569] dark:text-[#cbd5e1] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(selectedEvent.id)}
                    className="py-2 px-4 rounded-xl border border-rose-200 dark:border-rose-500/30 bg-white dark:bg-[#12151c] hover:bg-rose-50 dark:hover:bg-rose-500/10 text-rose-600 dark:text-rose-400 text-sm font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Delete Event</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsEventDetailsOpen(false);
                      setConfirmDeleteId(null);
                    }}
                    className="py-2 px-4 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] text-sm font-medium text-[#475569] dark:text-[#cbd5e1] cursor-pointer"
                  >
                    Close
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
