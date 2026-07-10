/**
 * File: web/src/app/api/doctor/route.ts
 * Purpose: Same-origin NDJSON stream of Doctor preflight checks.
 * Consumers: web/src/components/doctor-checklist.tsx
 * Feature: UnitSync control tower doctor streaming.
 */

import { makeClients } from "../../../../../dist/backend/src/aws/clients.js";
import { streamDoctorChecks } from "../../../../../dist/backend/src/commands/doctor.js";
import { resolveEnv } from "../../../../../dist/backend/src/config/environments.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const env = resolveEnv("staging");
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (value: unknown) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
      };
      try {
        const clients = makeClients(env);
        for await (const event of streamDoctorChecks(clients, env)) {
          if (request.signal.aborted) break;
          write(event);
        }
      } catch (error) {
        write({
          type: "done",
          ok: false,
          env: env.key,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        controller.close();
      }
    },
    cancel() {
      // Client disconnected; generator stops on next aborted check via signal in loop.
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
