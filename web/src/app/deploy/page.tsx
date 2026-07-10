import type { Metadata } from "next";
import { Rocket } from "lucide-react";

import { DeployLauncher } from "@/components/deploy-launcher";
import { StatusBadge } from "@/components/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { loadAudits, loadFrontendArtifacts, loadPublishedBuildVersions } from "@/lib/control-tower";

export const metadata: Metadata = { title: "Deploy" };
export const dynamic = "force-dynamic";

export default async function DeployPage() {
  const [audits, frontendArtifacts, publishedBuilds] = await Promise.all([
    loadAudits(25),
    loadFrontendArtifacts(),
    loadPublishedBuildVersions(),
  ]);
  const catalogFetchedAt = new Date().toISOString();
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

      <DeployLauncher
        builds={publishedBuilds.builds}
        buildsError={publishedBuilds.error}
        artifacts={frontendArtifacts.artifacts}
        artifactsError={frontendArtifacts.error}
        catalogFetchedLabel={formatDate(catalogFetchedAt)}
      />

      <Card className="border-border/70 bg-card/70">
        <CardHeader>
          <CardTitle>Audit trail</CardTitle>
          <CardDescription>CLI and web mutations recorded in ~/.uct/audit.log</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Action</TableHead><TableHead>Operator</TableHead><TableHead>Source</TableHead><TableHead className="text-right">Result</TableHead></TableRow></TableHeader>
            <TableBody>
              {audits.length ? audits.map((audit) => (
                <TableRow key={`${audit.timestamp}-${audit.action}`}>
                  <TableCell className="font-mono text-xs text-muted-foreground">{formatDate(audit.timestamp)}</TableCell>
                  <TableCell className="capitalize">{audit.action}</TableCell>
                  <TableCell>{audit.user}</TableCell>
                  <TableCell className="max-w-64 truncate font-mono text-xs">{audit.sourceRefLabel ?? audit.gitSha?.slice(0, 7) ?? "—"}</TableCell>
                  <TableCell className="text-right"><StatusBadge ok={audit.ok}>{audit.ok ? "Succeeded" : (audit.failedStage ?? "Failed")}</StatusBadge></TableCell>
                </TableRow>
              )) : <TableRow><TableCell colSpan={5} className="h-24 text-center text-muted-foreground">No audit records yet.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}
