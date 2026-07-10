/**
 * File: web/src/app/deploy/page.tsx
 * Purpose: Deploy page shell; catalogs lazy-load client-side after paint.
 * Consumers: Next.js App Router
 * Feature: UnitSync control tower deploy catalog lazy load.
 */

import type { Metadata } from "next";
import { Rocket } from "lucide-react";

import { DeployHistory } from "@/components/deploy-history";
import { DeployLauncher } from "@/components/deploy-launcher";
import { DEPLOY_HISTORY_MAX_ROWS, DEPLOY_HISTORY_SINCE_DAYS } from "@/lib/audit-records";
import { loadAudits } from "@/lib/control-tower";

export const metadata: Metadata = { title: "Deploy" };
export const dynamic = "force-dynamic";

export default async function DeployPage() {
  const audits = await loadAudits({
    sinceDays: DEPLOY_HISTORY_SINCE_DAYS,
    limit: DEPLOY_HISTORY_MAX_ROWS,
  });
  return (
    <div className="flex flex-col gap-6">
      <div>
        <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-[0.18em] text-primary">
          <Rocket className="size-3.5" /> Published build → live service
        </div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Deploy</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Search the live ECR and S3 catalogs, then deploy an already-published release. Deploy never rebuilds UnitSync source.
        </p>
      </div>

      <DeployLauncher />
      <DeployHistory audits={audits} sinceDays={DEPLOY_HISTORY_SINCE_DAYS} />
    </div>
  );
}
