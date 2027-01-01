# Deploying the dashboard to Vercel

The dashboard is the Next.js app in `apps/web`. It has exactly one environment
variable and no server-side secrets: the browser calls the API directly with the
signed-in user's bearer token.

| Item | Value |
| --- | --- |
| Dashboard | `https://getluxray.vercel.app` |
| `NEXT_PUBLIC_API_URL` | `https://ugly-camel-yashdeepsingh-aeff104d.apps.mistral.run` |

Use the API **origin** only — no `/v1` suffix and no trailing slash. Replace the
value above if the API service is recreated and its public domain changes.

`NEXT_PUBLIC_*` values are inlined into the JavaScript bundle during the build.
Changing the variable in Vercel does nothing until the project is redeployed.

## 1. Import the project

Import `yashdeepsingh2006/Luxray` and use these settings:

| Setting | Value |
| --- | --- |
| Branch | `main` |
| Root Directory | `apps/web` |
| Framework Preset | Next.js |
| Build Command | `pnpm --filter "@luxray/web..." run build` |
| Install Command | Default |
| Output Directory | Default (`.next`) |
| Node.js Version | 22.x or newer |

`apps/web/vercel.json` already pins the build command, so the only values you
must set by hand are the Root Directory and the environment variable.

The build command matters. The dashboard imports `@luxray/shared`, and that
package's entry points point at its compiled `dist/` output. The trailing `...`
in the pnpm filter builds the dashboard **and its workspace dependencies**
first. `pnpm --filter @luxray/web run build` alone fails on a clean checkout
with `Module not found: Can't resolve '@luxray/shared'`.

Vercel detects the pnpm workspace from the repository root and installs all
workspace dependencies there; the build itself runs from `apps/web`.

## 2. Add the environment variable

In **Project → Settings → Environment Variables**, add:

```text
NEXT_PUBLIC_API_URL = https://ugly-camel-yashdeepsingh-aeff104d.apps.mistral.run
```

Apply it to **Production** and **Preview**. Add it to **Development** only if
you use `vercel dev`; local development reads `apps/web/.env.local` instead
(copy `apps/web/.env.example` to get started).

Do not add a trailing slash. The dashboard builds URLs as
`${NEXT_PUBLIC_API_URL}/v1/...`, so a trailing slash produces `//v1/...`.

This value is public by design — it ends up in the browser bundle. Never put
`JWT_SECRET`, database credentials, or event-broker credentials in a `NEXT_PUBLIC_*`
variable.

## 3. Deploy

Trigger the first deployment. The build runs:

1. `pnpm --filter "@luxray/web..." run build`
2. `@luxray/shared` (TypeScript, ESM + CJS)
3. `@luxray/web` (`next build`, Turbopack)

A successful build ends with the route table and `Done`. The app is fully
static except `/agents/[agentId]` and `/tasks/[taskId]`, which render on demand.

## 4. Allow the dashboard origin in the API

Browser calls fail until the Vercel origin is in the API's `CORS_ORIGINS`
allow-list. It is an exact-match list — scheme and host, no trailing slash, no
wildcards in production.

1. Copy the production domain Vercel assigned — currently
   `https://getluxray.vercel.app`. Add your custom domain too if you attach one.
2. In the API service's environment settings (Koyeb or another host running the Docker image), set:

   ```text
   CORS_ORIGINS=https://getluxray.vercel.app
   ```

   Use commas for more origins:

   ```text
   CORS_ORIGINS=https://getluxray.vercel.app,https://dashboard.example.com
   ```

3. Redeploy the API with **Without rebuild** (or restart the service). CORS is
   read at startup, so no image rebuild is needed.

Preview deployments get a unique host per commit, for example
`https://luxray-git-feature-<team>.vercel.app`. Each preview origin must be
listed separately, or previews will fail CORS. If you rely on previews, assign
a stable branch domain in Vercel and allow-list that instead of every commit
URL.

The deployed API currently allows `http://localhost:3000` and
`https://getluxray.vercel.app`. If the dashboard domain changes, update
`CORS_ORIGINS` and restart the API; otherwise every browser call fails the
preflight.

## 5. Verify

1. Open the Vercel production URL.
2. In the browser devtools **Network** tab, confirm requests go to the hosted
   API origin (not `http://localhost:4000`).
3. Register or sign in. Registration requires `ALLOW_REGISTRATION=true` on the
   API; if it is closed, seed an account instead (see
   [deployment-koyeb.md](deployment-koyeb.md)).
4. Create or open an agent/task page and confirm the API answers without CORS
   or 401 errors.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Build fails with `ERR_PNPM_WORKSPACE_PKG_NOT_FOUND` or `Can't resolve '@luxray/shared'` | The build command did not build workspace dependencies; use `pnpm --filter "@luxray/web..." run build`. |
| Build succeeds but the page renders as plain unstyled text | Tailwind is wired through the Turbopack-only `@tailwindcss/turbopack` loader in `next.config.ts`. Do not build with `next build --webpack`; Webpack passes `@import "tailwindcss"` through without generating utilities. Use `next build` (the default Turbopack pipeline). |
| Build succeeds but pages call `http://localhost:4000` | `NEXT_PUBLIC_API_URL` was missing at build time, or the project was not redeployed after adding it. |
| Browser console shows a CORS error | The page origin is not exactly listed in the API's `CORS_ORIGINS`. |
| CORS works for production but not previews | Preview deployments have unique origins; allow-list the specific preview origin or a stable branch domain. |
| `403` on registration | `ALLOW_REGISTRATION=false` on the API. |
| `404` from the API on every route | `NEXT_PUBLIC_API_URL` includes `/v1` or a path; use the bare origin. |
| Vercel build uses the wrong pnpm version | Set `packageManager` in the root `package.json` or choose the version in the Vercel project settings. |
