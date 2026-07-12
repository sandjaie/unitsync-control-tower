/**
 * File: web/src/components/copy-value.tsx
 * Purpose: Truncated identifier display with click-to-copy of the full value.
 * Consumers: web/src/components/overview/ecs-fact.tsx, web/src/components/overview/overview-ecs-runtime.tsx, web/src/components/overview/overview-frontends.tsx
 * Feature: UnitSync control tower web console.
 */

"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function CopyValue({
  value,
  display,
  className,
  mono = true,
}: {
  readonly value: string;
  readonly display?: string;
  readonly className?: string;
  readonly mono?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<number | null>(null);
  const shown = display ?? value;

  useEffect(() => {
    return () => {
      if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    };
  }, []);

  return (
    <span className={cn("inline-flex min-w-0 max-w-full items-center gap-1", className)}>
      <span className={cn("min-w-0 truncate", mono && "font-mono")} title={value}>
        {shown}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="size-6 shrink-0 text-muted-foreground"
        aria-label={copied ? "Copied" : `Copy ${value}`}
        onClick={async (event) => {
          event.preventDefault();
          event.stopPropagation();
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
            timeoutRef.current = window.setTimeout(() => setCopied(false), 1500);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? <Check className="size-3 text-emerald-400" /> : <Copy className="size-3" />}
      </Button>
    </span>
  );
}
