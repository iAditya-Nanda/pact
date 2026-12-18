"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Calendar,
  CheckCircle2,
  HelpCircle,
  Link2,
  LogOut,
  Mail,
  Moon,
  Plus,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Sun,
  Trash2,
  CheckSquare,
} from "lucide-react";

export interface UserPreferenceItem {
  preference_id: string;
  user_id: string;
  scope: string;
  rule_key: string;
  description: string;
  constraint_type: "HARD" | "SOFT" | string;
  parameters: Record<string, unknown>;
  allowed_overrides: string[];
  is_active: boolean;
}

interface PreferencesViewProps {
  userId: string;
  userEmail: string;
  displayName: string;
  isLiveGoogleData: boolean;
  isConnectingGoogle: boolean;
  onConnectGoogle: () => void;
  getAuthHeaders: () => Promise<Record<string, string>>;
  isDark: boolean;
  onToggleTheme: () => void;
  onOpenTour: () => void;
  onSignOut: () => void;
}

type ActiveTab = "rules" | "account";
type ScopeFilter = "ALL" | "CALENDAR" | "EMAIL" | "TASK";
type CalendarRuleMode = "earliest" | "window" | "latest";

function formatRuleParameters(pref: UserPreferenceItem): string | null {
  const params = pref.parameters || {};
  const parts: string[] = [];
  if (params.cutoff_time) parts.push(`Earliest: ${String(params.cutoff_time)}`);
  if (params.latest_time) parts.push(`Latest: ${String(params.latest_time)}`);
  if (params.start_time && params.end_time) {
    const dayPrefix = params.day ? `${String(params.day)} ` : "";
    parts.push(`Protected window: ${dayPrefix}${String(params.start_time)}–${String(params.end_time)}`);
  }
  if (params.day && params.cutoff) {
    parts.push(`${String(params.day)} after ${String(params.cutoff)}`);
  }
  if (Array.isArray(params.blocked_recipients) && params.blocked_recipients.length > 0) {
    parts.push(`Blocked: ${params.blocked_recipients.map(String).join(", ")}`);
  }
  if (Array.isArray(pref.allowed_overrides) && pref.allowed_overrides.length > 0) {
    parts.push(`VIP overrides: ${pref.allowed_overrides.join(", ")}`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export const PreferencesView: React.FC<PreferencesViewProps> = ({
  userId,
  userEmail,
  displayName,
  isLiveGoogleData,
  isConnectingGoogle,
  onConnectGoogle,
  getAuthHeaders,
  isDark,
  onToggleTheme,
  onOpenTour,
  onSignOut,
}) => {
  const [activeTab, setActiveTab] = useState<ActiveTab>("rules");
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("ALL");

  const [prefs, setPrefs] = useState<UserPreferenceItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Add Preference Form state
  const [description, setDescription] = useState("");
  const [scope, setScope] = useState<"CALENDAR" | "EMAIL" | "TASK">("CALENDAR");
  const [constraintType, setConstraintType] = useState<"SOFT" | "HARD">("SOFT");
  const [calendarRuleMode, setCalendarRuleMode] = useState<CalendarRuleMode>("earliest");
  const [cutoffTime, setCutoffTime] = useState("10:00");
  const [windowStart, setWindowStart] = useState("15:00");
  const [windowEnd, setWindowEnd] = useState("16:30");
  const [windowDay, setWindowDay] = useState("");
  const [latestTime, setLatestTime] = useState("18:00");
  const [vipOverridesText, setVipOverridesText] = useState("");
  const [blockedRecipientsText, setBlockedRecipientsText] = useState("");

  const loadPreferences = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/preferences?userId=${encodeURIComponent(userId)}`,
        { headers }
      );
      if (res.ok) {
        const data = await res.json();
        setPrefs(Array.isArray(data) ? data : []);
      } else {
        setError("Could not load preferences from agent backend.");
      }
    } catch {
      setError("Agent backend unreachable.");
    } finally {
      setLoading(false);
    }
  }, [getAuthHeaders, userId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadPreferences();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadPreferences]);

  const handleCreatePreference = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!description.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    setBanner(null);

    try {
      const headers = await getAuthHeaders();
      const baseSlug = description
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "")
        .slice(0, 36);

      let ruleKey = baseSlug || `rule_${Date.now()}`;
      let parameters: Record<string, unknown> = {};
      const allowedOverrides = vipOverridesText
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);

      if (scope === "CALENDAR") {
        if (calendarRuleMode === "earliest") {
          ruleKey = ruleKey.includes("before") || ruleKey.includes("earliest")
            ? ruleKey
            : `earliest_${ruleKey}`;
          parameters = { cutoff_time: cutoffTime };
        } else if (calendarRuleMode === "window") {
          ruleKey = `window_${ruleKey}`;
          parameters = {
            start_time: windowStart,
            end_time: windowEnd,
            ...(windowDay ? { day: windowDay } : {}),
          };
        } else {
          ruleKey = `latest_${ruleKey}`;
          parameters = { latest_time: latestTime };
        }
      } else if (scope === "EMAIL") {
        const blockedRecipients = blockedRecipientsText
          .split(",")
          .map((v) => v.trim().toLowerCase())
          .filter(Boolean);
        if (blockedRecipients.length > 0) {
          parameters = { blocked_recipients: blockedRecipients };
        }
      }

      const res = await fetch("/api/preferences", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          user_id: userId,
          scope,
          rule_key: ruleKey,
          description: description.trim(),
          constraint_type: constraintType,
          parameters,
          allowed_overrides: constraintType === "SOFT" ? allowedOverrides : [],
          is_active: true,
        }),
      });

      if (res.ok) {
        setDescription("");
        setVipOverridesText("");
        setBlockedRecipientsText("");
        setBanner("Preference rule saved and synced with policy engine.");
        await loadPreferences();
      } else {
        setError("Failed to save rule.");
      }
    } catch {
      setError("Failed to connect to preferences service.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeletePreference = async (prefId: string, desc: string) => {
    setPrefs((prev) => prev.filter((p) => p.preference_id !== prefId));
    setBanner(`Removed rule "${desc}".`);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/preferences?id=${encodeURIComponent(prefId)}`, {
        method: "DELETE",
        headers,
      });
      if (!res.ok) {
        await loadPreferences();
      }
    } catch {
      await loadPreferences();
    }
  };

  const filteredPrefs = useMemo(() => {
    if (scopeFilter === "ALL") return prefs;
    return prefs.filter((p) => String(p.scope).toUpperCase() === scopeFilter);
  }, [prefs, scopeFilter]);

  const hardCount = prefs.filter((p) => p.constraint_type === "HARD").length;
  const softCount = prefs.filter((p) => p.constraint_type === "SOFT").length;
  const calendarCount = prefs.filter((p) => String(p.scope).toUpperCase() === "CALENDAR").length;

  return (
    <div className="h-full flex flex-col bg-[#f4f7fb] dark:bg-[#0c0d10] text-[#0f172a] dark:text-[#e2e8f0] overflow-hidden">
      {/* Top Header */}
      <div className="px-7 lg:px-9 pt-5 pb-3 flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0f172a] dark:text-[#f8fafc] leading-tight">
            Preferences
          </h1>
          <p className="text-sm text-[#64748b] dark:text-[#94a3b8]">
            Policy rules, scheduling constraints, Google Workspace sync, and interface settings
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadPreferences()}
          disabled={loading}
          className="px-3.5 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#12151c] hover:bg-[#f8fafc] text-sm font-medium text-[#334155] dark:text-[#cbd5e1] flex items-center gap-2 cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Underline Tab Bar */}
      <div className="px-7 lg:px-9 border-b border-[#e2e8f0] dark:border-white/[0.08] flex items-center gap-6 text-sm shrink-0">
        <button
          type="button"
          onClick={() => setActiveTab("rules")}
          className={`py-2.5 border-b-2 font-medium transition-colors cursor-pointer ${
            activeTab === "rules"
              ? "border-[#2563eb] text-[#1d4ed8] dark:text-[#60a5fa]"
              : "border-transparent text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white"
          }`}
        >
          Policy Rules ({prefs.length})
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("account")}
          className={`py-2.5 border-b-2 font-medium transition-colors cursor-pointer ${
            activeTab === "account"
              ? "border-[#2563eb] text-[#1d4ed8] dark:text-[#60a5fa]"
              : "border-transparent text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white"
          }`}
        >
          Workspace &amp; Account
        </button>
      </div>

      {/* Workspace Body */}
      <div className="flex-1 px-7 lg:px-9 py-5 flex flex-col gap-5 min-h-0 overflow-y-auto">
        {banner && (
          <div className="px-4 py-3 rounded-xl border border-[#2563eb]/30 bg-[#eff6ff] dark:bg-[#1e293b] text-sm font-medium text-[#1d4ed8] dark:text-[#93c5fd] shrink-0">
            {banner}
          </div>
        )}
        {error && (
          <div
            role="alert"
            className="px-4 py-3 rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 text-sm font-medium text-rose-700 dark:text-rose-300 shrink-0"
          >
            {error}
          </div>
        )}

        {activeTab === "rules" ? (
          <>
            {/* Summary Row */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 shrink-0">
              <div className="p-4 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c]">
                <div className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">
                  Active Rules
                </div>
                <div className="text-2xl font-bold text-[#0f172a] dark:text-white mt-1 tabular-nums">
                  {prefs.length}
                </div>
              </div>

              <div className="p-4 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c]">
                <div className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">
                  Hard Blocks
                </div>
                <div className="text-2xl font-bold text-rose-700 dark:text-rose-400 mt-1 tabular-nums">
                  {hardCount}
                </div>
              </div>

              <div className="p-4 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c]">
                <div className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">
                  Soft Warnings
                </div>
                <div className="text-2xl font-bold text-[#2563eb] dark:text-[#60a5fa] mt-1 tabular-nums">
                  {softCount}
                </div>
              </div>

              <div className="p-4 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c]">
                <div className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8]">
                  Calendar Guardrails
                </div>
                <div className="text-2xl font-bold text-[#0f172a] dark:text-white mt-1 tabular-nums">
                  {calendarCount}
                </div>
              </div>
            </div>

            {/* 2-Column Split: Active Rules List (7 cols) + Create Rule Form (5 cols) */}
            <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-6 min-h-0">
              {/* Left Panel: Active Policy Rules */}
              <section
                aria-label="Active Policy Rules"
                className="lg:col-span-7 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] flex flex-col min-h-[340px] overflow-hidden"
              >
                <div className="px-5 py-3.5 border-b border-[#f1f5f9] dark:border-white/[0.06] flex flex-wrap items-center justify-between gap-3 shrink-0">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#0f172a] dark:text-white">
                    <Shield className="w-4 h-4 text-[#2563eb]" />
                    <span>Enforced Guardrails</span>
                  </div>

                  <div className="flex items-center gap-1 rounded-lg border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] p-0.5 text-xs">
                    {(["ALL", "CALENDAR", "EMAIL", "TASK"] as const).map((sc) => (
                      <button
                        key={sc}
                        type="button"
                        onClick={() => setScopeFilter(sc)}
                        className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                          scopeFilter === sc
                            ? "bg-white dark:bg-[#222632] text-[#0f172a] dark:text-white shadow-xs"
                            : "text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white"
                        }`}
                      >
                        {sc === "ALL" ? "All" : sc.charAt(0) + sc.slice(1).toLowerCase()}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto divide-y divide-[#f1f5f9] dark:divide-white/[0.06]">
                  {loading ? (
                    <div className="p-6 text-sm text-[#64748b] dark:text-[#94a3b8]">
                      Loading policy rules...
                    </div>
                  ) : filteredPrefs.length === 0 ? (
                    <div className="p-8 text-center text-sm text-[#64748b] dark:text-[#94a3b8]">
                      No preference rules match this filter. Add a rule using the builder on the right.
                    </div>
                  ) : (
                    filteredPrefs.map((p) => {
                      const paramText = formatRuleParameters(p);
                      const scopeUpper = String(p.scope).toUpperCase();
                      return (
                        <div
                          key={p.preference_id}
                          className="px-5 py-4 flex items-start justify-between gap-4 hover:bg-[#f8fafc]/70 dark:hover:bg-white/[0.02]"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-2.5 text-xs">
                              {scopeUpper === "CALENDAR" ? (
                                <Calendar className="w-3.5 h-3.5 text-[#2563eb] shrink-0" />
                              ) : scopeUpper === "EMAIL" ? (
                                <Mail className="w-3.5 h-3.5 text-[#2563eb] shrink-0" />
                              ) : (
                                <CheckSquare className="w-3.5 h-3.5 text-[#2563eb] shrink-0" />
                              )}
                              <span className="font-semibold text-[#334155] dark:text-[#cbd5e1]">
                                {scopeUpper}
                              </span>
                              <span className="text-[#cbd5e1] dark:text-white/20">/</span>
                              <span
                                className={`font-semibold ${
                                  p.constraint_type === "HARD"
                                    ? "text-rose-700 dark:text-rose-400"
                                    : "text-[#2563eb] dark:text-[#60a5fa]"
                                }`}
                              >
                                {p.constraint_type === "HARD" ? "Hard Block" : "Soft Warning"}
                              </span>
                              <span className="font-mono text-[11px] text-[#94a3b8] truncate">
                                {p.rule_key}
                              </span>
                            </div>

                            <div className="text-sm font-medium text-[#0f172a] dark:text-white">
                              {p.description}
                            </div>

                            {paramText && (
                              <div className="text-xs text-[#64748b] dark:text-[#94a3b8]">
                                {paramText}
                              </div>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              void handleDeletePreference(p.preference_id, p.description)
                            }
                            aria-label={`Delete rule ${p.description}`}
                            className="p-2 rounded-lg text-[#64748b] hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10 transition-colors cursor-pointer shrink-0"
                            title="Delete Rule"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              {/* Right Panel: Create Rule Builder */}
              <aside
                aria-label="Create Preference Rule"
                className="lg:col-span-5 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] flex flex-col overflow-hidden"
              >
                <div className="px-5 py-3.5 border-b border-[#f1f5f9] dark:border-white/[0.06] flex items-center gap-2 text-sm font-semibold text-[#0f172a] dark:text-white shrink-0">
                  <SlidersHorizontal className="w-4 h-4 text-[#2563eb]" />
                  <span>Create Preference Rule</span>
                </div>

                <form
                  onSubmit={handleCreatePreference}
                  className="p-5 space-y-4 overflow-y-auto text-sm"
                >
                  <div className="space-y-1.5">
                    <label
                      htmlFor="pref-description"
                      className="block text-xs font-semibold text-[#475569] dark:text-[#cbd5e1]"
                    >
                      Rule Description <span aria-hidden="true">*</span>
                    </label>
                    <input
                      id="pref-description"
                      name="description"
                      type="text"
                      required
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="e.g., Avoid scheduling meetings before 10:00 AM"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-[#f8fafc] dark:bg-[#161920] text-sm text-[#0f172a] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#2563eb]"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="pref-scope"
                        className="block text-xs font-semibold text-[#475569] dark:text-[#cbd5e1]"
                      >
                        Scope
                      </label>
                      <select
                        id="pref-scope"
                        name="scope"
                        value={scope}
                        onChange={(e) =>
                          setScope(e.target.value as "CALENDAR" | "EMAIL" | "TASK")
                        }
                        className="w-full px-3 py-2.5 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-[#f8fafc] dark:bg-[#161920] text-sm text-[#0f172a] dark:text-white"
                      >
                        <option value="CALENDAR">Calendar</option>
                        <option value="EMAIL">Email</option>
                        <option value="TASK">Tasks</option>
                      </select>
                    </div>

                    <fieldset className="space-y-1.5">
                      <legend className="text-xs font-semibold text-[#475569] dark:text-[#cbd5e1]">
                        Enforcement
                      </legend>
                      <div className="flex items-center gap-4 pt-2">
                        <label className="inline-flex items-center gap-1.5 text-sm cursor-pointer">
                          <input
                            type="radio"
                            name="constraintType"
                            value="SOFT"
                            checked={constraintType === "SOFT"}
                            onChange={() => setConstraintType("SOFT")}
                            className="accent-[#2563eb]"
                          />
                          <span>Soft (Warn)</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5 text-sm cursor-pointer">
                          <input
                            type="radio"
                            name="constraintType"
                            value="HARD"
                            checked={constraintType === "HARD"}
                            onChange={() => setConstraintType("HARD")}
                            className="accent-rose-600"
                          />
                          <span>Hard (Block)</span>
                        </label>
                      </div>
                    </fieldset>
                  </div>

                  {scope === "CALENDAR" && (
                    <div className="p-3.5 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] space-y-3">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="calendar-rule-mode"
                          className="block text-xs font-semibold text-[#475569] dark:text-[#cbd5e1]"
                        >
                          Calendar Guardrail Type
                        </label>
                        <select
                          id="calendar-rule-mode"
                          value={calendarRuleMode}
                          onChange={(e) =>
                            setCalendarRuleMode(e.target.value as CalendarRuleMode)
                          }
                          className="w-full px-3 py-2 rounded-lg border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#12151c] text-sm text-[#0f172a] dark:text-white"
                        >
                          <option value="earliest">Earliest Meeting Cutoff</option>
                          <option value="window">Protected Focus Window</option>
                          <option value="latest">Latest Meeting Cutoff</option>
                        </select>
                      </div>

                      {calendarRuleMode === "earliest" && (
                        <div className="space-y-1">
                          <label
                            htmlFor="pref-cutoff"
                            className="block text-xs font-medium text-[#64748b] dark:text-[#94a3b8]"
                          >
                            No meetings before
                          </label>
                          <input
                            id="pref-cutoff"
                            type="time"
                            value={cutoffTime}
                            onChange={(e) => setCutoffTime(e.target.value)}
                            className="w-full px-3 py-2 rounded-lg border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#12151c] text-sm text-[#0f172a] dark:text-white"
                          />
                        </div>
                      )}

                      {calendarRuleMode === "window" && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                          <div className="space-y-1">
                            <label
                              htmlFor="pref-window-start"
                              className="block text-xs font-medium text-[#64748b] dark:text-[#94a3b8]"
                            >
                              Start
                            </label>
                            <input
                              id="pref-window-start"
                              type="time"
                              value={windowStart}
                              onChange={(e) => setWindowStart(e.target.value)}
                              className="w-full px-2.5 py-2 rounded-lg border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#12151c] text-sm"
                            />
                          </div>
                          <div className="space-y-1">
                            <label
                              htmlFor="pref-window-end"
                              className="block text-xs font-medium text-[#64748b] dark:text-[#94a3b8]"
                            >
                              End
                            </label>
                            <input
                              id="pref-window-end"
                              type="time"
                              value={windowEnd}
                              onChange={(e) => setWindowEnd(e.target.value)}
                              className="w-full px-2.5 py-2 rounded-lg border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#12151c] text-sm"
                            />
                          </div>
                          <div className="space-y-1">
                            <label
                              htmlFor="pref-window-day"
                              className="block text-xs font-medium text-[#64748b] dark:text-[#94a3b8]"
                            >
                              Day (Optional)
                            </label>
                            <select
                              id="pref-window-day"
                              value={windowDay}
                              onChange={(e) => setWindowDay(e.target.value)}
                              className="w-full px-2.5 py-2 rounded-lg border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#12151c] text-sm"
                            >
                              <option value="">Every Day</option>
                              <option value="Monday">Monday</option>
                              <option value="Tuesday">Tuesday</option>
                              <option value="Wednesday">Wednesday</option>
                              <option value="Thursday">Thursday</option>
                              <option value="Friday">Friday</option>
                            </select>
                          </div>
                        </div>
                      )}

                      {calendarRuleMode === "latest" && (
                        <div className="space-y-1">
                          <label
                            htmlFor="pref-latest"
                            className="block text-xs font-medium text-[#64748b] dark:text-[#94a3b8]"
                          >
                            No meetings at or after
                          </label>
                          <input
                            id="pref-latest"
                            type="time"
                            value={latestTime}
                            onChange={(e) => setLatestTime(e.target.value)}
                            className="w-full px-3 py-2 rounded-lg border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#12151c] text-sm"
                          />
                        </div>
                      )}

                      {constraintType === "SOFT" && (
                        <div className="space-y-1">
                          <label
                            htmlFor="pref-vip-overrides"
                            className="block text-xs font-medium text-[#64748b] dark:text-[#94a3b8]"
                          >
                            VIP Override Emails (Optional, comma-separated)
                          </label>
                          <input
                            id="pref-vip-overrides"
                            type="text"
                            value={vipOverridesText}
                            onChange={(e) => setVipOverridesText(e.target.value)}
                            placeholder="ceo@company.com, advisor@partner.org"
                            className="w-full px-3 py-2 rounded-lg border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#12151c] text-xs"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {scope === "EMAIL" && (
                    <div className="p-3.5 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] space-y-1.5">
                      <label
                        htmlFor="pref-blocked-recipients"
                        className="block text-xs font-semibold text-[#475569] dark:text-[#cbd5e1]"
                      >
                        Blocked Recipients (Optional, comma-separated emails)
                      </label>
                      <input
                        id="pref-blocked-recipients"
                        type="text"
                        value={blockedRecipientsText}
                        onChange={(e) => setBlockedRecipientsText(e.target.value)}
                        placeholder="external-vendor@example.com"
                        className="w-full px-3 py-2 rounded-lg border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#12151c] text-xs"
                      />
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full px-4 py-2.5 rounded-xl bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    <Plus className="w-4 h-4" />
                    <span>{submitting ? "Saving Rule..." : "Save Preference Rule"}</span>
                  </button>
                </form>
              </aside>
            </div>
          </>
        ) : (
          /* Tab 2: Workspace & Account Settings */
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Google Workspace Connection */}
            <section className="p-6 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-[#0f172a] dark:text-white">
                    Google Workspace Integration
                  </h2>
                  <p className="text-sm text-[#64748b] dark:text-[#94a3b8] mt-1">
                    Live OAuth access for Gmail threads, Calendar events, and Google Tasks
                  </p>
                </div>
                {isLiveGoogleData && (
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                )}
              </div>

              <div className="p-4 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] space-y-1">
                <div className="text-sm font-semibold text-[#0f172a] dark:text-white">
                  {displayName}
                </div>
                <div className="text-xs font-mono text-[#64748b] dark:text-[#94a3b8]">
                  {userEmail}
                </div>
                <div className="text-xs text-[#64748b] dark:text-[#94a3b8] pt-1">
                  Status:{" "}
                  <span
                    className={`font-semibold ${
                      isLiveGoogleData
                        ? "text-emerald-700 dark:text-emerald-400"
                        : "text-amber-600 dark:text-amber-400"
                    }`}
                  >
                    {isLiveGoogleData ? "Connected and syncing live" : "Authorization required"}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={onConnectGoogle}
                disabled={isConnectingGoogle}
                className="px-4 py-2.5 rounded-xl bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-sm font-semibold flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Link2 className="w-4 h-4" />
                <span>
                  {isConnectingGoogle
                    ? "Connecting..."
                    : isLiveGoogleData
                    ? "Re-authorize Google Workspace"
                    : "Connect Google Workspace"}
                </span>
              </button>
            </section>

            {/* Appearance, Tour & Session */}
            <section className="p-6 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] space-y-5">
              <div>
                <h2 className="text-base font-semibold text-[#0f172a] dark:text-white">
                  Interface &amp; Session
                </h2>
                <p className="text-sm text-[#64748b] dark:text-[#94a3b8] mt-1">
                  Display theme, workspace walkthrough, and account session controls
                </p>
              </div>

              <div className="flex items-center justify-between gap-4 p-4 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920]">
                <div>
                  <div className="text-sm font-semibold text-[#0f172a] dark:text-white">
                    Color Theme
                  </div>
                  <div className="text-xs text-[#64748b] dark:text-[#94a3b8]">
                    Currently using {isDark ? "Dark" : "Light"} theme
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onToggleTheme}
                  className="px-3.5 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#12151c] hover:bg-[#f1f5f9] text-sm font-medium flex items-center gap-2 cursor-pointer"
                >
                  {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                  <span>Switch to {isDark ? "Light" : "Dark"}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={onOpenTour}
                  className="px-4 py-2.5 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#161920] hover:bg-[#f8fafc] text-sm font-medium flex items-center gap-2 cursor-pointer"
                >
                  <HelpCircle className="w-4 h-4" />
                  <span>Open Workspace Tour</span>
                </button>

                <button
                  type="button"
                  onClick={onSignOut}
                  className="px-4 py-2.5 rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 hover:bg-rose-100 dark:hover:bg-rose-500/20 text-sm font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-2 cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Sign Out</span>
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
