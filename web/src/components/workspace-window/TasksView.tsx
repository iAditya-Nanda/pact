"use client";

import React, { useMemo, useState } from "react";
import {
  ArrowUp,
  Check,
  CheckCircle2,
  Circle,
  ExternalLink,
  GripVertical,
  ListFilter,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { WorkspaceTask } from "@/lib/workspace-service";
import { Modal } from "@/components/ui/Modal";
import {
  CopilotFeed,
  ChatMessageItem,
  HitlApprovalData,
} from "@/components/dashboard/CopilotFeed";
import { usePactEvents } from "@/lib/usePactEvents";

interface ServerPendingItem {
  kind: "hitl_run" | "proactive_alert";
  id: string;
  run_id?: string;
  tool_name?: string;
  summary?: string;
  payload_hash?: string;
  payload?: Record<string, unknown>;
  is_reversible?: boolean;
  policy_warnings?: string[];
  alert_id?: string;
  alert_type?: string;
  severity?: string;
  title?: string;
  description?: string;
  proposed_resolution?: string | null;
  proposed_action?: { tool_name?: string; parameters?: Record<string, unknown> } | null;
}

interface TasksViewProps {
  tasks: WorkspaceTask[];
  activeTasksCount: number;
  dueTodayCount: number;
  overdueCount: number;
  userEmail: string;
  onRefresh?: () => void;
  isRefreshing?: boolean;
  onAddTask?: (task: { title: string; description?: string; dueDate?: string }) => void;
  onRunCommand?: (prompt: string) => Promise<void>;
  chatMessages?: ChatMessageItem[];
  chatLoading?: boolean;
  onApproveAction?: (approval: HitlApprovalData, msgIndex: number) => Promise<void>;
  onRejectAction?: (approval: HitlApprovalData, msgIndex: number) => Promise<void>;
  onRollbackRun?: (runId: string, msgIndex: number) => Promise<void>;
  getAuthHeaders?: () => Promise<Record<string, string>>;
}

export const TasksView: React.FC<TasksViewProps> = ({
  tasks: initialTasks,
  userEmail,
  onRefresh,
  isRefreshing = false,
  onAddTask,
  onRunCommand,
  chatMessages = [],
  chatLoading = false,
  onApproveAction,
  onRejectAction,
  onRollbackRun,
  getAuthHeaders,
}) => {
  const defaultAssignee = useMemo(() => {
    const raw = (userEmail || "").split("@")[0];
    if (!raw) return "Workspace Owner";
    return raw
      .replace(/[._-]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }, [userEmail]);

  const [tasks, setTasks] = useState<WorkspaceTask[]>(initialTasks);
  const [activeTab, setActiveTab] = useState<"active" | "approvals" | "completed">("active");
  const [priorityFilter, setPriorityFilter] = useState<"all" | "today" | "urgent">("all");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  // Drag & Drop state
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<"pending" | "in_progress" | null>(null);

  // Create / Edit Task Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [formTitle, setFormTitle] = useState("");
  const [formCategory, setFormCategory] = useState("Operations");
  const [formPriority, setFormPriority] = useState<WorkspaceTask["priority"]>("medium");
  const [formStatus, setFormStatus] = useState<"pending" | "in_progress">("pending");
  const [formAssignee, setFormAssignee] = useState(defaultAssignee);
  const [formDue, setFormDue] = useState("Today, 5:00 PM");
  const [formNotes, setFormNotes] = useState("");

  const [quickCmd, setQuickCmd] = useState("");
  const [serverPending, setServerPending] = useState<ServerPendingItem[]>([]);

  const loadServerPending = React.useCallback(async () => {
    if (!getAuthHeaders) return;
    try {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/actions/pending", { headers });
      if (res.ok) {
        const data = await res.json();
        setServerPending(Array.isArray(data) ? data : []);
      }
    } catch {
      // Non-fatal
    }
  }, [getAuthHeaders]);

  React.useEffect(() => {
    const t = setTimeout(() => {
      void loadServerPending();
    }, 0);
    return () => clearTimeout(t);
  }, [loadServerPending]);

  usePactEvents({
    getAuthHeaders: getAuthHeaders || (async () => ({})),
    enabled: Boolean(getAuthHeaders),
    onEvent: (evt) => {
      if (evt.event === "proactive_alert" || evt.event === "audit_update") {
        void loadServerPending();
      }
    },
  });

  React.useEffect(() => {
    let cancelled = false;
    const syncWithBackendMetadata = async () => {
      let metaMap: Record<string, { column_status?: string; category?: string; assignee?: string; priority?: string }> = {};
      if (getAuthHeaders) {
        try {
          const headers = await getAuthHeaders();
          const res = await fetch("/api/workspace/sync/tasks/metadata", { headers });
          if (res.ok) {
            metaMap = (await res.json()) || {};
          }
        } catch {
          // Non-fatal fallback
        }
      }
      if (cancelled) return;
      setTasks((prev) => {
        const localMap = new Map(prev.map((t) => [t.id, t]));
        const merged = initialTasks.map((incoming) => {
          const meta = metaMap[incoming.id];
          const existing = localMap.get(incoming.id);
          const resolvedStatus =
            incoming.status === "completed"
              ? "completed"
              : ((meta?.column_status as WorkspaceTask["status"]) ||
                  existing?.status ||
                  incoming.status);
          return {
            ...incoming,
            status: resolvedStatus,
            category: meta?.category || existing?.category || incoming.category,
            assignee: meta?.assignee || existing?.assignee || incoming.assignee,
            priority: ((meta?.priority as WorkspaceTask["priority"]) || existing?.priority || incoming.priority),
            dueDate: existing?.dueDate || incoming.dueDate,
            description: existing?.description ?? incoming.description,
          };
        });
        const localOnly = prev.filter(
          (t) => t.id.startsWith("tsk_user_") && !initialTasks.some((inc) => inc.id === t.id)
        );
        return [...localOnly, ...merged];
      });
    };
    const timer = setTimeout(() => {
      void syncWithBackendMetadata();
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [initialTasks, getAuthHeaders]);

  const pendingApprovals = useMemo(
    () =>
      chatMessages
        .map((m, msgIndex) => ({ msg: m, msgIndex }))
        .filter(
          (
            entry
          ): entry is {
            msg: ChatMessageItem & { hitlApproval: HitlApprovalData };
            msgIndex: number;
          } => Boolean(entry.msg.hitlApproval && !entry.msg.decisionHandled)
        ),
    [chatMessages]
  );

  // Merge backend-persisted HITL runs (deduped against live chatMessages) + unresolved proactive alerts
  const chatRunIds = useMemo(
    () => new Set(pendingApprovals.map((p) => p.msg.hitlApproval.run_id).filter(Boolean)),
    [pendingApprovals]
  );
  const externalPendingItems = useMemo(
    () =>
      serverPending.filter((item) => {
        if (item.kind === "hitl_run" && item.run_id && chatRunIds.has(item.run_id)) {
          return false;
        }
        return true;
      }),
    [serverPending, chatRunIds]
  );
  const totalPendingApprovals = pendingApprovals.length + externalPendingItems.length;

  const handleDismissPendingAlert = async (alertId: string) => {
    setServerPending((prev) => prev.filter((item) => item.alert_id !== alertId && item.id !== alertId));
    if (!getAuthHeaders) return;
    try {
      const headers = await getAuthHeaders();
      await fetch("/api/alerts", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dismiss", alertId }),
      });
    } catch {
      void loadServerPending();
    }
  };

  const handleServerHitlDecision = async (item: ServerPendingItem, decision: "APPROVED" | "REJECTED") => {
    if (!item.run_id || !getAuthHeaders) return;
    setServerPending((prev) => prev.filter((p) => p.id !== item.id));
    try {
      const headers = await getAuthHeaders();
      await fetch("/api/actions/approve", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          run_id: item.run_id,
          decision,
          payload_hash: item.payload_hash,
        }),
      });
      onRefresh?.();
      void loadServerPending();
    } catch {
      void loadServerPending();
    }
  };

  const triggerAlertPrompt = (item: ServerPendingItem) => {
    if (!onRunCommand) return;
    const params = item.proposed_action?.parameters;
    if (item.alert_type === "EMAIL_MEETING_REQUEST" && params) {
      const title = String(params.title || item.title || "Meeting");
      const start = params.start_time ? ` from ${String(params.start_time)}` : "";
      const end = params.end_time ? ` to ${String(params.end_time)}` : "";
      void onRunCommand(`Schedule calendar event "${title}"${start}${end}`);
      return;
    }
    if (item.alert_type === "EMAIL_ACTION_ITEM" && params) {
      void onRunCommand(`Create a task: "${String(params.title || item.title)}"`);
      return;
    }
    void onRunCommand(`${item.proposed_resolution || item.title} (Context: ${item.title})`);
  };

  const filteredTasks = useMemo(
    () =>
      tasks.filter((t) => {
        if (priorityFilter === "today") return t.isDueToday;
        if (priorityFilter === "urgent") return t.priority === "urgent" || t.priority === "high";
        return true;
      }),
    [tasks, priorityFilter]
  );

  const todoTasks = filteredTasks.filter((t) => t.status === "pending");
  const inProgressTasks = filteredTasks.filter((t) => t.status === "in_progress");
  const completedTasks = filteredTasks.filter((t) => t.status === "completed");
  const activeCount = todoTasks.length + inProgressTasks.length;

  const selectedTask =
    tasks.find((t) => t.id === selectedTaskId) ||
    todoTasks[0] ||
    inProgressTasks[0] ||
    null;

  const openCreateModal = (column: "pending" | "in_progress" = "pending") => {
    setEditingTaskId(null);
    setFormTitle("");
    setFormCategory("Operations");
    setFormPriority("medium");
    setFormStatus(column);
    setFormAssignee(defaultAssignee);
    setFormDue("Today, 5:00 PM");
    setFormNotes("");
    setIsModalOpen(true);
  };

  const openEditModal = (task: WorkspaceTask, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setEditingTaskId(task.id);
    setFormTitle(task.title);
    setFormCategory(task.category || "Operations");
    setFormPriority(task.priority || "medium");
    setFormStatus(task.status === "in_progress" ? "in_progress" : "pending");
    setFormAssignee(task.assignee || defaultAssignee);
    setFormDue(task.dueDate || "Today, 5:00 PM");
    setFormNotes(task.description || "");
    setIsModalOpen(true);
  };

  const handleSaveTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formTitle.trim()) return;

    if (editingTaskId) {
      const updatedFields = {
        title: formTitle.trim(),
        category: formCategory.trim() || "Operations",
        priority: formPriority,
        status: formStatus,
        assignee: formAssignee.trim() || defaultAssignee,
        dueDate: formDue.trim() || "Today, 5:00 PM",
        description: formNotes.trim() || undefined,
      };
      setTasks((prev) =>
        prev.map((t) => (t.id === editingTaskId ? { ...t, ...updatedFields } : t))
      );
      setIsModalOpen(false);
      if (getAuthHeaders) {
        try {
          const headers = await getAuthHeaders();
          await fetch(`/api/workspace/sync/tasks/${encodeURIComponent(editingTaskId)}`, {
            method: "PATCH",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({
              title: updatedFields.title,
              category: updatedFields.category,
              priority: updatedFields.priority,
              status: updatedFields.status,
              assignee: updatedFields.assignee,
              description: updatedFields.description,
            }),
          });
          onRefresh?.();
        } catch {
          // Keep optimistic UI state
        }
      }
      return;
    }

    const tempId = `tsk_user_${Date.now()}`;
    const newTask: WorkspaceTask = {
      id: tempId,
      title: formTitle.trim(),
      category: formCategory.trim() || "Operations",
      description: formNotes.trim() || undefined,
      dueDate: formDue.trim() || "Today, 5:00 PM",
      priority: formPriority,
      status: formStatus,
      assignee: formAssignee.trim() || defaultAssignee,
      isDueToday: formDue.toLowerCase().includes("today"),
      isOverdue: false,
    };

    setTasks((prev) => [newTask, ...prev]);
    setSelectedTaskId(newTask.id);
    setIsModalOpen(false);

    if (getAuthHeaders) {
      try {
        const headers = await getAuthHeaders();
        const res = await fetch("/api/workspace/sync/tasks", {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({
            title: newTask.title,
            description: newTask.description,
            priority: newTask.priority.toUpperCase(),
            category: newTask.category,
            assignee: newTask.assignee,
            column_status: newTask.status,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          const realId = data?.task?.task_id;
          if (realId) {
            setTasks((prev) => prev.map((t) => (t.id === tempId ? { ...t, id: realId } : t)));
            setSelectedTaskId(realId);
          }
          onRefresh?.();
          return;
        }
      } catch {
        // Fallback to agent command if direct sync endpoint unreachable
      }
    }

    if (onAddTask) {
      onAddTask({
        title: newTask.title,
        description: newTask.description,
        dueDate: newTask.dueDate,
      });
    }
  };

  const updateTaskStatus = async (
    taskId: string,
    nextStatus: WorkspaceTask["status"],
    e?: React.MouseEvent
  ) => {
    e?.stopPropagation();
    setTasks((prev) =>
      prev.map((t) => (t.id === taskId ? { ...t, status: nextStatus } : t))
    );
    if (getAuthHeaders) {
      try {
        const headers = await getAuthHeaders();
        await fetch(`/api/workspace/sync/tasks/${encodeURIComponent(taskId)}`, {
          method: "PATCH",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ status: nextStatus }),
        });
        if (nextStatus === "completed") onRefresh?.();
      } catch {
        // Keep optimistic UI state
      }
    }
  };

  const handleDeleteTask = async (taskId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
    if (getAuthHeaders) {
      try {
        const headers = await getAuthHeaders();
        await fetch(`/api/workspace/sync/tasks/${encodeURIComponent(taskId)}`, {
          method: "DELETE",
          headers,
        });
        onRefresh?.();
      } catch {
        // Keep optimistic UI state
      }
    }
  };

  // Native HTML5 Drag & Drop Handlers
  const handleDragStart = (taskId: string, e: React.DragEvent<HTMLDivElement>) => {
    setDraggedTaskId(taskId);
    e.dataTransfer.setData("text/plain", taskId);
    e.dataTransfer.effectAllowed = "move";
  };

  const handleDragOverColumn = (
    column: "pending" | "in_progress",
    e: React.DragEvent<HTMLDivElement>
  ) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverColumn !== column) {
      setDragOverColumn(column);
    }
  };

  const handleDropOnColumn = (
    targetColumn: "pending" | "in_progress",
    e: React.DragEvent<HTMLDivElement>
  ) => {
    e.preventDefault();
    const id = e.dataTransfer.getData("text/plain") || draggedTaskId;
    if (id) {
      updateTaskStatus(id, targetColumn);
      setSelectedTaskId(id);
    }
    setDraggedTaskId(null);
    setDragOverColumn(null);
  };

  const handleDragEnd = () => {
    setDraggedTaskId(null);
    setDragOverColumn(null);
  };

  const handleCycleFilter = () => {
    setPriorityFilter((prev) =>
      prev === "all" ? "today" : prev === "today" ? "urgent" : "all"
    );
  };

  const handleLaunchPopout = () => {
    if (typeof window !== "undefined") {
      window.open("https://tasks.google.com", "GoogleTasksApp", "width=900,height=780");
    }
  };

  const handleQuickSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickCmd.trim() || chatLoading || !onRunCommand) return;
    const msg = quickCmd.trim();
    setQuickCmd("");
    await onRunCommand(msg);
  };

  const priorityTextColor = (priority: WorkspaceTask["priority"]) => {
    switch (priority) {
      case "urgent":
      case "high":
        return "text-rose-600 dark:text-rose-400";
      case "medium":
        return "text-amber-600 dark:text-amber-400";
      default:
        return "text-[#64748b] dark:text-[#94a3b8]";
    }
  };

  const initialsFor = (name: string) =>
    name
      .split(" ")
      .map((part) => part[0])
      .join("")
      .toUpperCase()
      .slice(0, 2) || "U";

  const renderKanbanCard = (task: WorkspaceTask) => {
    const assignee = task.assignee || defaultAssignee;
    const category = task.category || "Operations";
    const isDragging = draggedTaskId === task.id;
    const isSelected = selectedTask?.id === task.id;

    return (
      <div
        key={task.id}
        draggable
        onDragStart={(e) => handleDragStart(task.id, e)}
        onDragEnd={handleDragEnd}
        onClick={() => setSelectedTaskId(task.id)}
        className={`p-4 rounded-xl border bg-white dark:bg-[#161920] space-y-2.5 cursor-grab active:cursor-grabbing transition-all select-none ${
          isDragging
            ? "opacity-50 scale-[0.98] border-[#2563eb]"
            : isSelected
            ? "border-[#2563eb] shadow-xs"
            : "border-[#e2e8f0] dark:border-white/[0.08] hover:border-[#94a3b8]"
        }`}
      >
        {/* Top Row: Category label + Drag grip + Edit/Delete */}
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#2563eb] dark:text-[#60a5fa] truncate">
            {category}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={(e) => openEditModal(task, e)}
              aria-label={`Edit ${task.title}`}
              className="p-1 text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={(e) => handleDeleteTask(task.id, e)}
              aria-label={`Delete ${task.title}`}
              className="p-1 text-[#94a3b8] hover:text-rose-600 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
            <GripVertical className="w-3.5 h-3.5 text-[#cbd5e1] dark:text-[#475569]" />
          </div>
        </div>

        {/* Title & Notes */}
        <div className="space-y-1">
          <div className="text-sm font-semibold text-[#0f172a] dark:text-[#f8fafc] leading-snug">
            {task.title}
          </div>
          {task.description && (
            <p className="text-xs text-[#64748b] dark:text-[#94a3b8] line-clamp-2">
              {task.description}
            </p>
          )}
        </div>

        {/* Status & Priority Metadata matching card structure */}
        <div className="space-y-1 text-xs pt-0.5">
          <div className="text-[#475569] dark:text-[#cbd5e1]">
            Status:{" "}
            <span className="font-medium text-[#0f172a] dark:text-white">
              {task.status === "in_progress" ? "In Progress" : "To Do"}
            </span>
          </div>
          <div className="text-[#475569] dark:text-[#cbd5e1]">
            Priority:{" "}
            <span className={`font-semibold capitalize ${priorityTextColor(task.priority)}`}>
              {task.priority}
            </span>
          </div>
        </div>

        {/* Assignee & Deadline + Quick Complete */}
        <div className="pt-2.5 border-t border-[#f1f5f9] dark:border-white/[0.06] flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-5 h-5 rounded-full bg-[#e2e8f0] dark:bg-white/[0.12] text-[#0f172a] dark:text-white flex items-center justify-center text-[10px] font-semibold shrink-0">
              {initialsFor(assignee)}
            </div>
            <div className="min-w-0 leading-tight">
              <div className="text-xs font-medium text-[#0f172a] dark:text-[#e2e8f0] truncate">
                {assignee}
              </div>
              {task.dueDate && (
                <div className="text-[11px] text-[#64748b] dark:text-[#94a3b8] truncate tabular-nums">
                  Deadline: {task.dueDate}
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={(e) => updateTaskStatus(task.id, "completed", e)}
            className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline flex items-center gap-1 shrink-0 cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            <span>Done</span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col bg-[#f4f7fb] dark:bg-[#0c0d10] text-[#0f172a] dark:text-[#e2e8f0] overflow-hidden">
      {/* Top Header & Actions */}
      <div className="px-7 lg:px-9 pt-5 pb-3 flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0f172a] dark:text-[#f8fafc] leading-tight">
            Tasks
          </h1>
          <p className="text-sm text-[#64748b] dark:text-[#94a3b8]">
            Workflows &amp; Task Management · Drag cards between To Do and In Progress
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleCycleFilter}
            className="px-3.5 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#12151c] hover:bg-[#f8fafc] text-sm font-medium text-[#334155] dark:text-[#cbd5e1] flex items-center gap-2 cursor-pointer"
          >
            <ListFilter className="w-4 h-4" />
            <span>
              {priorityFilter === "all"
                ? "Filter: All"
                : priorityFilter === "today"
                ? "Filter: Due Today"
                : "Filter: Priority"}
            </span>
          </button>

          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={isRefreshing}
              title="Refresh Tasks"
              aria-label="Refresh Tasks"
              className="p-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#12151c] text-[#475569] dark:text-[#cbd5e1] hover:bg-[#f8fafc] cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? "animate-spin" : ""}`} />
            </button>
          )}

          <button
            type="button"
            onClick={handleLaunchPopout}
            title="Open Google Tasks in new tab"
            aria-label="Open Google Tasks in new tab"
            className="p-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-white dark:bg-[#12151c] text-[#475569] dark:text-[#cbd5e1] hover:bg-[#f8fafc] cursor-pointer"
          >
            <ExternalLink className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => openCreateModal("pending")}
            className="px-4 py-2 rounded-xl bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-sm font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>New Task</span>
          </button>
        </div>
      </div>

      {/* Underline Tab Bar: Active | Awaiting Approval | Completed */}
      <div className="px-7 lg:px-9 border-b border-[#e2e8f0] dark:border-white/[0.08] flex items-center gap-6 text-sm shrink-0">
        <button
          type="button"
          onClick={() => setActiveTab("active")}
          className={`py-2.5 border-b-2 font-medium transition-colors cursor-pointer ${
            activeTab === "active"
              ? "border-[#2563eb] text-[#1d4ed8] dark:text-[#60a5fa]"
              : "border-transparent text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white"
          }`}
        >
          Active ({activeCount})
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("approvals")}
          className={`py-2.5 border-b-2 font-medium transition-colors cursor-pointer ${
            activeTab === "approvals"
              ? "border-[#2563eb] text-[#1d4ed8] dark:text-[#60a5fa]"
              : "border-transparent text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white"
          }`}
        >
          Awaiting Approval ({totalPendingApprovals})
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("completed")}
          className={`py-2.5 border-b-2 font-medium transition-colors cursor-pointer ${
            activeTab === "completed"
              ? "border-[#2563eb] text-[#1d4ed8] dark:text-[#60a5fa]"
              : "border-transparent text-[#64748b] dark:text-[#94a3b8] hover:text-[#0f172a] dark:hover:text-white"
          }`}
        >
          Completed ({completedTasks.length})
        </button>
      </div>

      {/* Main Content Split: Left Kanban / Tabs | Right Task Summary */}
      <div className="flex-1 px-7 lg:px-9 py-5 flex flex-col xl:flex-row gap-6 min-h-0 overflow-hidden">
        {/* Left/Center Columns Area */}
        <div className="flex-1 min-w-0 flex flex-col gap-4 min-h-0">
          {activeTab === "active" && (
            <>
              {/* 3-Column Kanban Board with Drag & Drop on TO DO <-> IN PROGRESS */}
              <div className="flex-1 grid grid-cols-1 md:grid-cols-3 gap-4 min-h-0 overflow-y-auto pr-0.5">
                {/* Column 1: TO DO (Droppable) */}
                <div
                  onDragOver={(e) => handleDragOverColumn("pending", e)}
                  onDragLeave={() => setDragOverColumn((prev) => (prev === "pending" ? null : prev))}
                  onDrop={(e) => handleDropOnColumn("pending", e)}
                  className={`rounded-2xl border flex flex-col min-h-[280px] transition-colors ${
                    dragOverColumn === "pending"
                      ? "border-[#2563eb] bg-[#eff6ff]/50 dark:bg-[#1e293b]/40 ring-2 ring-[#2563eb]/25"
                      : "border-[#e2e8f0] dark:border-white/[0.08] bg-white/70 dark:bg-[#12151c]"
                  }`}
                >
                  <div className="px-4 py-3 border-b border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] rounded-t-2xl flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-[#475569] dark:text-[#94a3b8]">
                      To Do ({todoTasks.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => openCreateModal("pending")}
                      aria-label="Add To Do task"
                      className="p-1 rounded-md text-[#64748b] hover:text-[#0f172a] dark:hover:text-white cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="p-3 space-y-3 flex-1 overflow-y-auto">
                    {todoTasks.length > 0 ? (
                      todoTasks.map(renderKanbanCard)
                    ) : (
                      <div className="py-10 text-center text-xs text-[#64748b] dark:text-[#94a3b8] border border-dashed border-[#e2e8f0] dark:border-white/[0.08] rounded-xl">
                        {dragOverColumn === "pending"
                          ? "Drop card here to move to To Do"
                          : "No tasks in To Do. Click + to add one."}
                      </div>
                    )}
                  </div>
                </div>

                {/* Column 2: IN PROGRESS (Droppable) */}
                <div
                  onDragOver={(e) => handleDragOverColumn("in_progress", e)}
                  onDragLeave={() =>
                    setDragOverColumn((prev) => (prev === "in_progress" ? null : prev))
                  }
                  onDrop={(e) => handleDropOnColumn("in_progress", e)}
                  className={`rounded-2xl border flex flex-col min-h-[280px] transition-colors ${
                    dragOverColumn === "in_progress"
                      ? "border-[#2563eb] bg-[#eff6ff]/60 dark:bg-[#1e293b]/50 ring-2 ring-[#2563eb]/30"
                      : "border-[#e2e8f0] dark:border-white/[0.08] bg-white/70 dark:bg-[#12151c]"
                  }`}
                >
                  <div className="px-4 py-3 border-b border-[#e2e8f0] dark:border-white/[0.08] bg-[#eff6ff]/70 dark:bg-[#1e293b]/50 rounded-t-2xl flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-[#1d4ed8] dark:text-[#60a5fa]">
                      In Progress ({inProgressTasks.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => openCreateModal("in_progress")}
                      aria-label="Add In Progress task"
                      className="p-1 rounded-md text-[#1d4ed8] dark:text-[#60a5fa] hover:bg-black/5 cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="p-3 space-y-3 flex-1 overflow-y-auto">
                    {inProgressTasks.length > 0 ? (
                      inProgressTasks.map(renderKanbanCard)
                    ) : (
                      <div className="py-10 text-center text-xs text-[#64748b] dark:text-[#94a3b8] border border-dashed border-[#e2e8f0] dark:border-white/[0.08] rounded-xl">
                        {dragOverColumn === "in_progress"
                          ? "Drop card here to move to In Progress"
                          : "Drag a card here or click + to add"}
                      </div>
                    )}
                  </div>
                </div>

                {/* Column 3: AWAITING APPROVAL (Unified across Tasks, Calendar, Gmail & Alerts) */}
                <div className="rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white/70 dark:bg-[#12151c] flex flex-col min-h-[280px]">
                  <div className="px-4 py-3 border-b border-[#e2e8f0] dark:border-white/[0.08] bg-[#fffbeb] dark:bg-amber-950/30 rounded-t-2xl flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                      Awaiting Approval ({totalPendingApprovals})
                    </span>
                  </div>

                  <div className="p-3 space-y-3 flex-1 overflow-y-auto">
                    {totalPendingApprovals > 0 ? (
                      <>
                        {pendingApprovals.map(({ msg, msgIndex }) => {
                          const approval = msg.hitlApproval;
                          return (
                            <div
                              key={`chat_${msgIndex}`}
                              className="p-4 rounded-xl border border-amber-300/70 dark:border-amber-500/30 bg-white dark:bg-[#161920] space-y-3"
                            >
                              <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                                Pending Confirmation
                              </div>
                              <div className="text-sm font-semibold text-[#0f172a] dark:text-white leading-snug">
                                {approval.summary || "Action awaiting your confirmation"}
                              </div>

                              <div className="flex items-center gap-2 pt-1">
                                {onApproveAction && (
                                  <button
                                    type="button"
                                    onClick={() => onApproveAction(approval, msgIndex)}
                                    className="flex-1 py-1.5 px-3 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-xs font-medium flex items-center justify-center gap-1 cursor-pointer"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                    <span>Approve</span>
                                  </button>
                                )}
                                {onRejectAction && (
                                  <button
                                    type="button"
                                    onClick={() => onRejectAction(approval, msgIndex)}
                                    className="py-1.5 px-3 rounded-lg border border-[#cbd5e1] dark:border-white/[0.15] text-xs font-medium text-[#475569] dark:text-[#cbd5e1] hover:bg-[#f8fafc] flex items-center gap-1 cursor-pointer"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                    <span>Decline</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}

                        {externalPendingItems.map((item) => (
                          <div
                            key={item.id}
                            className="p-4 rounded-xl border border-amber-300/70 dark:border-amber-500/30 bg-white dark:bg-[#161920] space-y-2.5"
                          >
                            <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                              <span>
                                {item.kind === "hitl_run"
                                  ? "Saved Approval"
                                  : item.alert_type === "EMAIL_MEETING_REQUEST"
                                  ? "Calendar Request"
                                  : item.alert_type === "EMAIL_ACTION_ITEM"
                                  ? "Email Task"
                                  : item.alert_type === "SCHEDULE_CONFLICT"
                                  ? "Schedule Conflict"
                                  : "Proactive Approval"}
                              </span>
                            </div>
                            <div className="text-sm font-semibold text-[#0f172a] dark:text-white leading-snug">
                              {item.kind === "hitl_run" ? item.summary : item.title}
                            </div>
                            {item.description && (
                              <p className="text-xs text-[#64748b] dark:text-[#94a3b8] line-clamp-2">
                                {item.description}
                              </p>
                            )}

                            <div className="flex items-center gap-2 pt-1">
                              {item.kind === "hitl_run" ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void handleServerHitlDecision(item, "APPROVED")}
                                    className="flex-1 py-1.5 px-3 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-xs font-medium flex items-center justify-center gap-1 cursor-pointer"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                    <span>Approve</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleServerHitlDecision(item, "REJECTED")}
                                    className="py-1.5 px-3 rounded-lg border border-[#cbd5e1] dark:border-white/[0.15] text-xs font-medium text-[#475569] dark:text-[#cbd5e1] hover:bg-[#f8fafc] flex items-center gap-1 cursor-pointer"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                    <span>Decline</span>
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => triggerAlertPrompt(item)}
                                    className="flex-1 py-1.5 px-3 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-xs font-medium flex items-center justify-center gap-1 cursor-pointer"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                    <span>Review &amp; Act</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDismissPendingAlert(item.alert_id || item.id)}
                                    className="py-1.5 px-3 rounded-lg border border-[#cbd5e1] dark:border-white/[0.15] text-xs font-medium text-[#475569] dark:text-[#cbd5e1] hover:bg-[#f8fafc] flex items-center gap-1 cursor-pointer"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                    <span>Dismiss</span>
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        ))}
                      </>
                    ) : (
                      <div className="py-10 text-center text-xs text-[#64748b] dark:text-[#94a3b8] border border-dashed border-[#e2e8f0] dark:border-white/[0.08] rounded-xl">
                        No actions awaiting confirmation.
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Bottom Completed Summary Footer Bar */}
              <div className="rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] px-4 py-3 flex items-center justify-between gap-4 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0 text-sm">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span className="font-medium text-[#0f172a] dark:text-[#f8fafc] truncate">
                    {completedTasks.length > 0
                      ? `Latest completed: ${completedTasks[0].title}`
                      : "Completed tasks appear here"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab("completed")}
                  className="text-xs font-medium text-[#2563eb] dark:text-[#60a5fa] hover:underline shrink-0 cursor-pointer"
                >
                  View Completed ({completedTasks.length})
                </button>
              </div>
            </>
          )}

          {activeTab === "approvals" && (
            <div className="flex-1 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-5 overflow-y-auto space-y-4">
              {totalPendingApprovals > 0 ? (
                <>
                  {pendingApprovals.length > 0 && (
                    <CopilotFeed
                      messages={pendingApprovals.map((p) => p.msg)}
                      isLoading={chatLoading}
                      onApproveAction={
                        onApproveAction
                          ? (approval, localIdx) =>
                              onApproveAction(approval, pendingApprovals[localIdx].msgIndex)
                          : undefined
                      }
                      onRejectAction={
                        onRejectAction
                          ? (approval, localIdx) =>
                              onRejectAction(approval, pendingApprovals[localIdx].msgIndex)
                          : undefined
                      }
                      onRollbackRun={onRollbackRun}
                    />
                  )}
                  {externalPendingItems.map((item) => (
                    <div
                      key={item.id}
                      className="p-4 rounded-xl border border-amber-300/70 dark:border-amber-500/30 bg-[#fffbeb]/40 dark:bg-amber-950/20 space-y-2.5"
                    >
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                        {item.kind === "hitl_run"
                          ? "Saved Approval"
                          : item.alert_type === "EMAIL_MEETING_REQUEST"
                          ? "Calendar Request"
                          : item.alert_type === "EMAIL_ACTION_ITEM"
                          ? "Email Task"
                          : item.alert_type === "SCHEDULE_CONFLICT"
                          ? "Schedule Conflict"
                          : "Proactive Approval"}
                      </div>
                      <div className="text-sm font-semibold text-[#0f172a] dark:text-white">
                        {item.kind === "hitl_run" ? item.summary : item.title}
                      </div>
                      {item.description && (
                        <p className="text-xs text-[#64748b] dark:text-[#94a3b8]">
                          {item.description}
                        </p>
                      )}
                      <div className="flex items-center gap-2 pt-1">
                        {item.kind === "hitl_run" ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleServerHitlDecision(item, "APPROVED")}
                              className="py-1.5 px-4 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-xs font-medium cursor-pointer"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleServerHitlDecision(item, "REJECTED")}
                              className="py-1.5 px-4 rounded-lg border border-[#cbd5e1] dark:border-white/[0.15] text-xs font-medium text-[#475569] dark:text-[#cbd5e1] cursor-pointer"
                            >
                              Decline
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => triggerAlertPrompt(item)}
                              className="py-1.5 px-4 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-xs font-medium cursor-pointer"
                            >
                              Review &amp; Act
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDismissPendingAlert(item.alert_id || item.id)}
                              className="py-1.5 px-4 rounded-lg border border-[#cbd5e1] dark:border-white/[0.15] text-xs font-medium text-[#475569] dark:text-[#cbd5e1] cursor-pointer"
                            >
                              Dismiss
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </>
              ) : (
                <div className="py-12 text-center text-sm text-[#64748b] dark:text-[#94a3b8]">
                  No actions awaiting approval right now.
                </div>
              )}
            </div>
          )}

          {activeTab === "completed" && (
            <div className="flex-1 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-5 overflow-y-auto">
              {completedTasks.length > 0 ? (
                <div className="divide-y divide-[#f1f5f9] dark:divide-white/[0.06]">
                  {completedTasks.map((task) => (
                    <div
                      key={task.id}
                      className="py-3 flex items-center justify-between gap-4"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span className="text-sm line-through text-[#64748b] dark:text-[#94a3b8] truncate">
                          {task.title}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => updateTaskStatus(task.id, "pending", e)}
                          className="text-xs font-medium text-[#2563eb] dark:text-[#60a5fa] hover:underline cursor-pointer"
                        >
                          Reopen
                        </button>
                        <button
                          type="button"
                          onClick={(e) => handleDeleteTask(task.id, e)}
                          className="p-1 text-[#94a3b8] hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="py-12 text-center text-sm text-[#64748b] dark:text-[#94a3b8]">
                  No completed tasks yet.
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Panel: Task Summary & Command Bar */}
        <aside
          aria-label="Task Summary"
          className="w-full xl:w-80 2xl:w-96 shrink-0 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-5 flex flex-col gap-4 overflow-y-auto"
        >
          <div className="pb-3 border-b border-[#f1f5f9] dark:border-white/[0.06] flex items-center justify-between">
            <h2 className="text-base font-semibold text-[#0f172a] dark:text-[#f8fafc]">
              Task Summary
            </h2>
            {selectedTask && (
              <button
                type="button"
                onClick={(e) => openEditModal(selectedTask, e)}
                className="text-xs font-medium text-[#2563eb] dark:text-[#60a5fa] hover:underline cursor-pointer"
              >
                Edit fields
              </button>
            )}
          </div>

          {/* Active Overview */}
          <div className="space-y-2.5">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#64748b] dark:text-[#94a3b8]">
              Active Overview
            </div>

            {selectedTask ? (
              <div className="p-4 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#2563eb] dark:text-[#60a5fa]">
                  {selectedTask.category || "Operations"}
                </div>
                <div className="text-sm font-semibold text-[#0f172a] dark:text-white">
                  {selectedTask.title}
                </div>
                {selectedTask.description && (
                  <p className="text-xs text-[#64748b] dark:text-[#94a3b8] leading-relaxed">
                    {selectedTask.description}
                  </p>
                )}
                <div className="text-xs text-[#475569] dark:text-[#cbd5e1] space-y-1 pt-1 border-t border-[#e2e8f0] dark:border-white/[0.06]">
                  <div className="flex justify-between">
                    <span>Assignee</span>
                    <span className="font-medium text-[#0f172a] dark:text-white">
                      {selectedTask.assignee || defaultAssignee}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Priority</span>
                    <span className={`font-medium capitalize ${priorityTextColor(selectedTask.priority)}`}>
                      {selectedTask.priority}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Deadline</span>
                    <span>{selectedTask.dueDate || "Not set"}</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-4 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] text-xs text-[#64748b] dark:text-[#94a3b8] flex items-center gap-2">
                <Circle className="w-3.5 h-3.5 shrink-0" />
                <span>No active tasks selected.</span>
              </div>
            )}
          </div>

          {/* Pending Approvals Box */}
          <div className="space-y-2.5">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#64748b] dark:text-[#94a3b8]">
              Pending Approvals
            </div>
            <div className="p-4 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] text-center space-y-2.5">
              <div className="text-sm font-semibold text-[#0f172a] dark:text-white">
                {totalPendingApprovals} Approval{totalPendingApprovals === 1 ? "" : "s"} Pending
              </div>
              {pendingApprovals.length > 0 && onApproveAction ? (
                <button
                  type="button"
                  onClick={() =>
                    onApproveAction(
                      pendingApprovals[0].msg.hitlApproval,
                      pendingApprovals[0].msgIndex
                    )
                  }
                  className="w-full py-2 px-3 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-xs font-medium cursor-pointer"
                >
                  Approve Next Action
                </button>
              ) : externalPendingItems.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setActiveTab("approvals")}
                  className="w-full py-2 px-3 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-xs font-medium cursor-pointer"
                >
                  Review Pending ({externalPendingItems.length})
                </button>
              ) : (
                <div className="text-xs text-[#64748b] dark:text-[#94a3b8]">
                  All queued actions resolved.
                </div>
              )}
            </div>
          </div>

          {/* Conversation / Feedback Feed */}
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

          {/* Quick Task Command Input */}
          {onRunCommand && (
            <form
              onSubmit={handleQuickSubmit}
              className="mt-auto pt-2 flex items-center gap-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.1] bg-[#f8fafc] dark:bg-[#161920] px-3 py-2 focus-within:border-[#2563eb]"
            >
              <input
                type="text"
                aria-label="Task command"
                value={quickCmd}
                onChange={(e) => setQuickCmd(e.target.value)}
                placeholder="Create a task or prioritize..."
                className="flex-1 bg-transparent text-xs text-[#0f172a] dark:text-white placeholder:text-[#94a3b8] focus:outline-none"
              />
              <button
                type="submit"
                disabled={!quickCmd.trim() || chatLoading}
                aria-label="Run task command"
                className="p-1.5 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] disabled:opacity-40 text-white cursor-pointer"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
            </form>
          )}
        </aside>
      </div>

      {/* Add / Edit Task Modal (Full card structure fields) */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingTaskId ? "Edit Task Card" : "Create New Task"}
        maxWidth="md"
      >
        <form onSubmit={handleSaveTask} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="task-category"
                className="block text-xs font-semibold text-[#475569] dark:text-[#94a3b8] mb-1.5"
              >
                Category / Group
              </label>
              <input
                id="task-category"
                type="text"
                value={formCategory}
                onChange={(e) => setFormCategory(e.target.value)}
                placeholder="e.g., Board Prep, Comms, Client"
                className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#161920] text-sm text-[#0f172a] dark:text-white focus:outline-none focus:border-[#2563eb]"
              />
            </div>

            <div>
              <label
                htmlFor="task-status"
                className="block text-xs font-semibold text-[#475569] dark:text-[#94a3b8] mb-1.5"
              >
                Column Status
              </label>
              <select
                id="task-status"
                value={formStatus}
                onChange={(e) =>
                  setFormStatus(e.target.value as "pending" | "in_progress")
                }
                className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#161920] text-sm text-[#0f172a] dark:text-white focus:outline-none focus:border-[#2563eb]"
              >
                <option value="pending">To Do</option>
                <option value="in_progress">In Progress</option>
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="new-task-title"
              className="block text-xs font-semibold text-[#475569] dark:text-[#94a3b8] mb-1.5"
            >
              Task Title
            </label>
            <input
              id="new-task-title"
              type="text"
              required
              value={formTitle}
              onChange={(e) => setFormTitle(e.target.value)}
              placeholder="e.g., Finalize kickoff presentation deck & agenda"
              className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#161920] text-sm text-[#0f172a] dark:text-white focus:outline-none focus:border-[#2563eb]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label
                htmlFor="task-priority"
                className="block text-xs font-semibold text-[#475569] dark:text-[#94a3b8] mb-1.5"
              >
                Priority
              </label>
              <select
                id="task-priority"
                value={formPriority}
                onChange={(e) =>
                  setFormPriority(e.target.value as WorkspaceTask["priority"])
                }
                className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#161920] text-sm text-[#0f172a] dark:text-white focus:outline-none focus:border-[#2563eb]"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="task-assignee"
                className="block text-xs font-semibold text-[#475569] dark:text-[#94a3b8] mb-1.5"
              >
                Assignee
              </label>
              <input
                id="task-assignee"
                type="text"
                value={formAssignee}
                onChange={(e) => setFormAssignee(e.target.value)}
                placeholder="Assignee name"
                className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#161920] text-sm text-[#0f172a] dark:text-white focus:outline-none focus:border-[#2563eb]"
              />
            </div>

            <div>
              <label
                htmlFor="new-task-due"
                className="block text-xs font-semibold text-[#475569] dark:text-[#94a3b8] mb-1.5"
              >
                Deadline
              </label>
              <input
                id="new-task-due"
                type="text"
                value={formDue}
                onChange={(e) => setFormDue(e.target.value)}
                placeholder="Today, 5:00 PM"
                className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#161920] text-sm text-[#0f172a] dark:text-white focus:outline-none focus:border-[#2563eb]"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="new-task-notes"
              className="block text-xs font-semibold text-[#475569] dark:text-[#94a3b8] mb-1.5"
            >
              Notes / Details
            </label>
            <textarea
              id="new-task-notes"
              rows={2}
              value={formNotes}
              onChange={(e) => setFormNotes(e.target.value)}
              placeholder="Optional description or context"
              className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] dark:border-white/[0.12] bg-white dark:bg-[#161920] text-sm text-[#0f172a] dark:text-white focus:outline-none resize-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="px-4 py-2 rounded-lg border border-[#e2e8f0] dark:border-white/[0.12] text-xs font-medium text-[#475569] dark:text-[#cbd5e1] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-xs font-semibold cursor-pointer"
            >
              {editingTaskId ? "Save Changes" : "Save Task"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
