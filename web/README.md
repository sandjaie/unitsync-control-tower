# Control Tower web console

The primary UnitSync Control Tower interface, built with Next.js App Router,
React, Tailwind CSS, and shadcn components.

Run it from the repository root so the shared backend is compiled first:

```bash
npm run web:dev
```

The server binds to `127.0.0.1:3000`. It imports the compiled shared backend
from `../dist/backend`, performs live staging reads in server components, and
launches guarded operations through same-origin route handlers.

Useful commands:

```bash
npm run lint
npm run typecheck
npm run build
```

Keep AWS and deploy behavior out of this package. Add shared operations under
`../backend/src` and expose only their typed inputs/results here.
