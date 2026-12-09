# Vercel deployment

The app uses the Next.js Node runtime, PostgreSQL for durable content, member accounts, and image storage, and GitHub for source deployments.

## 1. Prepare your PostgreSQL database

You can use any managed PostgreSQL service (such as Neon, Railway, Supabase Postgres, AWS RDS, etc.).

Run the initialization script:
```bash
npm run db:init
```
Or execute `postgres/schema.sql` directly in your database SQL console. The tables will also be auto-initialized if they don't already exist.

## 2. Import the GitHub repository

In Vercel, choose **Add New → Project**, import your repository, and keep the repository root as the project root. Vercel detects Next.js. Select Node.js 22 and use `pnpm build` with the checked-in pnpm lockfile.

## 3. Add production environment variables

Add these in **Project Settings → Environment Variables** for **Production**. The Preview variables are configured separately in step 5.

| Variable | Value/source |
| --- | --- |
| `NEXT_PUBLIC_SITE_URL` | The production `https://…vercel.app` address after the first deployment |
| `DATABASE_URL` | PostgreSQL connection string (`postgresql://user:pass@host:5432/dbname?sslmode=require`) |
| `ADMIN_PASSWORD` | A strong private admin password |
| `ADMIN_SESSION_SECRET` | A random secret with at least 32 characters |
| `GMAIL_USER` | Gmail account used to send event announcements (optional) |
| `GMAIL_APP_PASSWORD` | Gmail App Password (optional; keep private) |

Do not upload `.env.local` to GitHub or paste secret values into source files. The admin mail button remains unavailable until the two Gmail values are configured.

## 4. Image upload storage

The admin image API supports PNG, JPEG, GIF, WebP, BMP, TIFF, and AVIF. Images are stored securely as binary `BYTEA` data within PostgreSQL, providing atomic transactions and zero external storage dependencies. To stay below Vercel's serverless request limit, the current interface accepts up to 3 MB per image and 3.5 MB per upload request.

## 5. Verify a pull request and its preview

GitHub Actions runs lint, type checking, a production build, and HTTP smoke checks on PRs. The smoke job runs the built app with a disposable PostgreSQL service and exercises the public Arabic and English account routes, member signup, login, logout and session persistence, plus access restrictions for member alerts and admin content. It uses synthetic accounts and requires zero repository secrets.

1. In Vercel, confirm the project is connected to the GitHub repository and `main` is selected as the Production Branch.
2. Set `DATABASE_URL` in **Preview** to a separate PostgreSQL database or isolated branch with test data and credentials. Keep production credentials scoped to **Production**. Use separate Preview-only admin credentials if testing admin functionality. Leave the Gmail settings unset in Preview unless using an isolated sender and test recipients.
3. Leave `NEXT_PUBLIC_SITE_URL` unset in Preview and expose Vercel's system environment variables so the app uses the deployment's `VERCEL_URL`. Projects with a dedicated Preview HTTPS origin can explicitly set it for Preview. Set the production domain in **Production** only.
4. Push the candidate branch and open a PR. Wait for both **CI / verify** and **Vercel**. Open the Preview URL from Vercel and run:

   ```bash
   SMOKE_BASE_URL=https://your-preview.vercel.app node scripts/smoke-preview.mjs
   ```

   Use `SMOKE_WRITE=1` only after confirming the Preview connects to the isolated test database. This mode creates a synthetic member under `example.test` and ends its sessions. For a protected deployment, provide the Vercel automation bypass secret as `SMOKE_VERCEL_BYPASS_TOKEN` in the local test environment. Keep it out of copied commands, URLs, and logs.

5. Open the preview's **Runtime Logs** in Vercel. Confirm `GET /api/health` returns HTTP 200 and a public response of `{"status":"ok"}`. On a separate, disposable preview branch, use a deliberately invalid **branch-specific** database connection and redeploy it. Request `/api/health` directly. Confirm HTTP 503 with `{"status":"unavailable"}` and the log marker `[health] PostgreSQL check failed`. Capture the status and log marker without exposing credentials. Restore the branch's test database setting and redeploy. Settings changes apply to new deployments.

## 6. Rehearse rollback on Preview

1. Keep the previous successful Preview deployment URL and its commit SHA when testing a new candidate. Verify both previews use the same test database. Preserve a synthetic account or test record to verify data survives rollback.
2. If the new deployment fails, reopen the previous successful Preview URL. Verify its public account routes, member session endpoint, and the preserved test record. If a stable preview branch URL must serve the previous code, revert the candidate in that preview branch with `git revert <candidate-commit>`, then push the branch and let the Git integration redeploy it. Confirm the branch URL serves the reverted code. A release predating `/api/health` can be verified using `/ar/account` and `/api/member/session`.
3. Record the candidate and rollback SHAs, Preview URLs, smoke results, and any safe runtime log evidence in the PR. The code rollback reuses the current database, so check schema compatibility before reverting a release with migrations. Reapply the candidate in Preview once the rehearsal is complete.

References: [Vercel environment scopes](https://vercel.com/docs/environment-variables), [system variables](https://vercel.com/docs/environment-variables/system-environment-variables), and [deployment management](https://vercel.com/docs/deployments/managing-deployments).
