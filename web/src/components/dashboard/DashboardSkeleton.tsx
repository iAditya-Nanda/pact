"use client";

import React from "react";

export const DashboardSkeleton: React.FC = () => {
  return (
    <div className="h-screen max-h-screen flex flex-col overflow-hidden bg-[#f4f7fb] dark:bg-[#0c0d10] text-[#0f172a] dark:text-[#e2e8f0] transition-colors">
      {/* 1. Top Calm Command Center Header Skeleton */}
      <header className="h-16 border-b border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] flex items-center shrink-0">
        {/* Top-left brand aligned over sidebar */}
        <div className="w-64 shrink-0 h-full px-5 border-r border-[#e2e8f0] dark:border-white/[0.08] flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-[#e2e8f0] dark:bg-white/[0.08] animate-pulse shrink-0" />
          <div className="space-y-1.5 min-w-0 flex-1">
            <div className="h-3.5 w-14 rounded bg-[#e2e8f0] dark:bg-white/[0.08] animate-pulse" />
            <div className="h-2.5 w-28 rounded bg-[#f1f5f9] dark:bg-white/[0.05] animate-pulse" />
          </div>
        </div>

        {/* Search + Right Controls */}
        <div className="flex-1 px-7 flex items-center justify-between gap-4 min-w-0">
          <div className="h-10 w-full max-w-lg rounded-xl bg-[#f1f5f9] dark:bg-white/[0.06] animate-pulse" />

          <div className="flex items-center gap-3 shrink-0">
            <div className="hidden md:block h-4 w-28 rounded bg-[#f1f5f9] dark:bg-white/[0.06] animate-pulse" />
            <div className="w-9 h-9 rounded-xl bg-[#f1f5f9] dark:bg-white/[0.06] animate-pulse" />
            <div className="w-9 h-9 rounded-xl bg-[#f1f5f9] dark:bg-white/[0.06] animate-pulse" />
            <div className="w-9 h-9 rounded-xl bg-[#f1f5f9] dark:bg-white/[0.06] animate-pulse" />
            <div className="hidden sm:flex items-center gap-2.5 pl-3 border-l border-[#e2e8f0] dark:border-white/[0.08]">
              <div className="w-8 h-8 rounded-full bg-[#e2e8f0] dark:bg-white/[0.08] animate-pulse" />
              <div className="space-y-1 hidden md:block">
                <div className="h-3 w-20 rounded bg-[#e2e8f0] dark:bg-white/[0.08] animate-pulse" />
                <div className="h-2.5 w-28 rounded bg-[#f1f5f9] dark:bg-white/[0.05] animate-pulse" />
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* 2. Body: Left Sidebar + Main Workspace Canvas */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Navigation Sidebar */}
        <aside className="hidden md:flex w-64 shrink-0 border-r border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] flex-col py-5 px-4 gap-2">
          {["w-16", "w-20", "w-14", "w-24", "w-28", "w-24"].map((width, idx) => (
            <div
              key={idx}
              className={`h-10 px-3.5 rounded-xl flex items-center justify-between ${
                idx === 3
                  ? "bg-[#eff6ff] dark:bg-[#1e293b]/70"
                  : ""
              }`}
            >
              <div className="flex items-center gap-3">
                <div className="w-4.5 h-4.5 rounded bg-[#e2e8f0] dark:bg-white/[0.08] animate-pulse" />
                <div className={`h-3.5 ${width} rounded bg-[#e2e8f0] dark:bg-white/[0.08] animate-pulse`} />
              </div>
              {idx < 3 && (
                <div className="h-3 w-5 rounded bg-[#f1f5f9] dark:bg-white/[0.06] animate-pulse" />
              )}
            </div>
          ))}
        </aside>

        {/* Main Workspace Canvas (Matches PactHubView layout) */}
        <main className="flex-1 min-w-0 overflow-hidden px-7 lg:px-10 py-7 space-y-6">
          {/* Greeting Row */}
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-2">
              <div className="h-8 w-64 rounded-lg bg-[#e2e8f0] dark:bg-white/[0.08] animate-pulse" />
              <div className="h-4 w-48 rounded bg-[#e2e8f0]/70 dark:bg-white/[0.05] animate-pulse" />
            </div>
            <div className="h-9 w-24 rounded-xl bg-white dark:bg-[#12151c] border border-[#e2e8f0] dark:border-white/[0.08] animate-pulse" />
          </div>

          {/* Unified 4-Column Telemetry Strip */}
          <div className="rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#f1f5f9] dark:divide-white/[0.06]">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div key={idx} className="px-5 py-4 flex items-center justify-between gap-3">
                <div className="space-y-2">
                  <div className="h-3 w-24 rounded bg-[#f1f5f9] dark:bg-white/[0.06] animate-pulse" />
                  <div className="h-5 w-20 rounded bg-[#e2e8f0] dark:bg-white/[0.08] animate-pulse" />
                </div>
                <div className="w-4 h-4 rounded bg-[#f1f5f9] dark:bg-white/[0.06] animate-pulse shrink-0" />
              </div>
            ))}
          </div>

          {/* Proactive Banner Row */}
          <div className="h-12 px-5 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] flex items-center justify-between">
            <div className="h-3.5 w-72 rounded bg-[#f1f5f9] dark:bg-white/[0.06] animate-pulse" />
            <div className="h-3.5 w-32 rounded bg-[#e2e8f0] dark:bg-white/[0.08] animate-pulse" />
          </div>

          {/* PACT Hub Command Card */}
          <div className="rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-6 lg:p-7 space-y-5">
            <div className="flex items-center gap-3">
              <div className="h-4 w-24 rounded bg-[#e2e8f0] dark:bg-white/[0.08] animate-pulse" />
              <div className="hidden sm:block h-3 w-64 rounded bg-[#f1f5f9] dark:bg-white/[0.05] animate-pulse" />
            </div>
            <div className="h-12 rounded-xl border border-[#e2e8f0] dark:border-white/[0.08] bg-[#f8fafc] dark:bg-[#161920] animate-pulse" />
            <div className="flex items-center gap-6">
              <div className="h-3 w-36 rounded bg-[#f1f5f9] dark:bg-white/[0.05] animate-pulse" />
              <div className="h-3 w-32 rounded bg-[#f1f5f9] dark:bg-white/[0.05] animate-pulse" />
              <div className="h-3 w-32 rounded bg-[#f1f5f9] dark:bg-white/[0.05] animate-pulse" />
            </div>
          </div>

          {/* Bottom 2-Column Split: Inbox & Tasks | Daily Agenda Timeline */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-6 space-y-4">
              <div className="flex items-center justify-between">
                <div className="h-4 w-24 rounded bg-[#e2e8f0] dark:bg-white/[0.08] animate-pulse" />
                <div className="h-3.5 w-16 rounded bg-[#f1f5f9] dark:bg-white/[0.06] animate-pulse" />
              </div>
              {Array.from({ length: 3 }).map((_, idx) => (
                <div key={idx} className="pl-3 border-l-2 border-[#e2e8f0] dark:border-white/[0.1] space-y-2 py-1">
                  <div className="h-3.5 w-3/4 rounded bg-[#e2e8f0] dark:bg-white/[0.08] animate-pulse" />
                  <div className="h-3 w-1/2 rounded bg-[#f1f5f9] dark:bg-white/[0.05] animate-pulse" />
                </div>
              ))}
            </div>

            <div className="lg:col-span-6 rounded-2xl border border-[#e2e8f0] dark:border-white/[0.08] bg-white dark:bg-[#12151c] p-6 space-y-4">
              <div className="flex items-center justify-between">
                <div className="h-4 w-36 rounded bg-[#e2e8f0] dark:bg-white/[0.08] animate-pulse" />
                <div className="h-3.5 w-20 rounded bg-[#f1f5f9] dark:bg-white/[0.06] animate-pulse" />
              </div>
              {Array.from({ length: 4 }).map((_, idx) => (
                <div key={idx} className="flex items-center gap-4">
                  <div className="h-3 w-12 rounded bg-[#f1f5f9] dark:bg-white/[0.05] animate-pulse shrink-0" />
                  <div className="h-8 flex-1 rounded-xl bg-[#f8fafc] dark:bg-[#161920] border border-[#e2e8f0]/70 dark:border-white/[0.06] animate-pulse" />
                </div>
              ))}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
};
