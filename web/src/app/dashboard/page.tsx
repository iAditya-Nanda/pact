"use client";

import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { auth } from "@/lib/firebase";
import { Modal } from "@/components/ui/Modal";
import {
  GmailView,
  CalendarView,
  TasksView,
} from "@/components/workspace-window";
import { DashboardSkeleton } from "@/components/dashboard/DashboardSkeleton";
import { DailyAgendaTimeline } from "@/components/dashboard/DailyAgendaTimeline";
import {
  CopilotFeed,
  ChatMessageItem,
  HitlApprovalData,
} from "@/components/dashboard/CopilotFeed";
import { ProactiveAlertsCard } from "@/components/dashboard/ProactiveAlertsCard";
import { PreferencesModal } from "@/components/dashboard/PreferencesModal";
import { ActivityLogModal } from "@/components/dashboard/ActivityLogModal";
import { SpotlightTour } from "@/components/spotlight";
import { WorkspaceData } from "@/lib/workspace-service";
import {
  speakText,
  startListening,
  stopListening,
  isVoiceMuted,
  setVoiceMuted,
} from "@/lib/voice-service";
import {
  Activity,
  ArrowUp,
  Bell,
  Calendar,
  Check,
  CheckSquare,
  Circle,
  HelpCircle,
  Inbox,
  LayoutGrid,
  LogOut,
  Mic,
  MicOff,
  Moon,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sun,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";

const emptySubscribe = () => () => {};

function decodeHtml(value: string): string {
  return value
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function getIstGreeting(): string {
  const istHour = parseInt(
    new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "numeric",
      hour12: false,
    }).format(new Date()),
    10
  );
  if (istHour >= 4 && istHour < 12) return "Good morning";
  if (istHour >= 12 && istHour < 17) return "Good afternoon";
  if (istHour >= 17 && istHour < 22) return "Good evening";
  return "Good night";
}

