/**
 * File: web/src/app/health/page.tsx
 * Purpose: Doctor page shell that streams preflight checks to the client checklist.
 * Consumers: Next.js App Router
 * Feature: UnitSync control tower doctor streaming.
 */

import type { Metadata } from "next";

import { DoctorChecklist } from "@/components/doctor-checklist";
import { DOCTOR_CHECK_NAMES } from "../../../../dist/backend/src/commands/doctor.js";
import { resolveEnv } from "../../../../dist/backend/src/config/environments.js";

export const metadata: Metadata = { title: "Doctor" };
export const dynamic = "force-dynamic";

export default function HealthPage() {
  const environment = resolveEnv("staging");
  return <DoctorChecklist checkNames={DOCTOR_CHECK_NAMES} profile={environment.profile} />;
}
