"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Link2, Plus, ShieldCheck, Trash2 } from "lucide-react";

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

interface PreferencesModalProps {
  isOpen: boolean;
  onClose: () => void;
  userId: string;
  userEmail: string;
  isLiveGoogleData: boolean;
  isConnectingGoogle: boolean;
  onConnectGoogle: () => void;
  getAuthHeaders: () => Promise<Record<string, string>>;
}

export const PreferencesModal: React.FC<PreferencesModalProps> = ({
  isOpen,
  onClose,
  userId,
  userEmail,
  isLiveGoogleData,
  isConnectingGoogle,
  onConnectGoogle,
  getAuthHeaders,
}) => {
  const [prefs, setPrefs] = useState<UserPreferenceItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Add Preference Form state
  const [description, setDescription] = useState("");
  const [scope, setScope] = useState<"CALENDAR" | "EMAIL" | "TASK">("CALENDAR");
  const [constraintType, setConstraintType] = useState<"SOFT" | "HARD">("SOFT");
  const [cutoffTime, setCutoffTime] = useState("10:00");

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
    if (!isOpen) return;
    const timer = setTimeout(() => {
      void loadPreferences();
    }, 0);
    return () => clearTimeout(timer);
  }, [isOpen, loadPreferences]);

  const handleCreatePreference = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!description.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const headers = await getAuthHeaders();
      const slug = description
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "")
        .slice(0, 40);

      const parameters =
        scope === "CALENDAR" ? { cutoff_time: cutoffTime } : {};

      const res = await fetch("/api/preferences", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          user_id: userId,
          scope,
          rule_key: slug || `rule_${Date.now()}`,
          description: description.trim(),
          constraint_type: constraintType,
          parameters,
          allowed_overrides: [],
          is_active: true,
        }),
      });
      if (res.ok) {
        setDescription("");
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

  const handleDeletePreference = async (prefId: string) => {
    setPrefs((prev) => prev.filter((p) => p.preference_id !== prefId));
    try {
      const headers = await getAuthHeaders();
      await fetch(`/api/preferences?id=${encodeURIComponent(prefId)}`, {
        method: "DELETE",
        headers,
      });
    } catch {
      loadPreferences();
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Rules, Preferences & Account"
      maxWidth="lg"
    >
      <div className="space-y-5 text-left text-xs">
        {/* Account & Google Workspace Status */}
        <div className="p-3.5 rounded-xl bg-[#f8fafd] dark:bg-[#282a2f] border border-[#e0e3e7] dark:border-[#34373d] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="font-bold text-[#1f1f1f] dark:text-white flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#0b57d0] dark:text-[#a8c7fa]" />
              <span>{userEmail}</span>
            </div>
            <div className="text-2xs text-[#747775] dark:text-[#8e9099] mt-0.5">
              {isLiveGoogleData
                ? "Google Workspace connected (Gmail, Calendar, Tasks)"
                : "Google Workspace authorization needed for live sync"}
            </div>
          </div>
          <button
            type="button"
            onClick={onConnectGoogle}
            disabled={isConnectingGoogle}
            className="px-3 py-1.5 rounded-lg bg-[#0b57d0] hover:bg-[#0842a0] text-white text-2xs font-bold flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>
              {isConnectingGoogle
                ? "Connecting..."
                : isLiveGoogleData
                ? "Re-authorize Google"
                : "Connect Google"}
            </span>
          </button>
        </div>

        {/* Active Rules List */}
        <div className="space-y-2">
          <div className="font-bold text-[#1f1f1f] dark:text-white">
            Scheduling &amp; Policy Rules ({prefs.length})
          </div>
          {error && (
            <div className="text-2xs text-[#c5221f] dark:text-[#f28b82]" role="alert">
              {error}
            </div>
          )}
          {loading ? (
            <div className="text-2xs text-[#747775] dark:text-[#8e9099]">
              Loading rules...
            </div>
          ) : prefs.length === 0 ? (
            <div className="p-3 rounded-xl bg-[#f8fafd] dark:bg-[#282a2f] border border-[#e0e3e7] dark:border-[#34373d] text-2xs text-[#747775] dark:text-[#8e9099]">
              No active preference rules yet. Add one below to govern scheduling and messaging.
            </div>
          ) : (
            <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
              {prefs.map((p) => (
                <div
                  key={p.preference_id}
                  className="p-2.5 rounded-xl bg-[#f8fafd] dark:bg-[#282a2f] border border-[#e0e3e7] dark:border-[#34373d] flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          p.constraint_type === "HARD"
                            ? "bg-[#fce8e6] text-[#c5221f] dark:bg-[#3b1816] dark:text-[#f28b82]"
                            : "bg-[#e8f0fe] text-[#0b57d0] dark:bg-[#004a77] dark:text-[#a8c7fa]"
                        }`}
                      >
                        {p.constraint_type}
                      </span>
                      <span className="text-[10px] font-semibold text-[#747775] dark:text-[#8e9099]">
                        {p.scope}
                      </span>
                    </div>
                    <div className="font-medium text-[#1f1f1f] dark:text-white mt-0.5">
                      {p.description}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeletePreference(p.preference_id)}
                    aria-label={`Delete rule ${p.description}`}
                    className="p-1.5 rounded-lg text-[#747775] hover:text-[#c5221f] hover:bg-[#fce8e6] dark:hover:bg-[#3b1816] transition-colors cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Accessible Add Rule Form */}
        <form
          onSubmit={handleCreatePreference}
          className="p-3.5 rounded-xl bg-[#f8fafd] dark:bg-[#282a2f] border border-[#e0e3e7] dark:border-[#34373d] space-y-3"
        >
          <div className="font-bold text-[#1f1f1f] dark:text-white">
            Add New Preference Rule
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="pref-description"
              className="text-2xs font-semibold text-[#444746] dark:text-[#c4c6cf]"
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
              className="w-full px-3 py-2 rounded-lg border border-[#747775]/40 bg-white dark:bg-[#1d1f24] text-xs text-[#1f1f1f] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0b57d0]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="pref-scope"
                className="text-2xs font-semibold text-[#444746] dark:text-[#c4c6cf]"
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
                className="px-2.5 py-2 rounded-lg border border-[#747775]/40 bg-white dark:bg-[#1d1f24] text-xs text-[#1f1f1f] dark:text-white"
              >
                <option value="CALENDAR">Calendar</option>
                <option value="EMAIL">Email</option>
                <option value="TASK">Tasks</option>
              </select>
            </div>

            <fieldset className="flex flex-col gap-1">
              <legend className="text-2xs font-semibold text-[#444746] dark:text-[#c4c6cf]">
                Enforcement
              </legend>
              <div className="flex items-center gap-3 pt-1.5">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="constraintType"
                    value="SOFT"
                    checked={constraintType === "SOFT"}
                    onChange={() => setConstraintType("SOFT")}
                    className="accent-[#0b57d0]"
                  />
                  <span>Soft (Warn)</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="constraintType"
                    value="HARD"
                    checked={constraintType === "HARD"}
                    onChange={() => setConstraintType("HARD")}
                    className="accent-[#c5221f]"
                  />
                  <span>Hard (Block)</span>
                </label>
              </div>
            </fieldset>

            {scope === "CALENDAR" && (
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="pref-cutoff"
                  className="text-2xs font-semibold text-[#444746] dark:text-[#c4c6cf]"
                >
                  Earliest Time
                </label>
                <input
                  id="pref-cutoff"
                  name="cutoffTime"
                  type="time"
                  value={cutoffTime}
                  onChange={(e) => setCutoffTime(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-[#747775]/40 bg-white dark:bg-[#1d1f24] text-xs text-[#1f1f1f] dark:text-white"
                />
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 rounded-lg bg-[#0b57d0] hover:bg-[#0842a0] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{submitting ? "Saving Rule..." : "Save Preference Rule"}</span>
          </button>
        </form>
      </div>
    </Modal>
  );
};
