/**
 * File: web/src/app/page.tsx
 * Purpose: Overview route loader for the live control dashboard.
 * Consumers: Next.js App Router
 * Feature: UnitSync control tower overview.
 */

import { OverviewDashboard } from "@/components/overview/overview-dashboard";
import { loadOverview } from "@/lib/control-tower";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  const overview = await loadOverview();
  return <OverviewDashboard {...overview} />;
}
