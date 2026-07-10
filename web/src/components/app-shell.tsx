"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  CloudUpload,
  FileText,
  GalleryVerticalEnd,
  HeartPulse,
  History,
  LayoutGrid,
  Package,
  Server,
  type LucideIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { ThemeToggle } from "@/components/theme-toggle";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar";

type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
};

const navGroups: { title: string; items: NavItem[] }[] = [
  {
    title: "Operations",
    items: [
      { href: "/", label: "Overview", icon: LayoutGrid },
      { href: "/health", label: "Doctor", icon: HeartPulse },
      { href: "/logs", label: "Logs", icon: FileText },
    ],
  },
  {
    title: "Delivery",
    items: [
      { href: "/build", label: "Build", icon: Package },
      { href: "/deploy", label: "Deploy", icon: CloudUpload },
      { href: "/history", label: "History", icon: History },
      { href: "/resources", label: "Resources", icon: Server },
    ],
  },
];

function isActivePath(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname.startsWith(href);
}

export function AppShell({
  children,
  region,
  version,
}: {
  children: React.ReactNode;
  region: string;
  version: string;
}) {
  const pathname = usePathname();

  return (
    <SidebarProvider>
      <AppSidebar pathname={pathname} />
      <SidebarInset>
        <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b px-4">
          <div className="flex items-center gap-2">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-auto" />
            <div>
              <p className="text-xs text-muted-foreground">Environment</p>
              <div className="flex items-center gap-2 text-sm font-medium">
                Staging
                <span className="size-1.5 rounded-full bg-primary" />
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <ThemeToggle />
            <Badge variant="outline" className="hidden sm:inline-flex">
              <Activity data-icon="inline-start" />
              {region}
            </Badge>
            <Badge variant="secondary" className="font-mono text-[10px]">
              uct v{version}
            </Badge>
          </div>
        </header>
        <div className="mx-auto w-full max-w-[1600px] flex-1 p-4 sm:p-6 lg:p-8">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}

function AppSidebar({ pathname }: { pathname: string }) {
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link href="/">
                <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                  <GalleryVerticalEnd className="size-4" />
                </div>
                <div className="flex flex-col gap-0.5 leading-none">
                  <span className="font-medium">UnitSync</span>
                  <span className="text-xs text-muted-foreground">Control Tower</span>
                </div>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {navGroups.map((group) => (
          <SidebarGroup key={group.title}>
            <SidebarGroupLabel>{group.title}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.items.map((item) => {
                  const active = isActivePath(pathname, item.href);
                  return (
                    <SidebarMenuItem key={item.href}>
                      <SidebarMenuButton
                        asChild
                        isActive={active}
                        tooltip={item.label}
                      >
                        <Link href={item.href}>
                          <item.icon
                            className={active ? "text-sidebar-primary" : undefined}
                          />
                          <span>{item.label}</span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter>
        <div className="flex flex-col gap-1 px-2 py-1.5 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
          <span className="font-medium text-sidebar-foreground">Operator console</span>
          <span>Same account guard and audit trail as the CLI.</span>
        </div>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
