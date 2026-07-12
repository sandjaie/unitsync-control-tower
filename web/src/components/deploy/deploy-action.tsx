/**
 * File: web/src/components/deploy/deploy-action.tsx
 * Purpose: Shared typed-confirmation card for deploy maintenance actions.
 * Consumers: web/src/components/deploy/backend-maintenance-card.tsx
 * Feature: UnitSync control tower deploy catalog lazy load.
 */

import type { LucideIcon } from "lucide-react";

import { OperationConfirm } from "@/components/operation-confirm";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export function DeployAction({
  title,
  description,
  icon: Icon,
  disabled,
  destructive = false,
  onLaunch,
}: {
  title: string;
  description: string;
  icon: LucideIcon;
  disabled: boolean;
  destructive?: boolean;
  onLaunch: (confirmation: string) => Promise<void>;
}) {
  return (
    <Card size="sm" className="border-border/60 bg-background/30">
      <CardHeader>
        <Icon className="size-5 text-primary" />
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <OperationConfirm title={title} description={description} label={title} destructive={destructive} disabled={disabled} onLaunch={onLaunch} />
      </CardContent>
    </Card>
  );
}
