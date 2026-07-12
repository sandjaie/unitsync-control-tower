/**
 * File: web/src/components/overview/overview-auto-refresh.tsx
 * Purpose: Quiet overview auto-refresh that pauses while hidden or an op runs.
 * Consumers: web/src/components/overview/overview-dashboard.tsx
 * Feature: UnitSync control tower overview.
 */

"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

import { shouldPauseOverviewRefresh } from "@/lib/overview-status";

const REFRESH_MS = 60_000;

export function OverviewAutoRefresh() {
  const router = useRouter();
  const refreshing = useRef(false);

  useEffect(() => {
    let cancelled = false;

    async function tick() {
      if (cancelled || refreshing.current || document.hidden) return;
      try {
        const response = await fetch("/api/operations", { cache: "no-store" });
        if (!response.ok) return;
        const body = (await response.json()) as { runs?: { status?: string }[] };
        if (cancelled || shouldPauseOverviewRefresh({ hidden: document.hidden, runs: body.runs ?? [] })) return;
        refreshing.current = true;
        router.refresh();
      } catch {
        // Quiet: next interval retries.
      } finally {
        refreshing.current = false;
      }
    }

    const timer = window.setInterval(() => void tick(), REFRESH_MS);
    const onVisibility = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [router]);

  return null;
}