export default function DashboardPage() {
  const { user, isLoading, logout, connectGoogleWorkspace } = useAuth();
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const router = useRouter();

  const [localCache, setLocalCache] = useState<{
    fullName?: string;
    email?: string;
    avatarUrl?: string;
    role?: string;
  } | null>(null);
  const [isDark, setIsDark] = useState(false);

  // Primary workspace view ("overview" when activeAppWindow is null)
  const [activeAppWindow, setActiveAppWindow] = useState<"gmail" | "calendar" | "tasks" | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const commandInputRef = useRef<HTMLInputElement>(null);

  // Modals
  const [isTourOpen, setIsTourOpen] = useState(false);
  const [isPreferencesOpen, setIsPreferencesOpen] = useState(false);
  const [isAuditOpen, setIsAuditOpen] = useState(false);
  const [isLogoutModalOpen, setIsLogoutModalOpen] = useState(false);

  // Workspace & Agent states
  const [workspace, setWorkspace] = useState<WorkspaceData | null>(null);
  const [isCheckingWorkspace, setIsCheckingWorkspace] = useState(true);
  const [isConnectingGoogle, setIsConnectingGoogle] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatInput, setChatInput] = useState("");
  const [chatMessages, setChatMessages] = useState<ChatMessageItem[]>([]);

  // Voice state
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isAudioMuted, setIsAudioMuted] = useState(false);

  useEffect(() => {
    if (mounted && !isLoading && !user) {
      router.push("/login");
    }
  }, [mounted, isLoading, user, router]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setIsAudioMuted(isVoiceMuted());
      if (typeof window !== "undefined") {
        const stored = localStorage.getItem("pact_auth_user");
        if (stored) {
          try {
            setLocalCache(JSON.parse(stored));
          } catch {}
        }
        const savedTheme = localStorage.getItem("pact_theme");
        const shouldBeDark = savedTheme === "dark";
        setIsDark(shouldBeDark);
        document.documentElement.classList.toggle("dark", shouldBeDark);
        document.body.classList.toggle("dark", shouldBeDark);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        commandInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const getAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const idToken = await auth.currentUser?.getIdToken().catch(() => null);
    const headers: Record<string, string> = {};
    if (idToken) {
      headers["Authorization"] = `Bearer ${idToken}`;
    }
    return headers;
  }, []);

  const handleToggleTheme = (event?: React.MouseEvent<HTMLButtonElement>) => {
    const nextDark = !isDark;
    const applyTheme = () => {
      setIsDark(nextDark);
      if (typeof window !== "undefined") {
        localStorage.setItem("pact_theme", nextDark ? "dark" : "light");
        document.documentElement.classList.toggle("dark", nextDark);
        document.body.classList.toggle("dark", nextDark);
      }
    };

    const doc =
      typeof document !== "undefined"
        ? (document as unknown as {
            startViewTransition?: (cb: () => void) => { finished?: Promise<void> };
          })
        : null;
    const startTransition = doc?.startViewTransition;
    const isAppearanceTransition =
      typeof startTransition === "function" &&
      typeof window !== "undefined" &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (!isAppearanceTransition || !event) {
      applyTheme();
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX || rect.left + rect.width / 2;
    const y = event.clientY || rect.top + rect.height / 2;
    const endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y)
    );

    document.documentElement.style.setProperty("--x", `${x}px`);
    document.documentElement.style.setProperty("--y", `${y}px`);
    document.documentElement.style.setProperty("--r", `${endRadius}px`);
    document.documentElement.classList.add("pact-theme-transitioning");

    try {
      const transition = startTransition.call(doc, () => {
        flushSync(() => applyTheme());
      });
      transition.finished?.finally?.(() => {
        document.documentElement.classList.remove("pact-theme-transitioning");
      });
    } catch {
      document.documentElement.classList.remove("pact-theme-transitioning");
      applyTheme();
    }
  };

  const refreshWorkspace = useCallback(async () => {
    setIsCheckingWorkspace(true);
    try {
      const token =
        typeof window !== "undefined"
          ? localStorage.getItem("pact_google_access_token")
          : null;
      const headers: Record<string, string> = {};
      if (token) headers["Authorization"] = `Bearer ${token}`;

      const res = await fetch("/api/workspace/overview", { headers });
      if (res.ok) {
        const data = await res.json();
        setWorkspace(data);
      }
    } catch (err) {
      console.warn("Failed to fetch workspace overview:", err);
    } finally {
      setIsCheckingWorkspace(false);
    }
  }, []);

  useEffect(() => {
    const initTimer = setTimeout(() => {
      void refreshWorkspace();
    }, 0);
    const interval = setInterval(refreshWorkspace, 60000);
    return () => {
      clearTimeout(initTimer);
      clearInterval(interval);
    };
  }, [refreshWorkspace]);

  const handleConnectGoogleServices = async () => {
    setIsConnectingGoogle(true);
    try {
      const token = await connectGoogleWorkspace();
      if (token) {
        await refreshWorkspace();
      }
    } catch (err) {
      console.error("Failed to connect Google Workspace:", err);
    } finally {
      setIsConnectingGoogle(false);
    }
  };

  const greeting = mounted ? getIstGreeting() : "Good morning";

  const executeChatCommand = async (msg: string) => {
    if (!msg.trim() || chatLoading) return;
    setChatMessages((prev) => [...prev, { sender: "user", text: msg }]);
    setChatLoading(true);

    try {
      const authHeaders = await getAuthHeaders();
      const clientRequestId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `req_${Date.now()}`;

      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: msg,
          activeApp: activeAppWindow,
          userId: user?.id || "default_user",
          clientRequestId,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const replyText =
          data.reply || `Processed "${msg}" through PACT orchestration.`;

        if (data.tabAction === "OPEN_TAB" && data.targetTab) {
          setActiveAppWindow(data.targetTab);
        } else if (data.tabAction === "CLOSE_TAB") {
          setActiveAppWindow(null);
        }

        const hasReversibleMutations =
          Array.isArray(data.compensatingLog) && data.compensatingLog.length > 0;

        setChatMessages((prev) => [
          ...prev,
          {
            sender: "ai",
            text: replyText,
            runId: data.runId || null,
            status: data.status || null,
            canRollback: data.status === "COMPLETED" && hasReversibleMutations,
            hitlApproval: data.hitlApproval || null,
          },
        ]);

        if (data.workspace) setWorkspace(data.workspace);
        speakText(replyText, () => setIsSpeaking(true), () => setIsSpeaking(false));
      } else {
        setChatMessages((prev) => [
          ...prev,
          {
            sender: "ai",
            text: data.error || "Agent request failed. Please check backend connectivity.",
          },
        ]);
      }
    } catch {
      setChatMessages((prev) => [
        ...prev,
        {
          sender: "ai",
          text: "Unable to reach the PACT agent backend. Verify the server is running.",
        },
      ]);
    } finally {
      setChatLoading(false);
    }
  };

  const handleDecisionHitlAction = async (
    approval: HitlApprovalData,
    msgIndex: number,
    decision: "APPROVED" | "REJECTED"
  ) => {
    try {
      const authHeaders = await getAuthHeaders();
      const res = await fetch("/api/actions/approve", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          run_id: approval.run_id,
          decision,
          payload_hash: approval.payload_hash,
          actionId: approval.approval_id,
          idempotencyKey: approval.payload_hash,
        }),
      });
      const data = await res.json().catch(() => ({}));

      setChatMessages((prev) =>
        prev.map((m, i) =>
          i === msgIndex ? { ...m, decisionHandled: decision } : m
        )
      );

      if (res.ok && data.success) {
        const hasReversibleMutations =
          Array.isArray(data.compensatingLog) && data.compensatingLog.length > 0;
        const text =
          data.finalSummary ||
          data.message ||
          (decision === "APPROVED"
            ? `Action '${approval.tool_name}' executed and verified.`
            : `Action '${approval.tool_name}' rejected.`);
        setChatMessages((prev) => [
          ...prev,
          {
            sender: "ai",
            text,
            runId: data.runId || approval.run_id || null,
            status: data.status || null,
            canRollback:
              decision === "APPROVED" &&
              data.status === "COMPLETED" &&
              hasReversibleMutations,
            hitlApproval: data.hitlApproval || null,
          },
        ]);
        speakText(text, () => setIsSpeaking(true), () => setIsSpeaking(false));
        await refreshWorkspace();
        return;
      }

      setChatMessages((prev) => [
        ...prev,
        { sender: "ai", text: data.error || "Approval verification failed." },
      ]);
    } catch {
      setChatMessages((prev) => [
        ...prev,
        { sender: "ai", text: "Unable to reach approval gateway." },
      ]);
    }
  };

  const handleRollbackRun = async (runId: string, msgIndex: number) => {
    try {
      const authHeaders = await getAuthHeaders();
      const res = await fetch("/api/actions/rollback", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ run_id: runId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setChatMessages((prev) => [
          ...prev.map((m, i) => (i === msgIndex ? { ...m, reverted: true } : m)),
          {
            sender: "ai",
            text: `Rolled back ${data.reverted_count} action(s) for run ${runId} (${data.status}).`,
          },
        ]);
        await refreshWorkspace();
      } else {
        setChatMessages((prev) => [
          ...prev,
          { sender: "ai", text: data.error || "Rollback failed." },
        ]);
      }
    } catch {
      setChatMessages((prev) => [
        ...prev,
        { sender: "ai", text: "Rollback request failed." },
      ]);
    }
  };

  const handleToggleMute = () => {
    const next = !isAudioMuted;
    setIsAudioMuted(next);
    setVoiceMuted(next);
  };

  const handleToggleVoiceInput = () => {
    if (isListening) {
      stopListening();
      setIsListening(false);
      return;
    }
    const started = startListening({
      onStart: () => setIsListening(true),
      onResult: (transcript, isFinal) => {
        setChatInput(transcript);
        if (isFinal) {
          stopListening();
          setIsListening(false);
          executeChatCommand(transcript);
        }
      },
      onError: () => setIsListening(false),
      onEnd: () => setIsListening(false),
    });
    if (!started) setIsListening(false);
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || chatLoading) return;
    const userMsg = chatInput.trim();
    setChatInput("");
    await executeChatCommand(userMsg);
  };

  const activeUser = user || workspace?.user || localCache;
  const displayName =
    activeUser?.fullName || activeUser?.email?.split("@")[0] || "Executive User";
  const displayEmail = activeUser?.email || "";
  const displayAvatar = activeUser?.avatarUrl || "";
  const displayRole = activeUser?.role || "Executive";
  const initials = displayName
    .split(" ")
    .map((p: string) => p[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);

  const isLive = Boolean(workspace?.isLiveGoogleData);

  const fallbackWorkspace: WorkspaceData = workspace || {
    user: {
      id: user?.id || "default_user",
      email: displayEmail,
      fullName: displayName,
      avatarUrl: displayAvatar,
      role: displayRole,
      age: 24,
      schedulePreference: "Avoid meetings before 10:00 AM",
    },
    metrics: {
      unreadEmails: 0,
      emailsThisMonth: 0,
      emailsImportant: 0,
      meetingsToday: 0,
      thisWeekHours: "0h",
      conflicts: 0,
      activeTasks: 0,
      dueToday: 0,
      overdue: 0,
    },
    latestEmail: { id: "", sender: "", subject: "", receivedAt: "", priority: "normal" },
    nextMeeting: { id: "", title: "", time: "", location: "", conflictDetected: false },
    topAction: { id: "", title: "", description: "", priority: "normal" },
    aiRecommendation: null,
    settings: { mobileNotify: false, aiMode: "safe" },
    connectedApps: [],
    emails: [],
    calendarEvents: [],
    tasks: [],
    pendingActions: [],
    isLiveGoogleData: false,
  };

  if (!mounted || isLoading || !user || (isCheckingWorkspace && !workspace)) {
    return <DashboardSkeleton />;
  }

  const q = searchQuery.trim().toLowerCase();
  const pendingTasks = (fallbackWorkspace.tasks || [])
    .filter((t) => t.status !== "completed")
    .filter((t) => !q || t.title.toLowerCase().includes(q))
    .slice(0, 5);
  const recentEmails = (fallbackWorkspace.emails || [])
    .filter(
      (em) =>
        !q ||
        em.sender.toLowerCase().includes(q) ||
        em.subject.toLowerCase().includes(q)
    )
    .slice(0, 4);
  const filteredEvents = (fallbackWorkspace.calendarEvents || []).filter(
    (ev) => !q || ev.title.toLowerCase().includes(q)
  );
  const firstName = displayName.split(" ")[0] || displayName;
  const weekdayLabel = mounted
    ? new Date().toLocaleDateString("en-US", { weekday: "long" })
    : "Today";

  const handleGlobalSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = searchQuery.trim();
    if (!cmd || chatLoading) return;
    setActiveAppWindow(null);
    setSearchQuery("");
    await executeChatCommand(cmd);
  };

  return (
    <div
      className={`h-screen max-h-screen flex flex-col overflow-hidden ${
        isDark ? "dark bg-[#0c0d10] text-[#e2e8f0]" : "bg-[#f4f7fb] text-[#0f172a]"
      } transition-colors`}
    >
      {/* 1. Top Calm Command Center Header */}
      <header className="h-16 border-b border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] flex items-center shrink-0">
        {/* Top-left brand aligned over Sidebar */}
        <div
          id="tour-brand"
          className="w-64 shrink-0 h-full px-5 border-r border-[#e2e8f0] dark:border-white/[0.08] flex items-center gap-3"
        >
          <div className="w-9 h-9 rounded-xl bg-[#2563eb] text-white flex items-center justify-center font-bold text-base shrink-0">
            P
          </div>
          <div className="min-w-0">
            <div className="text-base font-bold tracking-tight text-[#0f172a] dark:text-white leading-tight">
              PACT
            </div>
            <div className="text-xs text-[#64748b] dark:text-[#94a3b8] truncate leading-tight">
              Calm Command Center
            </div>
          </div>
        </div>

        {/* Main Header Content: Search Bar + Status + Account */}
        <div className="flex-1 px-7 flex items-center justify-between gap-4 min-w-0">
          <form onSubmit={handleGlobalSearchSubmit} className="w-full max-w-lg relative">
            <Search className="w-4 h-4 text-[#94a3b8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={commandInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search email, calendar, tasks... (⌘K)"
              aria-label="Search email, calendar, tasks or run command"
              className="w-full pl-10 pr-4 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-[#f8fafc] dark:bg-[#161920] text-sm text-[#0f172a] dark:text-[#f8fafc] placeholder:text-[#94a3b8] focus:outline-none focus:border-[#2563eb]"
            />
          </form>

          <div className="flex items-center gap-3 shrink-0">
            {isLive ? (
              <div className="hidden md:flex items-center gap-2 text-sm text-[#475569] dark:text-[#94a3b8] pr-3 border-r border-[#e2e8f0] dark:border-white/[0.08]">
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                <span>Google synced</span>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleConnectGoogleServices}
                disabled={isConnectingGoogle}
                className="px-3.5 py-2 rounded-xl bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-sm font-medium cursor-pointer disabled:opacity-50"
              >
                {isConnectingGoogle ? "Connecting..." : "Connect Google"}
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsAuditOpen(true)}
              className="p-2 rounded-xl text-[#64748b] dark:text-[#94a3b8] hover:bg-[#f1f5f9] dark:hover:bg-white/[0.06] cursor-pointer"
              title="Activity & Audit Log"
              aria-label="Activity and Audit Log"
            >
              <Bell className="w-4.5 h-4.5" />
            </button>

            <button
              type="button"
              onClick={handleToggleTheme}
              className="p-2 rounded-xl text-[#64748b] dark:text-[#94a3b8] hover:bg-[#f1f5f9] dark:hover:bg-white/[0.06] cursor-pointer"
              title={isDark ? "Switch to Light Mode" : "Switch to Dark Mode"}
              aria-label={isDark ? "Switch to Light Mode" : "Switch to Dark Mode"}
            >
              {isDark ? <Sun className="w-4.5 h-4.5" /> : <Moon className="w-4.5 h-4.5" />}
            </button>

            <button
              id="tour-start-btn"
              type="button"
              onClick={() => setIsTourOpen(true)}
              className="p-2 rounded-xl text-[#64748b] dark:text-[#94a3b8] hover:bg-[#f1f5f9] dark:hover:bg-white/[0.06] cursor-pointer"
              title="Workspace Tour"
              aria-label="Workspace Tour"
            >
              <HelpCircle className="w-4.5 h-4.5" />
            </button>

            <div className="hidden sm:flex items-center gap-2.5 pl-3 border-l border-[#e2e8f0] dark:border-white/[0.08]">
              {displayAvatar ? (
                <img
                  src={displayAvatar}
                  alt={displayName}
                  referrerPolicy="no-referrer"
                  className="w-8 h-8 rounded-full object-cover"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-[#e2e8f0] dark:bg-white/[0.12] text-[#0f172a] dark:text-white flex items-center justify-center text-xs font-semibold">
                  {initials || "U"}
                </div>
              )}
              <div className="leading-tight hidden md:block">
                <div className="text-sm font-semibold text-[#0f172a] dark:text-white max-w-[140px] truncate">
                  {displayName}
                </div>
                <div className="text-xs text-[#64748b] dark:text-[#94a3b8] max-w-[140px] truncate">
                  {displayEmail}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsLogoutModalOpen(true)}
                className="p-2 rounded-xl text-[#64748b] dark:text-[#94a3b8] hover:text-rose-600 hover:bg-rose-500/10 cursor-pointer"
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut className="w-4.5 h-4.5" />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* 2. Body: Left Sidebar + Full-Width Workspace Canvas */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Navigation Sidebar (Exact order: Inbox, Calendar, Tasks, PACT Hub, Activity & Logs, Preferences) */}
        <aside className="w-64 shrink-0 bg-white dark:bg-[#12151c] border-r border-[#e2e8f0] dark:border-white/[0.08] flex flex-col justify-between p-4 pb-14">
          <nav id="tour-workspace-launcher" aria-label="Workspace navigation" className="space-y-1.5">
            <button
              type="button"
              onClick={() => setActiveAppWindow("gmail")}
              className={`w-full px-3.5 py-2.5 rounded-xl text-sm font-medium flex items-center justify-between transition-colors cursor-pointer ${
                activeAppWindow === "gmail"
                  ? "bg-[#eff6ff] dark:bg-[#1e293b] text-[#1d4ed8] dark:text-[#60a5fa]"
                  : "text-[#475569] dark:text-[#94a3b8] hover:bg-[#f8fafc] dark:hover:bg-white/[0.04]"
              }`}
            >
              <span className="flex items-center gap-3">
                <Inbox className="w-4.5 h-4.5" />
                <span>Inbox</span>
              </span>
              {isLive && fallbackWorkspace.metrics.unreadEmails > 0 && (
                <span className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8] tabular-nums">
                  {fallbackWorkspace.metrics.unreadEmails}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveAppWindow("calendar")}
              className={`w-full px-3.5 py-2.5 rounded-xl text-sm font-medium flex items-center justify-between transition-colors cursor-pointer ${
                activeAppWindow === "calendar"
                  ? "bg-[#eff6ff] dark:bg-[#1e293b] text-[#1d4ed8] dark:text-[#60a5fa]"
                  : "text-[#475569] dark:text-[#94a3b8] hover:bg-[#f8fafc] dark:hover:bg-white/[0.04]"
              }`}
            >
              <span className="flex items-center gap-3">
                <Calendar className="w-4.5 h-4.5" />
                <span>Calendar</span>
              </span>
              <span className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8] tabular-nums">
                {fallbackWorkspace.metrics.meetingsToday}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveAppWindow("tasks")}
              className={`w-full px-3.5 py-2.5 rounded-xl text-sm font-medium flex items-center justify-between transition-colors cursor-pointer ${
                activeAppWindow === "tasks"
                  ? "bg-[#eff6ff] dark:bg-[#1e293b] text-[#1d4ed8] dark:text-[#60a5fa]"
                  : "text-[#475569] dark:text-[#94a3b8] hover:bg-[#f8fafc] dark:hover:bg-white/[0.04]"
              }`}
            >
              <span className="flex items-center gap-3">
                <CheckSquare className="w-4.5 h-4.5" />
                <span>Tasks</span>
              </span>
              <span className="text-xs font-medium text-[#64748b] dark:text-[#94a3b8] tabular-nums">
                {fallbackWorkspace.metrics.activeTasks}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveAppWindow(null)}
              className={`w-full px-3.5 py-2.5 rounded-xl text-sm font-medium flex items-center justify-between transition-colors cursor-pointer ${
                activeAppWindow === null
                  ? "bg-[#eff6ff] dark:bg-[#1e293b] text-[#1d4ed8] dark:text-[#60a5fa]"
                  : "text-[#475569] dark:text-[#94a3b8] hover:bg-[#f8fafc] dark:hover:bg-white/[0.04]"
              }`}
            >
              <span className="flex items-center gap-3">
                <LayoutGrid className="w-4.5 h-4.5" />
                <span>PACT Hub</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => setIsAuditOpen(true)}
              className="w-full px-3.5 py-2.5 rounded-xl text-sm font-medium text-[#475569] dark:text-[#94a3b8] hover:bg-[#f8fafc] dark:hover:bg-white/[0.04] flex items-center gap-3 cursor-pointer transition-colors"
            >
              <Activity className="w-4.5 h-4.5" />
              <span>Activity &amp; Logs</span>
            </button>

            <button
              type="button"
              onClick={() => setIsPreferencesOpen(true)}
              className="w-full px-3.5 py-2.5 rounded-xl text-sm font-medium text-[#475569] dark:text-[#94a3b8] hover:bg-[#f8fafc] dark:hover:bg-white/[0.04] flex items-center gap-3 cursor-pointer transition-colors"
            >
              <SlidersHorizontal className="w-4.5 h-4.5" />
              <span>Preferences</span>
            </button>
          </nav>

          {/* Bottom Voice Input Control (Real Speech Recognition + Mute) */}
          <div className="pt-4 border-t border-[#f1f5f9] dark:border-white/[0.08] flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleToggleVoiceInput}
              className={`flex-1 px-3 py-2.5 rounded-xl border text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                isListening
                  ? "border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-400"
                  : "border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] hover:bg-[#f1f5f9] dark:hover:bg-white/[0.05] text-[#334155] dark:text-[#cbd5e1]"
              }`}
            >
              {isListening ? (
                <MicOff className="w-4 h-4 shrink-0" />
              ) : (
                <Mic className="w-4 h-4 text-[#2563eb] dark:text-[#60a5fa] shrink-0" />
              )}
              <div className="min-w-0 leading-tight">
                <div className="text-xs font-semibold truncate">
                  {isListening ? "Listening..." : isSpeaking ? "Speaking..." : "Voice Mode: Ready"}
                </div>
                <div className="text-[11px] text-[#64748b] dark:text-[#94a3b8] truncate">
                  {isListening ? "Click to stop" : "Click to speak"}
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={handleToggleMute}
              title={isAudioMuted ? "Unmute speech" : "Mute speech"}
              aria-label={isAudioMuted ? "Unmute speech" : "Mute speech"}
              className={`p-2.5 rounded-xl border cursor-pointer transition-colors ${
                isAudioMuted
                  ? "border-rose-500/30 bg-rose-500/10 text-rose-600"
                  : "border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] text-[#64748b] hover:text-[#0f172a] dark:hover:text-white"
              }`}
            >
              {isAudioMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
          </div>
        </aside>

        {/* Main Workspace Canvas */}
        <main
          id="tour-workspace-insights"
          className="flex-1 min-w-0 overflow-y-auto bg-[#f4f7fb] dark:bg-[#0c0d10]"
        >
          {activeAppWindow === "gmail" ? (
            <GmailView
              emails={fallbackWorkspace.emails}
              unreadCount={fallbackWorkspace.metrics.unreadEmails}
              userEmail={displayEmail}
              onRefresh={refreshWorkspace}
              isRefreshing={isCheckingWorkspace}
              onAskAiAboutEmail={(email) => {
                setActiveAppWindow(null);
                executeChatCommand(
                  `Analyze email from ${email.sender} regarding "${email.subject}" and summarize key action items.`
                );
              }}
              onSendViaAgent={({ to, subject, body }) => {
                setActiveAppWindow(null);
                return executeChatCommand(
                  `Send email to ${to} with subject "${subject}" and body "${body}"`
                );
              }}
            />
          ) : activeAppWindow === "calendar" ? (
            <CalendarView
              events={fallbackWorkspace.calendarEvents}
              meetingsTodayCount={fallbackWorkspace.metrics.meetingsToday}
              thisWeekHours={fallbackWorkspace.metrics.thisWeekHours}
              conflictsCount={fallbackWorkspace.metrics.conflicts}
              userEmail={displayEmail}
              onRefresh={refreshWorkspace}
              isRefreshing={isCheckingWorkspace}
              onResolveConflict={(event) => {
                executeChatCommand(
                  `Check conflicts and reschedule "${event.title}" from ${event.startTime} to an open slot.`
                );
              }}
              onCreateEventViaAgent={({ title, startTime, endTime }) =>
                executeChatCommand(
                  `Schedule calendar event "${title}" from ${startTime} to ${endTime}`
                )
              }
              onRunCommand={executeChatCommand}
              chatMessages={chatMessages}
              chatLoading={chatLoading}
              onApproveAction={(approval, idx) =>
                handleDecisionHitlAction(approval, idx, "APPROVED")
              }
              onRejectAction={(approval, idx) =>
                handleDecisionHitlAction(approval, idx, "REJECTED")
              }
              onRollbackRun={handleRollbackRun}
            />
          ) : activeAppWindow === "tasks" ? (
            <TasksView
              tasks={fallbackWorkspace.tasks}
              activeTasksCount={fallbackWorkspace.metrics.activeTasks}
              dueTodayCount={fallbackWorkspace.metrics.dueToday}
              overdueCount={fallbackWorkspace.metrics.overdue}
              userEmail={displayEmail}
              onRefresh={refreshWorkspace}
              isRefreshing={isCheckingWorkspace}
              onAddTask={(task) => {
                setActiveAppWindow(null);
                executeChatCommand(`Create a task: "${task.title}"`);
              }}
            />
          ) : (
            /* PACT Hub: Full-width scaled workspace matching reference layout */
            <div className="w-full px-7 lg:px-9 py-6 space-y-6">
              {/* Greeting Heading & Refresh */}
              <div className="flex items-end justify-between gap-4">
                <div>
                  <h1 className="text-3xl font-bold tracking-tight text-[#0f172a] dark:text-[#f8fafc]">
                    {greeting}, {firstName}.
                  </h1>
                  <p className="text-sm text-[#64748b] dark:text-[#94a3b8] mt-1">
                    Here is your workspace summary for today, {weekdayLabel}.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={refreshWorkspace}
                  className="px-3.5 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#12151c] hover:bg-[#f8fafc] dark:hover:bg-white/[0.04] text-sm font-medium text-[#475569] dark:text-[#cbd5e1] flex items-center gap-2 cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 ${isCheckingWorkspace ? "animate-spin" : ""}`} />
                  <span>Sync workspace</span>
                </button>
              </div>

              {/* Schedule Conflict / Proactive Alert Card */}
              <ProactiveAlertsCard
                userId={user?.id || "default_user"}
                variant="banner"
                getAuthHeaders={getAuthHeaders}
                onResolveWithAi={(prompt) => executeChatCommand(prompt)}
              />

              {/* Command & Action Confirmation Card (PACT Hub Hero Panel) */}
              <section
                id="tour-executive-panel"
                aria-label="PACT Hub Command and Approvals"
                className="rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-6 space-y-4"
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-[#0f172a] dark:text-[#f8fafc]">
                      PACT Hub · Commands &amp; Approvals
                    </h2>
                    <p className="text-sm text-[#64748b] dark:text-[#94a3b8] mt-0.5">
                      Issue workspace commands across Gmail, Calendar, and Tasks. Outgoing writes pause here for approval.
                    </p>
                  </div>

                  {chatMessages.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setChatMessages([])}
                      className="text-sm text-[#64748b] hover:text-[#0f172a] dark:hover:text-white flex items-center gap-1.5 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Clear</span>
                    </button>
                  )}
                </div>

                {(chatMessages.length > 0 || chatLoading) && (
                  <div className="max-h-96 overflow-y-auto pr-1">
                    <CopilotFeed
                      messages={chatMessages}
                      isLoading={chatLoading}
                      onApproveAction={(approval, idx) =>
                        handleDecisionHitlAction(approval, idx, "APPROVED")
                      }
                      onRejectAction={(approval, idx) =>
                        handleDecisionHitlAction(approval, idx, "REJECTED")
                      }
                      onRollbackRun={handleRollbackRun}
                    />
                  </div>
                )}

                <form
                  id="tour-chat-interface"
                  onSubmit={handleSendChat}
                  className="flex items-center gap-2.5 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-[#f8fafc] dark:bg-[#161920] px-4 py-2.5 focus-within:border-[#2563eb] transition-colors"
                >
                  <input
                    type="text"
                    aria-label="Command input"
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder={
                      isListening
                        ? "Listening... speak your command now"
                        : "Summarize unread emails, check schedule conflicts, draft a reply, or create a task..."
                    }
                    className="flex-1 bg-transparent text-sm text-[#0f172a] dark:text-[#f8fafc] placeholder:text-[#94a3b8] focus:outline-none"
                  />

                  <button
                    type="button"
                    onClick={handleToggleVoiceInput}
                    aria-label={isListening ? "Stop voice input" : "Start voice input"}
                    className={`p-2 rounded-lg cursor-pointer transition-colors ${
                      isListening
                        ? "bg-rose-500 text-white"
                        : "text-[#64748b] hover:text-[#0f172a] dark:hover:text-white"
                    }`}
                  >
                    {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </button>

                  <button
                    type="submit"
                    disabled={!chatInput.trim() || chatLoading}
                    aria-label="Run command"
                    className="px-4 py-2 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] disabled:opacity-40 text-white text-sm font-medium flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
                  >
                    <span>Run</span>
                    <ArrowUp className="w-4 h-4" />
                  </button>
                </form>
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
                        onClick={() => setActiveAppWindow("gmail")}
                        className="text-sm font-medium text-[#2563eb] dark:text-[#60a5fa] hover:underline cursor-pointer"
                      >
                        Open Inbox
                      </button>
                    </div>

                    <div className="text-sm font-medium text-[#64748b] dark:text-[#94a3b8]">
                      Recent Mail ({fallbackWorkspace.metrics.unreadEmails} unread)
                    </div>

                    {recentEmails.length > 0 ? (
                      <div className="space-y-3.5">
                        {recentEmails.map((em) => (
                          <div
                            key={em.id}
                            className={`pl-3.5 py-1.5 border-l-[3px] flex items-start justify-between gap-3 ${
                              em.status === "unread"
                                ? "border-l-[#2563eb]"
                                : "border-l-emerald-600"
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
                                  onClick={() => setActiveAppWindow("gmail")}
                                  className="px-3 py-1 rounded-lg border border-[#e2e8f0] dark:border-white/[0.1] bg-[#f8fafc] dark:bg-[#161920] hover:bg-[#f1f5f9] text-xs font-medium text-[#334155] dark:text-[#cbd5e1] cursor-pointer"
                                >
                                  Open Email
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    executeChatCommand(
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
                        Tasks ({fallbackWorkspace.metrics.activeTasks} active)
                      </span>
                      <button
                        type="button"
                        onClick={() => setActiveAppWindow("tasks")}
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
                            onClick={() => setActiveAppWindow("tasks")}
                            className="w-full py-2 flex items-center justify-between gap-3 text-left hover:bg-[#f8fafc] dark:hover:bg-white/[0.03] rounded-lg px-2 -mx-2 cursor-pointer"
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
                          onClick={() => setActiveAppWindow("tasks")}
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
                    onOpenCalendar={() => setActiveAppWindow("calendar")}
                    onResolveConflict={(event) =>
                      executeChatCommand(
                        `Check conflicts and reschedule "${event.title}" from ${event.startTime} to an open slot.`
                      )
                    }
                    onScheduleClick={() => setActiveAppWindow("calendar")}
                  />
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Modals */}
      <PreferencesModal
        isOpen={isPreferencesOpen}
        onClose={() => setIsPreferencesOpen(false)}
        userId={user?.id || "default_user"}
        userEmail={displayEmail}
        isLiveGoogleData={isLive}
        isConnectingGoogle={isConnectingGoogle}
        onConnectGoogle={handleConnectGoogleServices}
        getAuthHeaders={getAuthHeaders}
      />

      <ActivityLogModal
        isOpen={isAuditOpen}
        onClose={() => setIsAuditOpen(false)}
        getAuthHeaders={getAuthHeaders}
      />

      <Modal
        isOpen={isLogoutModalOpen}
        onClose={() => setIsLogoutModalOpen(false)}
        title="Sign Out of P.A.C.T."
        maxWidth="sm"
      >
        <div className="space-y-4 text-left">
          <p className="text-xs text-[#444746] dark:text-[#c4c6cf]">
            End your active session for <span className="font-semibold text-[#1f1f1f] dark:text-white">{displayEmail}</span>?
          </p>
          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => setIsLogoutModalOpen(false)}
              className="px-4 py-2 rounded-full border border-[#e0e3e7] dark:border-[#34373d] text-xs font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={async () => {
                setIsLogoutModalOpen(false);
                await logout();
                router.push("/login");
              }}
              className="px-4 py-2 rounded-full bg-[#ba1a1a] hover:bg-[#93000a] text-white text-xs font-semibold cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </Modal>

      <SpotlightTour
        isOpen={isTourOpen}
        onClose={() => setIsTourOpen(false)}
      />
    </div>
  );
}
