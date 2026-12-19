"use client";

import { useEffect, useRef } from "react";

export interface PactServerEvent {
  event: string;
  data: unknown;
}

interface UsePactEventsOptions {
  getAuthHeaders: () => Promise<Record<string, string>>;
  onEvent: (evt: PactServerEvent) => void;
  enabled?: boolean;
}

/**
 * Authenticated SSE subscriber backed by fetch() + ReadableStream so Firebase
 * Bearer tokens can be forwarded securely through /api/events with auto-reconnect.
 */
export function usePactEvents({
  getAuthHeaders,
  onEvent,
  enabled = true,
}: UsePactEventsOptions): void {
  const onEventRef = useRef(onEvent);
  const getAuthRef = useRef(getAuthHeaders);

  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    getAuthRef.current = getAuthHeaders;
  }, [getAuthHeaders]);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let activeController: AbortController | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let backoffMs = 1500;

    const connect = async () => {
      if (cancelled) return;
      activeController = new AbortController();

      try {
        const headers = await getAuthRef.current();
        if (cancelled) return;

        const res = await fetch("/api/events", {
          method: "GET",
          headers: { ...headers, Accept: "text/event-stream" },
          signal: activeController.signal,
          cache: "no-store",
        });

        if (!res.ok || !res.body) {
          throw new Error(`SSE status ${res.status}`);
        }

        backoffMs = 1500;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!cancelled) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() || "";

          for (const block of blocks) {
            if (!block.trim()) continue;
            let eventName = "message";
            const dataLines: string[] = [];

            for (const line of block.split(/\r?\n/)) {
              if (line.startsWith("event:")) {
                eventName = line.slice(6).trim();
              } else if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trim());
              }
            }

            if (eventName === "ping" || dataLines.length === 0) continue;
            const rawData = dataLines.join("\n");
            let parsed: unknown = rawData;
            try {
              parsed = JSON.parse(rawData);
            } catch {
              // Keep raw string
            }
            onEventRef.current({ event: eventName, data: parsed });
          }
        }
      } catch {
        // Reconnect silently on transient disconnects unless unmounted
      }

      if (!cancelled) {
        reconnectTimer = setTimeout(() => {
          backoffMs = Math.min(15000, Math.round(backoffMs * 1.6));
          void connect();
        }, backoffMs);
      }
    };

    void connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      activeController?.abort();
    };
  }, [enabled]);
}
