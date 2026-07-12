import type { Metadata } from "next";
import { Hammer } from "lucide-react";

import { BuildLauncher } from "@/components/build-launcher";

export const metadata: Metadata = { title: "Build" };
export const dynamic = "force-dynamic";

export default function BuildPage() {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-[0.18em] text-primary">
          <Hammer className="size-3.5" /> Source → versioned artifacts
        </div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Build</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Select a live UnitSync branch or release tag, then publish a canonical build version. Building does not deploy anything.
        </p>
      </div>
      <BuildLauncher />
    </div>
  );
}
