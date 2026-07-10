"use client";

import { useEffect, useMemo, useState } from "react";
import { GitBranch, RefreshCw, Tag } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { OperationSource } from "@/lib/operation-runs";

interface SourceCatalog {
  readonly branches: readonly { readonly name: string; readonly sha: string }[];
  readonly releaseTags: readonly { readonly name: string; readonly sha: string }[];
  readonly fetchedAt: string;
}

export function SourceRefPicker({
  value,
  onChange,
}: {
  value: OperationSource;
  onChange: (source: OperationSource) => void;
}) {
  const [catalog, setCatalog] = useState<SourceCatalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const selectedKey = sourceKey(value);
  const branches = useMemo(() => catalog?.branches.filter((branch) => branch.name !== "develop") ?? [], [catalog]);

  useEffect(() => {
    void refresh();
  }, []);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/sources", { cache: "no-store" });
      const body = (await response.json()) as SourceCatalog & { error?: string };
      if (!response.ok) throw new Error(body.error ?? "UnitSync refs are unavailable.");
      setCatalog(body);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
    }
  }

  function select(key: string) {
    if (key === "develop") return onChange({ kind: "develop" });
    const [kind, value] = key.split(":", 2);
    if (!value) return;
    if (kind === "branch") return onChange({ kind: "branch", name: value });
    if (kind === "release") onChange({ kind: "release", tag: value });
  }

  return (
    <Card className="border-border/70 bg-card/70">
      <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <CardTitle>UnitSync source</CardTitle>
          <CardDescription>Live branches and release tags fetched from GitHub. The selected ref is resolved again before building.</CardDescription>
        </div>
        <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={loading}>
          <RefreshCw data-icon="inline-start" className={loading ? "animate-spin" : undefined} />
          Refresh refs
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>GitHub refs unavailable</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <Select value={selectedKey} onValueChange={select} disabled={loading || Boolean(error)}>
          <SelectTrigger className="w-full font-mono">
            <SelectValue placeholder={loading ? "Loading UnitSync refs…" : "Choose a ref"} />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>Default branch</SelectLabel>
              <SelectItem value="develop">
                <GitBranch className="size-3.5" /> develop
              </SelectItem>
            </SelectGroup>
            <SelectGroup>
              <SelectLabel>Branches</SelectLabel>
              {branches.map((branch) => (
                <SelectItem key={branch.name} value={`branch:${branch.name}`}>
                  <GitBranch className="size-3.5" /> {branch.name} <span className="font-mono text-xs text-muted-foreground">{branch.sha.slice(0, 7)}</span>
                </SelectItem>
              ))}
            </SelectGroup>
            <SelectGroup>
              <SelectLabel>Release tags</SelectLabel>
              {(catalog?.releaseTags ?? []).map((tag) => (
                <SelectItem key={tag.name} value={`release:${tag.name}`}>
                  <Tag className="size-3.5" /> {tag.name} <span className="font-mono text-xs text-muted-foreground">{tag.sha.slice(0, 7)}</span>
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        {catalog ? <p className="font-mono text-xs text-muted-foreground">Fetched {new Date(catalog.fetchedAt).toLocaleTimeString()}</p> : null}
      </CardContent>
    </Card>
  );
}

function sourceKey(source: OperationSource): string {
  switch (source.kind) {
    case "develop": return "develop";
    case "branch": return `branch:${source.name}`;
    case "release": return `release:${source.tag}`;
    case "develop-commit": return `branch:${source.sha}`;
    case "custom": return `branch:${source.value}`;
  }
  throw new Error("Unsupported UnitSync source.");
}
