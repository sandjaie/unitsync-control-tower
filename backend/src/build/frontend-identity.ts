/**
 * File: backend/src/build/frontend-identity.ts
 * Purpose: Return the app-owned build version for index.html metadata. The
 *   same version is the ECR tag and frontend artifact basename; the frontend
 *   runtime adds its own surface name for display.
 * Consumers: backend/src/commands/build.ts, backend/src/commands/deploy-frontend.ts
 * Feature: UnitSync deploy control tower — frontend deploy identity.
 */
import type { BuildIdentityEnv } from './deployment-env.js';

/** The metadata value is the build version alone; it is already commit-unique
 * for non-release builds and is intentionally reused byte-for-byte everywhere. */
export function frontendStampBody(env: BuildIdentityEnv, _worktreeRoot: string): string | null {
  return env.UNITSYNC_VERSION && env.UNITSYNC_VERSION !== 'dev' ? env.UNITSYNC_VERSION : null;
}
