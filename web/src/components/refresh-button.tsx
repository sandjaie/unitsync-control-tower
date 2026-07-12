"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";

export function RefreshButton({ onClick }: { onClick?: () => void } = {}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() => {
        if (onClick) {
          onClick();
          return;
        }
        startTransition(() => router.refresh());
      }}
    >
      <RefreshCw className={pending ? "animate-spin" : ""} />
      {pending ? "Refreshing" : "Refresh"}
    </Button>
  );
}
