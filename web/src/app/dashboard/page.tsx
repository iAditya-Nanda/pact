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
import {
  ChatMessageItem,
  HitlApprovalData,
} from "@/components/dashboard/CopilotFeed";
import { PactHubView } from "@/components/dashboard/PactHubView";
import { PreferencesView } from "@/components/dashboard/PreferencesView";
import { ActivityLogsView } from "@/components/dashboard/ActivityLogsView";
import { SpotlightTour } from "@/components/spotlight";
import { WorkspaceData } from "@/lib/workspace-service";
import {
  Activity,
  Bell,
  Calendar,
  CheckSquare,
  HelpCircle,
  Inbox,
  LayoutGrid,
  LogOut,
  Moon,
  Search,
  SlidersHorizontal,
  Sun,
} from "lucide-react";

const emptySubscribe = () => () => {};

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
  const [activeAppWindow, setActiveAppWindow] = useState<"gmail" | "calendar" | "tasks" | "activity" | "preferences" | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const commandInputRef = useRef<HTMLInputElement>(null);

  // Modals
  const [isTourOpen, setIsTourOpen] = useState(false);
  const [isLogoutModalOpen, setIsLogoutModalOpen] = useState(false);

  // Workspace & Agent states
  const [workspace, setWorkspace] = useState<WorkspaceData | null>(null);
  const [isCheckingWorkspace, setIsCheckingWorkspace] = useState(true);
  const [isConnectingGoogle, setIsConnectingGoogle] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatInput, setChatInput] = useState("");
  const [chatMessages, setChatMessages] = useState<ChatMessageItem[]>([]);

  useEffect(() => {
    if (mounted && !isLoading && !user) {
      router.push("/login");
    }
  }, [mounted, isLoading, user, router]);

  useEffect(() => {
    const timer = setTimeout(() => {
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

      const conversationHistory = chatMessages
        .slice(-8)
        .filter((m) => m.text && m.text.trim())
        .map((m) => ({
          role: m.sender === "user" ? "user" : "assistant",
          content: m.text.trim(),
        }));

      const browserTimezone =
        typeof Intl !== "undefined"
          ? Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata"
          : "Asia/Kolkata";

      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: msg,
          activeApp: activeAppWindow || "pact_hub",
          timezone: browserTimezone,
          userId: user?.id || "default_user",
          clientRequestId,
          conversationHistory,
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
            executionPlan: data.executionPlan || null,
          },
        ]);

        if (data.workspace) setWorkspace(data.workspace);
        if (data.status === "COMPLETED") {
          void refreshWorkspace();
        }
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
            executionPlan: data.executionPlan || null,
          },
        ]);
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
          <img
            src="/pact-logo.jpg"
            alt="PACT logo"
            className="w-9 h-9 rounded-xl object-cover bg-white ring-1 ring-[#e2e8f0] dark:ring-white/15 shrink-0"
          />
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
              onClick={() => setActiveAppWindow("activity")}
              className={`p-2 rounded-xl cursor-pointer transition-colors ${
                activeAppWindow === "activity"
                  ? "bg-[#eff6ff] dark:bg-[#1e293b] text-[#1d4ed8] dark:text-[#60a5fa]"
                  : "text-[#64748b] dark:text-[#94a3b8] hover:bg-[#f1f5f9] dark:hover:bg-white/[0.06]"
              }`}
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
              onClick={() => setActiveAppWindow("activity")}
              className={`w-full px-3.5 py-2.5 rounded-xl text-sm font-medium flex items-center gap-3 cursor-pointer transition-colors ${
                activeAppWindow === "activity"
                  ? "bg-[#eff6ff] dark:bg-[#1e293b] text-[#1d4ed8] dark:text-[#60a5fa]"
                  : "text-[#475569] dark:text-[#94a3b8] hover:bg-[#f8fafc] dark:hover:bg-white/[0.04]"
              }`}
            >
              <Activity className="w-4.5 h-4.5" />
              <span>Activity &amp; Logs</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveAppWindow("preferences")}
              className={`w-full px-3.5 py-2.5 rounded-xl text-sm font-medium flex items-center gap-3 cursor-pointer transition-colors ${
                activeAppWindow === "preferences"
                  ? "bg-[#eff6ff] dark:bg-[#1e293b] text-[#1d4ed8] dark:text-[#60a5fa]"
                  : "text-[#475569] dark:text-[#94a3b8] hover:bg-[#f8fafc] dark:hover:bg-white/[0.04]"
              }`}
            >
              <SlidersHorizontal className="w-4.5 h-4.5" />
              <span>Preferences</span>
            </button>
          </nav>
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
              getAuthHeaders={getAuthHeaders}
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
              getAuthHeaders={getAuthHeaders}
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
              getAuthHeaders={getAuthHeaders}
              onAddTask={(task) => {
                executeChatCommand(`Create a task: "${task.title}"`);
              }}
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
          ) : activeAppWindow === "activity" ? (
            <ActivityLogsView
              getAuthHeaders={getAuthHeaders}
              onRefreshWorkspace={refreshWorkspace}
            />
          ) : activeAppWindow === "preferences" ? (
            <PreferencesView
              userId={user?.id || "default_user"}
              userEmail={displayEmail}
              displayName={displayName}
              isLiveGoogleData={isLive}
              isConnectingGoogle={isConnectingGoogle}
              onConnectGoogle={handleConnectGoogleServices}
              getAuthHeaders={getAuthHeaders}
              isDark={isDark}
              onToggleTheme={handleToggleTheme}
              onOpenTour={() => setIsTourOpen(true)}
              onSignOut={() => setIsLogoutModalOpen(true)}
            />
          ) : (
            <PactHubView
              greeting={greeting}
              firstName={firstName}
              weekdayLabel={weekdayLabel}
              userId={user?.id || "default_user"}
              workspace={fallbackWorkspace}
              recentEmails={recentEmails}
              pendingTasks={pendingTasks}
              filteredEvents={filteredEvents}
              isCheckingWorkspace={isCheckingWorkspace}
              onRefreshWorkspace={refreshWorkspace}
              getAuthHeaders={getAuthHeaders}
              chatInput={chatInput}
              onChatInputChange={setChatInput}
              onSendChat={handleSendChat}
              chatLoading={chatLoading}
              chatMessages={chatMessages}
              onClearChat={() => setChatMessages([])}
              onExecuteCommand={executeChatCommand}
              onApproveAction={(approval, idx) =>
                handleDecisionHitlAction(approval, idx, "APPROVED")
              }
              onRejectAction={(approval, idx) =>
                handleDecisionHitlAction(approval, idx, "REJECTED")
              }
              onRollbackRun={handleRollbackRun}
              onOpenApp={(app) => setActiveAppWindow(app)}
              onOpenPreferences={() => setActiveAppWindow("preferences")}
              onOpenAudit={() => setActiveAppWindow("activity")}
            />
          )}
        </main>
      </div>

      {/* Modals */}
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
