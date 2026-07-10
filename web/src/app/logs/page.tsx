import type { Metadata } from "next";
import { ScrollText, TriangleAlert } from "lucide-react";

import { RefreshButton } from "@/components/refresh-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadRecentLogs } from "@/lib/control-tower";

export const metadata: Metadata = { title: "Logs" };
export const dynamic = "force-dynamic";

export default async function LogsPage() {
  const { lines, error } = await loadRecentLogs();
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-[0.18em] text-emerald-400">
            <ScrollText className="size-3.5" /> CloudWatch
          </div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Backend logs</h1>
          <p className="mt-1 text-sm text-muted-foreground">Chronological events from the last 30 minutes.</p>
        </div>
        <RefreshButton />
      </div>
      {error ? (
        <Alert variant="destructive"><TriangleAlert className="size-4" /><AlertTitle>Logs unavailable</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>
      ) : null}
      <Card className="min-w-0 border-border/70 bg-card/70">
        <CardHeader>
          <CardTitle>Live service window</CardTitle>
          <CardDescription>{lines.length} events returned</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="h-[65vh] overflow-auto rounded-lg border border-border/60 bg-black/45 p-4">
            {lines.length ? lines.map((line, index) => (
              <div key={`${line.timestamp}-${index}`} className="grid gap-1 border-b border-white/5 py-2 font-mono text-xs last:border-0 md:grid-cols-[9rem_1fr]">
                <span className="text-zinc-500">{formatTimestamp(line.timestamp)}</span>
                <span className="break-all whitespace-pre-wrap text-zinc-300">{line.message}</span>
              </div>
            )) : <p className="font-mono text-xs text-zinc-500">No log events in this window.</p>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function formatTimestamp(value: number) {
  return new Date(value).toISOString().replace("T", " ").slice(0, 19);
}
