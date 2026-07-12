/**
 * File: web/src/app/api/doctor/route.ts
 * Purpose: Same-origin NDJSON stream of Doctor preflight checks.
 * Consumers: web/src/components/doctor-checklist.tsx
 * Feature: UnitSync control tower doctor streaming.
 */

import { makeClients } from "../../../../../dist/backend/src/aws/clients.js";
import { streamDoctorChecks, type DoctorStreamEvent } from "../../../../../dist/backend/src/commands/doctor.js";
import { resolveEnv } from "../../../../../dist/backend/src/config/environments.js";
import { isLoopbackHost } from "@/lib/operation-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isLoopbackHost(request.headers.get("host"))) {
    return Response.json({ error: "Requests must target the local console." }, { status: 403 });
  }
  const env = resolveEnv("staging");
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (value: DoctorStreamEvent) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
      };
      try {
        const clients = makeClients(env);
        for await (const event of streamDoctorChecks(clients, env)) {
          if (request.signal.aborted) break;
          write(event);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        write({
          type: "done",
          ok: false,
          env: env.key,
          error: message.split("\n")[0] ?? "Doctor stream failed",
        });
      } finally {
        controller.close();
      }
    },
    cancel() {
      // Stops consuming the generator between yields; in-flight AWS calls may still finish.
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
