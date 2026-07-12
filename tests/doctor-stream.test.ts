/**
 * File: tests/doctor-stream.test.ts
 * Purpose: Cover credentials short-circuit and streaming doctor aggregation.
 * Consumers: npm test
 * Feature: UnitSync control tower doctor streaming.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { smoke } from "../backend/src/aws/health.js";
import {
  DOCTOR_CHECK_NAMES,
  fetchDoctorReport,
  streamDoctorChecks,
  type DoctorStreamEvent,
} from "../backend/src/commands/doctor.js";
import { fakeClients, testEnv } from "./fixtures.js";

const env = testEnv();

const smokeGreen: typeof smoke = () =>
  Promise.resolve({
    ok: true,
    results: [
      { path: "healthz", url: "u", status: 200, ok: true },
      { path: "readyz", url: "u", status: 200, ok: true },
    ],
  });

function healthyHandlers(over: Record<string, unknown> = {}) {
  const token = Buffer.from("AWS:pw", "utf8").toString("base64");
  return {
    GetCallerIdentityCommand: { Account: env.accountId },
    GetAuthorizationTokenCommand: { authorizationData: [{ authorizationToken: token }] },
    DescribeServicesCommand: {
      services: [
        {
          status: "ACTIVE",
          desiredCount: 2,
          runningCount: 2,
          pendingCount: 0,
          deployments: [{ status: "PRIMARY", rolloutState: "COMPLETED" }],
          deploymentConfiguration: { deploymentCircuitBreaker: { enable: true } },
        },
      ],
    },
    DescribeTargetGroupsCommand: { TargetGroups: [{ HealthCheckPath: "/healthz" }] },
    DescribeDBInstancesCommand: { DBInstances: [{ DBInstanceStatus: "available" }] },
    DescribeSecretCommand: {},
    DescribeLogGroupsCommand: { logGroups: [{ logGroupName: "/ecs/test-backend" }] },
    ...over,
  };
}

async function collect(events: AsyncIterable<DoctorStreamEvent>): Promise<DoctorStreamEvent[]> {
  const out: DoctorStreamEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

describe("streamDoctorChecks", () => {
  it("stops after a failed credentials check", async () => {
    const { clients } = fakeClients({
      GetCallerIdentityCommand: () => {
        throw new Error("Token is expired");
      },
    });
    const events = await collect(streamDoctorChecks(clients, env, { smokeFn: smokeGreen }));
    assert.deepEqual(
      events.map((event) => (event.type === "check" ? event.name : event.type)),
      ["credentials", "done"],
    );
    assert.equal(events[0]?.type === "check" && events[0].ok, false);
    assert.equal(events[1]?.type === "done" && events[1].ok, false);
  });

  it("emits every catalog check after credentials succeed", async () => {
    const { clients } = fakeClients(healthyHandlers());
    const events = await collect(streamDoctorChecks(clients, env, { smokeFn: smokeGreen }));
    const names = events.filter((event) => event.type === "check").map((event) => event.name);
    assert.deepEqual([...names].sort(), [...DOCTOR_CHECK_NAMES].sort());
    const last = events.at(-1);
    assert.equal(last?.type, "done");
    assert.equal(last?.type === "done" && last.ok, true);
  });

  it("continues the catalog when a post-credential check fails", async () => {
    const { clients } = fakeClients(
      healthyHandlers({
        GetAuthorizationTokenCommand: () => {
          throw new Error("AccessDenied");
        },
      }),
    );
    const events = await collect(streamDoctorChecks(clients, env, { smokeFn: smokeGreen }));
    const names = events.filter((event) => event.type === "check").map((event) => event.name);
    assert.deepEqual([...names].sort(), [...DOCTOR_CHECK_NAMES].sort());
    assert.equal(events.find((event) => event.type === "check" && event.name === "ecr")?.ok, false);
    const last = events.at(-1);
    assert.equal(last?.type === "done" && last.ok, false);
  });

  it("emits circuit-breaker when service describe fails", async () => {
    const { clients } = fakeClients(
      healthyHandlers({
        DescribeServicesCommand: () => {
          throw new Error("Service not found");
        },
      }),
    );
    const events = await collect(streamDoctorChecks(clients, env, { smokeFn: smokeGreen }));
    const names = events.filter((event) => event.type === "check").map((event) => event.name);
    assert.ok(names.includes("service"));
    assert.ok(names.includes("circuit-breaker"));
    assert.equal(events.find((event) => event.type === "check" && event.name === "circuit-breaker")?.ok, false);
  });

  it("fetchDoctorReport aggregates the stream into the legacy report shape", async () => {
    const { clients } = fakeClients(healthyHandlers());
    const report = await fetchDoctorReport(clients, env, { smokeFn: smokeGreen });
    assert.equal(report.ok, true);
    assert.equal(report.env, env.key);
    assert.deepEqual(
      report.checks.map((check) => check.name).sort(),
      [...DOCTOR_CHECK_NAMES].sort(),
    );
  });
});
