/**
 * File: web/src/hooks/use-deploy-catalog.ts
 * Purpose: Client hook for loading and refreshing the live deploy catalog.
 * Consumers: web/src/components/deploy-launcher.tsx
 * Feature: UnitSync control tower deploy catalog lazy load.
 */

"use client";

import { useEffect, useRef, useState } from "react";

import type { DeployCatalogResponse, PublishedBuild } from "@/lib/deploy-catalog";
import type { FrontendArtifactOption } from "@/lib/control-tower";

export function useDeployCatalog() {
  const [loading, setLoading] = useState(true);
  const [builds, setBuilds] = useState<PublishedBuild[]>([]);
  const [buildsError, setBuildsError] = useState<string | null>(null);
  const [artifacts, setArtifacts] = useState<FrontendArtifactOption[]>([]);
  const [artifactsError, setArtifactsError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const refreshAbort = useRef<AbortController | null>(null);

  async function fetchCatalog(controller: AbortController): Promise<DeployCatalogResponse> {
    const response = await fetch("/api/deploy-catalog", { cache: "no-store", signal: controller.signal });
    const body = (await response.json()) as DeployCatalogResponse & { error?: string };
    if (!response.ok) throw new Error(body.error ?? "Deploy catalog is unavailable.");
    return body;
  }

  function applyCatalog(body: DeployCatalogResponse) {
    setBuilds(body.builds);
    setBuildsError(body.buildsError);
    setArtifacts(body.artifacts);
    setArtifactsError(body.artifactsError);
    setFetchedAt(body.fetchedAt);
  }

  function applyCatalogError(error: unknown, controller: AbortController) {
    if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
    const message = error instanceof Error ? error.message : String(error);
    setBuildsError(message);
    setArtifactsError(message);
  }

  async function refreshCatalog() {
    refreshAbort.current?.abort();
    const controller = new AbortController();
    refreshAbort.current = controller;
    setLoading(true);
    setBuildsError(null);
    setArtifactsError(null);
    try {
      const body = await fetchCatalog(controller);
      if (controller.signal.aborted) return;
      applyCatalog(body);
    } catch (error) {
      applyCatalogError(error, controller);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    refreshAbort.current = controller;
    void fetchCatalog(controller)
      .then((body) => {
        if (!controller.signal.aborted) applyCatalog(body);
      })
      .catch((error: unknown) => applyCatalogError(error, controller))
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      refreshAbort.current?.abort();
    };
  }, []);

  return {
    artifacts,
    artifactsError,
    builds,
    buildsError,
    fetchedAt,
    loading,
    refreshCatalog,
  };
}
