/**
 * File: web/src/app/layout.tsx
 * Purpose: Root layout for the Control Tower console with env chrome from config.
 * Consumers: Next.js App Router
 * Feature: UnitSync control tower web console.
 */

import type { Metadata } from "next";
import { Geist_Mono, Inter } from "next/font/google";

import { AppShell } from "@/components/app-shell";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { loadShellChrome } from "@/lib/control-tower";

import "./globals.css";
import { cn } from "@/lib/utils";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-sans",
});

const geistMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
});

export const metadata: Metadata = {
  title: {
    default: "UnitSync Control Tower",
    template: "%s · UnitSync Control Tower",
  },
  description: "Operator console for building, deploying, and operating UnitSync on AWS.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const chrome = loadShellChrome();

  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={cn("h-full", "font-sans", inter.variable, geistMono.variable)}
    >
      <body className="min-h-full antialiased">
        <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false} disableTransitionOnChange>
          <TooltipProvider>
            <AppShell region={chrome.region} version={chrome.version}>{children}</AppShell>
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
