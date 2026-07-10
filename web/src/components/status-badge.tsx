import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export function StatusBadge({
  ok,
  children,
  className,
}: {
  ok: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Badge
      variant="outline"
      className={cn(
        "gap-1.5 font-normal",
        ok
          ? "border-emerald-500/25 bg-emerald-500/8 text-emerald-300"
          : "border-amber-500/25 bg-amber-500/8 text-amber-300",
        className,
      )}
    >
      <span className={cn("size-1.5 rounded-full", ok ? "bg-emerald-400" : "bg-amber-400")} />
      {children}
    </Badge>
  );
}
