"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  Boxes,
  Hammer,
  HeartPulse,
  LayoutDashboard,
  Menu,
  RadioTower,
  Rocket,
  ScrollText,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

const navigation = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/health", label: "Doctor", icon: HeartPulse },
  { href: "/build", label: "Build", icon: Hammer },
  { href: "/deploy", label: "Deploy", icon: Rocket },
  { href: "/logs", label: "Logs", icon: ScrollText },
  { href: "/resources", label: "Resources", icon: Boxes },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  return (
    <div className="min-h-screen bg-background text-foreground">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-border/70 bg-sidebar/95 backdrop-blur lg:block">
        <Sidebar pathname={pathname} />
      </aside>

      <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-border/70 bg-background/90 px-4 backdrop-blur lg:ml-64 lg:px-8">
        <div className="flex items-center gap-3">
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="outline" size="icon" className="lg:hidden" aria-label="Open navigation">
                <Menu className="size-4" />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-72 p-0">
              <SheetHeader className="sr-only">
                <SheetTitle>Control Tower navigation</SheetTitle>
              </SheetHeader>
              <Sidebar pathname={pathname} />
            </SheetContent>
          </Sheet>
          <div>
            <p className="text-xs text-muted-foreground">Environment</p>
            <div className="flex items-center gap-2 text-sm font-medium">
              Staging <span className="size-1.5 rounded-full bg-emerald-400" />
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="hidden border-emerald-500/25 bg-emerald-500/8 text-emerald-300 sm:inline-flex">
            <Activity className="size-3" /> ap-south-1
          </Badge>
          <Badge variant="secondary" className="font-mono text-[10px]">uct v0.4.0</Badge>
        </div>
      </header>

      <main className="min-h-[calc(100vh-4rem)] lg:ml-64">
        <div className="mx-auto w-full max-w-[1600px] p-4 sm:p-6 lg:p-8">{children}</div>
      </main>
    </div>
  );
}

function Sidebar({ pathname }: { pathname: string }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-20 items-center gap-3 px-5">
        <div className="grid size-10 place-items-center rounded-xl border border-emerald-500/25 bg-emerald-500/10">
          <RadioTower className="size-5 text-emerald-400" />
        </div>
        <div>
          <p className="font-semibold tracking-tight">UnitSync</p>
          <p className="text-xs text-muted-foreground">Control Tower</p>
        </div>
      </div>
      <Separator />
      <nav className="flex-1 space-y-1 p-3" aria-label="Primary navigation">
        <p className="px-3 pb-2 pt-3 text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
          Operations
        </p>
        {navigation.map((item) => {
          const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                "flex items-center gap-3 rounded-md px-3 py-2.5 text-sm transition-colors",
                active
                  ? "bg-sidebar-accent text-sidebar-accent-foreground shadow-[inset_2px_0_0_theme(colors.emerald.400)]"
                  : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
              )}
            >
              <item.icon className={cn("size-4", active && "text-emerald-400")} />
              {item.label}
            </Link>
          );
        })}
      </nav>
      <div className="p-4">
        <div className="rounded-lg border border-border/70 bg-background/30 p-3">
          <div className="mb-2 flex items-center gap-2 text-xs font-medium">
            <span className="size-2 rounded-full bg-emerald-400 shadow-[0_0_10px_theme(colors.emerald.400)]" />
            Operator console
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Uses the same account guard, AWS wrappers, and audit trail as the CLI.
          </p>
        </div>
      </div>
    </div>
  );
}
