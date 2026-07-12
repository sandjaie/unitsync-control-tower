/**
 * File: web/src/components/history-tabs.tsx
 * Purpose: Switch between web build runs and durable deployment audits.
 * Consumers: web/src/app/history/page.tsx
 * Feature: UnitSync control tower history page.
 */
"use client";

import { BuildHistory } from "@/components/build-history";
import { DeployHistory } from "@/components/deploy-history";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { AuditRecord } from "../../../dist/backend/src/audit.js";

export function HistoryTabs({
  audits,
  sinceDays,
}: {
  readonly audits: readonly AuditRecord[];
  readonly sinceDays: number;
}) {
  return (
    <Tabs defaultValue="build">
      <TabsList aria-label="History type">
        <TabsTrigger value="build">Build history</TabsTrigger>
        <TabsTrigger value="deploy">Deploy history</TabsTrigger>
      </TabsList>
      <TabsContent value="build">
        <BuildHistory />
      </TabsContent>
      <TabsContent value="deploy">
        <DeployHistory audits={audits} sinceDays={sinceDays} />
      </TabsContent>
    </Tabs>
  );
}
