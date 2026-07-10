import type { Metadata } from "next";
import { Rocket } from "lucide-react";

import { DeployLauncher } from "@/components/deploy-launcher";
import { StatusBadge } from "@/components/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { auditView } from "@/lib/audit-view";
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
        <CardHeader className="border-b border-border/60">
          <CardTitle>Deployment history</CardTitle>
          <CardDescription>One row per completed CLI or web mutation, with the selected release and final outcome.</CardDescription>
        </CardHeader>
        <CardContent className="pt-2">
          <Table>
            <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Deployment</TableHead><TableHead>What happened</TableHead><TableHead className="text-right">Result</TableHead></TableRow></TableHeader>
            <TableBody>
              {audits.length ? audits.map((audit) => {
                const view = auditView(audit);
                return (
                  <TableRow key={`${audit.timestamp}-${audit.action}-${audit.artifact ?? audit.gitSha ?? "record"}`}>
                    <TableCell className="min-w-40 font-mono text-xs text-muted-foreground">
                      <time dateTime={audit.timestamp}>
                        <span className="block text-foreground/80">{formatDate(audit.timestamp)}</span>
                        <span>{formatTime(audit.timestamp)} · {audit.user}</span>
                      </time>
                    </TableCell>
                    <TableCell className="min-w-48">
                      <p className="font-medium">{view.title}</p>
                      <p className="mt-0.5 font-mono text-xs text-muted-foreground">{view.version ?? "No release identity recorded"}</p>
                    </TableCell>
                    <TableCell className="min-w-64 whitespace-normal py-3">
                      <p className="text-sm leading-5">{view.summary}</p>
                      {view.facts.length ? (
                        <details className="mt-1.5 text-xs text-muted-foreground">
                          <summary className="cursor-pointer select-none hover:text-foreground">Technical details</summary>
                          <dl className="mt-2 grid gap-x-4 gap-y-1 border-l border-border pl-3 sm:grid-cols-[auto_1fr]">
                            {view.facts.map((fact) => (
                              <div key={fact.label} className="contents">
                                <dt>{fact.label}</dt>
                                <dd className="break-all font-mono text-foreground/80">{fact.value}</dd>
                              </div>
                            ))}
                          </dl>
                        </details>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right align-top py-3"><StatusBadge ok={audit.ok}>{view.result}</StatusBadge></TableCell>
                  </TableRow>
                );
              }) : <TableRow><TableCell colSpan={4} className="h-24 text-center text-muted-foreground">No deployment history yet.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date(value));
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat("en", { timeStyle: "medium" }).format(new Date(value));
}
