/**
 * File: web/src/app/deploy/page.tsx
 * Purpose: Deploy page shell; catalogs lazy-load client-side after paint.
 * Consumers: Next.js App Router
 * Feature: UnitSync control tower deploy catalog lazy load.
 */

import type { Metadata } from "next";
import { Rocket } from "lucide-react";

import { DeployLauncher } from "@/components/deploy-launcher";

export const metadata: Metadata = { title: "Deploy" };
export const dynamic = "force-dynamic";

export default function DeployPage() {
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
    </div>
  );
}
