#!/usr/bin/env node
/** Remove generated output so moved or deleted sources cannot survive a build. */

import { rmSync } from 'node:fs';

rmSync(new URL('../dist/', import.meta.url), { recursive: true, force: true });
