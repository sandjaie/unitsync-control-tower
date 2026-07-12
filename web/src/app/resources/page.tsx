import type { Metadata } from "next";
import { Boxes, LockKeyhole } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadResourceGroups } from "@/lib/control-tower";

export const metadata: Metadata = { title: "Resources" };

export default function ResourcesPage() {
  const groups = loadResourceGroups();
  return (
    <div className="space-y-6">
      <div>
        <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-[0.18em] text-emerald-400">
          <Boxes className="size-3.5" /> Environment registry
        </div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Resources</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Read-only identifiers from src/config/environments.ts—the repository&apos;s single source of truth.
        </p>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        {groups.map((group) => (
          <Card key={group.label} className="border-border/70 bg-card/70">
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle>{group.label}</CardTitle>
                  <CardDescription>Committed staging configuration</CardDescription>
                </div>
                <Badge variant="secondary">Read only</Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-2">
              {group.items.map(([label, value]) => (
                <div key={label} className="grid gap-1 rounded-md border border-border/60 bg-background/30 p-3 sm:grid-cols-[9rem_1fr] sm:items-center">
                  <p className="text-xs text-muted-foreground">{label}</p>
                  <p className="break-all font-mono text-xs text-foreground sm:text-right">{value}</p>
                </div>
              ))}
            </CardContent>
          </Card>
        ))}
      </div>
      <div className="flex items-start gap-3 rounded-lg border border-border/60 bg-card/50 p-4 text-sm text-muted-foreground">
        <LockKeyhole className="mt-0.5 size-4 shrink-0 text-emerald-400" />
        Secret values are never requested or rendered. Only committed resource identifiers and reachability checks appear here.
      </div>
    </div>
  );
}
