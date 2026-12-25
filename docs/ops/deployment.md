# BitStockerz — Application backend deployment

Updated December 24, 2026. The product launches as an iPhone app for a private personal research beta.
The [app delivery plan](../../APP_ONLY_PLAN.md) defines the target architecture and release gates.
The [task list](../../PRODUCT_TASKLIST.md) tracks unfinished work.

## App-only deployment target

The iOS app bundles Angular assets through Capacitor and calls a reachable HTTPS NestJS API.
The API uses managed MySQL and server-side market-data ingestion. Fly and Aiven are the selected hosts.
Small public resources provide Apple domain association, privacy information, and support.
Vercel's hosted trading workspace and server proxy are removed from the target launch architecture.

**Implementation status:** mobile admission is implemented behind `PRIVATE_BETA_MOBILE_ENABLED=false`; hosted acceptance remains pending.
See [mobile beta operations](mobile-beta.md) for invitations, revocation, and the activation contract.
The separate manual `deploy-staging-api.yml` prepares API-only staging behind its disabled gate and protected environment.
It does not replace the production workflow or establish hosted acceptance.
The existing `deploy.yml` still deploys Vercel, and `check-deploy-config.mjs` still requires Vercel credentials.

Do not enable `PRODUCTION_DEPLOY_ENABLED` using the historical website procedure below.
Do not disable `PrivateBetaGuard` without the replacement server-side admission policy and its tests.
Never compile the production proxy key into the app. The synthetic demo key is unsuitable for production.

### Required order for the app release

1. Repeat the implemented Stage A configuration and artifact checks for the release revision.
2. Complete hosted staging acceptance for Stage B admission; its code and local regressions are implemented.
3. Verify the stable passkey domain, paid team, native origins, and Apple association file.
4. Reinspect host configuration and costs. Complete Linux database verification, TLS, migrations, and restart hydration.
5. Import licensed data and verify provenance, coverage, production error behavior, and real device workflows.
6. Split API deployment from app distribution. Remove Vercel requirements only after replacement access passes staging checks.
7. Complete backup, recovery, alerts, retention, and owner approval before storing valuable beta data.
8. Produce and test a signed Release build. Distribute through approved device installation or TestFlight.

Backend release and app distribution require separate evidence and approvals.
Record source SHA, API image digest, migration state, app version/build, signing identity, device results, and backup evidence.
Support installed app versions during API changes. A website rollback cannot recover an installed app.
Use compatible API rollback, rollout pause, and a forward-fix build as described in the plan.

### Hosting and credentials

Retain database, Fly, monitoring, and selected vendor credentials in server or protected CI storage.
Reinspect actual provider state; the October 9 setup below is historical evidence.
Keep the $10/month maximum hosting preference and obtain approval for concrete billable resources.
The public association and policy resources can share the API host when routing permits.
Verify all dependencies before retiring Vercel or revoking its unused tokens.

## Fly and Aiven setup for the private beta

**Target** — Keep total monthly Fly usage below $5 before credits. Budget another $5 a month for one Aiven MySQL Developer service. Treat these as estimates before tax. Neither the workflow nor a Fly alert enforces a dollar cap.

### 1. Check the accounts

- Inspect [Aiven](https://console.aiven.io/) for `bitstockerz-mysql` first. [Free MySQL was powered off on December 21](https://aiven.io/docs/products/mysql/howto/mysql-free-tier-migration-options). A powered-off service can be upgraded until deletion. If it has valuable data, preserve it in place and verify an encrypted export before changing the schema. If it was empty and is gone, use one new [MySQL Developer service](https://aiven.io/free-mysql-database-retired) when ready. Avoid a duplicate paid instance. Confirm actual region and billing country.
- On [Fly](https://fly.io/dashboard), use the original personal Developer organization. Under the [waiver rules](https://docs.fly.io/about/free-waiver) an eligible account needs a card. At $5 or more, the whole Fly bill is payable. Review all apps, other services, attached and detached volumes, snapshots, dedicated addresses and static egress before starting anything. Inspect existing secret **names** on `bitstockerz-api-jp` for stale production settings.
- Verify the billing summary, alert thresholds and app inventory before enabling either deployment switch. Do not include account details or secret values in a pull request.

### 2. Check spend without waking the app

Run from the repository root with the owner's signed-in Fly CLI (tested with 0.5.37). On the development Mac, use `export PATH="$PWD/.tmp/flyctl/bin:$PATH"` in the current shell if using the existing local CLI.

```sh
npm run fly:budget
flyctl billing -o personal
flyctl billing alert -o personal
```

When billing is active, set the [organization alert](https://docs.fly.io/about/billing#spend-alerts) under Billing or run `flyctl billing alert set 4 -o personal` and read it back. Check for an existing alert first. Keep billing access out of CI.

| Fly usage | Action |
| --- | --- |
| Below $3.60 | Check weekly and after deployments. Leave staging idle between tests. |
| $3.60 | First email. Check daily, compare with days remaining and review outbound traffic. |
| $4.00 | Second email. Pause testing and new deploys. Investigate other charges. If necessary, arrange downtime and disable request-based autostart before stopping the test Machine. |
| $5.00 or more | Expect the entire month's Fly charge. Review Billing before resuming. |

The command only reports usage when run. It exits nonzero at $4 or if the check fails. Billing reports can lag by hours. Stopping alone can be reversed by an incoming request. A stopped Machine still incurs root filesystem charges, and independently provisioned services keep billing.

One San Jose shared CPU with 512 MB running for 31 days is approximately $4.55. With 5 GB of public outbound traffic at $0.02/GB the estimate is $4.65, leaving about $0.35. Reprice before switching regions, increasing memory or starting background jobs. [Fly rates](https://fly.io/pricing?view=full) · [Storage and traffic](https://docs.fly.io/about/pricing)

### 3. Prepare isolated staging

1. Use a separate `bitstockerz_staging` database on the one Aiven service. Limit grants to that database. Use separate accounts for migrations and runtime CRUD. Require TLS, obtain the current Aiven project CA and confirm both users' grants. Do not reuse the administrator or production login.
2. In the [protected staging environment](https://github.com/JustinPaoletta/BitStockerz/settings/environments), supply `DATABASE_URL`, `RUNTIME_DATABASE_URL`, `DATABASE_CA_CERT_BASE64` and an app-scoped `FLY_API_TOKEN`. Keep the existing proxy key private. Both URLs require the exact query `?ssl=true`. Use `STAGING_TRUSTED_PROXY_CIDRS=none` for a single tester until ingress is verified. Confirm the signed iOS identifier and the public settings below.
3. Keep `PRODUCTION_DEPLOY_ENABLED=false` and leave `PRODUCTION_API_BASE_URL` unset for staging. Scheduled health polling would repeatedly wake the API. The two workflows share a lock and reject simultaneous enablement. Review any existing Machine and credentials before reusing a hostname for a different environment.
4. After review and merge to main, enable only staging. Run **Deploy staging API** on main with **deploy unchecked**. Review the protected run. It validates the rendered config, inspects the Fly app, runs a read-only Prisma probe and checks the runtime user's TLS session. A failure blocks migrations. This check cannot establish write grants or validate the entire Fly bill.
5. With approval, rerun with **deploy checked**. Verify the single Machine after deployment, API readiness, associated domains, passkeys, restart persistence and an encrypted backup restore into a disposable database. Turn the staging deploy switch off between changes. Changing the switch does not stop running compute.

The staging checker translates `none` into an empty proxy trust list. Express then ignores forwarded IPs. Multiple testers can share one authentication rate limit in this mode. Never infer proxy CIDRs from the app's public IPs. Verify client address handling before admitting more testers. [Fly proxy guidance](https://community.fly.io/t/security-guidance-verifying-fly-proxy-socket-peers-and-forwarded-headers/28891) · [Fly request headers](https://docs.fly.io/networking/request-headers)

Staging [stops when idle and wakes on demand](https://docs.fly.io/launch/autostop-autostart), so the first request can be slow. Keep hourly imports, paper automation and AI off here. Before switching to continuous scheduling, make equity refreshes incremental, measure peak memory and network use, and budget for only one running environment. The legacy production workflow still includes Vercel and is not the mobile release path.

## Persistent beta preparation — December 17, 2026

The stable candidate API and RP hostname is `bitstockerz-api-jp.fly.dev`.
A purchased custom domain is not required for this proposal if the controlled provider hostname serves Apple's association resource directly over HTTPS.
Confirm ownership, reachability, association delivery, and native registration before enrolling valuable accounts.

### Rechecked account state

| Resource | Observed state | Next gate |
| --- | --- | --- |
| Fly | Existing CLI sign-in refreshed; trial-expired errors block apps, machines, and secrets inspection | Owner adds a payment method; reinspect app and actual regional cost before starting compute |
| Aiven | Existing `bitstockerz-mysql` free service was powered on; console confirmed Running, MySQL 8.4.13 | Verify application connectivity; approve an upgrade or export before retirement |
| GitHub | Created `staging` with owner approval and a `main` branch policy; stored six public settings and a new server-only proxy key | Supply isolated database credentials, CA, app-scoped Fly token, and verified ingress settings after account access is available |
| Database verification | [Verify production database](https://github.com/JustinPaoletta/BitStockerz/actions/runs/50198889308) is queued for protected-environment approval | Owner approves the read-only `SELECT 1` TLS probe; this does not apply migrations or deploy |
| Apple | Existing development identity and demo provisioning profile use prefix `49EX2DB886`; no staging Associated Domains profile was verified | Confirm the paid team and approve Xcode provisioning updates |
| Device | Physical iPhone was unavailable at inspection | Connect/unlock it for signed installation and native passkey ceremonies |

[Aiven's updated retirement notice](https://aiven.io/docs/products/mysql/howto/mysql-free-tier-migration-options) distinguishes the December 21 shutdown from subsequent deletion.
Its [Developer plan](https://aiven.io/free-mysql-database-retired) is listed at $5/month; upgrading requires owner approval and billing setup.
Do not deploy a persistent beta on the retiring free plan.
Fly lists a 512 MB shared-CPU baseline of $3.69 per 30 days in its lowest-cost regions; region, tax, and outbound traffic affect the total.
Check [current Fly pricing](https://docs.fly.io/about/pricing) and the account plan before committing to paid resources.
No paid upgrade or Fly machine was activated during this preparation.

### Protected staging configuration

The manual staging workflow requires `main`, successful reusable CI, `STAGING_DEPLOY_ENABLED=true`, and approval of the `staging` environment.
Both `STAGING_DEPLOY_ENABLED` and `PRODUCTION_DEPLOY_ENABLED` remain `false` at this inspection.
The new workflow never deploys Vercel. The legacy production workflow is unchanged pending replacement acceptance.

Public staging variables:

- `STAGING_FLY_APP_NAME=bitstockerz-api-jp`
- `STAGING_API_BASE_URL=https://bitstockerz-api-jp.fly.dev`
- `STAGING_WEBAUTHN_RP_ID=bitstockerz-api-jp.fly.dev`
- `STAGING_IOS_APP_ID_PREFIX=49EX2DB886`
- `STAGING_IOS_ASSOCIATED_APP_IDS=49EX2DB886.com.bitstockerz.research.staging`
- `STAGING_DATABASE_NAME=bitstockerz_staging`
- `STAGING_TRUSTED_PROXY_CIDRS` accepts `none` for single-tester staging or a verified IP or CIDR list.

The prefix is verified for the existing demo profile only. Confirm the signed staging `application-identifier` and update the public settings if its prefix differs.
Before activation, populate protected staging secrets `DATABASE_URL`, `RUNTIME_DATABASE_URL`, `DATABASE_CA_CERT_BASE64`, and `FLY_API_TOKEN`.
`PRIVATE_BETA_PROXY_KEY` is already generated in protected GitHub storage; it must remain server-only.
The console's data-URL certificate download was blocked by browser policy; no new database credentials or CA were retrieved during preparation.

The migration and runtime URLs must target the same isolated `*_staging` database and host using different decoded MySQL users, `ssl=true`, and the provider CA.
Provision migration privileges separately from runtime CRUD privileges; the checker validates destinations and distinct identities but cannot prove grants.

The checker renders `apps/api/fly.staging.toml` only after validating those inputs.
The template contains placeholders and cannot deploy as checked in.
Runtime uses production-mode security, mobile admission, exact `capacitor://localhost` CORS, HTTPS RP origins, and validated AASA identities.
Live ingestion, development email login, legacy WebAuthn bypass, and live AI remain disabled.
The public AASA resource is described in [mobile beta operations](mobile-beta.md).

Use disposable staging identities. A migrated empty database has no seed-price fallback.
If a research demonstration is required, import explicitly labelled repository-generated fixtures into staging; do not describe them as historical prices.
Preserve the legacy perimeter and keep valuable data out until backup, deletion/revocation reconciliation, and restoration gates pass.

### Recorded preparation and remaining acceptance

Local preparation passed 1,030 API tests with existing coverage thresholds, 73 HTTP tests, 45 iOS/ops checks, API compilation, and guarded staging synchronization.
Unsigned iPhone Release build 0.1.0 (4) passed compiled-artifact inspection.
The signed build's provisioning-update command was rejected by automatic approval review because it can change external Apple signing records without specific owner authorization.
It was not executed. The unsigned build used no signing or provisioning updates.

After approval, verify strict database TLS/migrations and runtime grants.
Test invitation enrollment, cancellation, login, revocation, ownership, and app/API restarts against the real host and signed iPhone build.
Run `npm run ios:check-domain -- --application-id VERIFIED_SIGNED_APPLICATION_IDENTIFIER` with the actual signed identity.
HTTP preparation checks do not replace Apple's association lookup or a native passkey ceremony.

## Historical website procedures and reusable operations

The sections below preserve implemented tooling, dated setup evidence, database procedures, and recovery details.
Website deployment, Vercel protection, browser OAuth, proxy settings, and website rollback are legacy references.
They do not define the new app launch path. Database, ingestion, backup, and alert procedures remain relevant.
Revalidate those procedures against the release revision and actual providers before execution.
Native social login needs its own implementation; browser callback instructions do not establish native support.

MVP features merged through PR #13. Research, runners, watchlists, and account controls
merged in [PR #15](https://github.com/JustinPaoletta/BitStockerz/pull/15).
The first launch is a private personal research beta. Licensed data and deployed acceptance tests remain required.

For native prototype domains, signing, and the isolated API, use the [iOS guide](../../IOS_PROTOTYPE.md).
The protected production proxy requires a server-only key and cannot directly serve as the native prototype endpoint.

## Current setup and next approvals

This is the October 9 legacy website setup record. Use the app-only target above for the current release direction.

**Inspection — October 9, 2026 (US Eastern):** These resources existed; no website or API deployment was running.
The October 11 documentation cleanup did not inspect cloud state again.

| Resource        | Completed setup                                                                                                                  | Remaining acceptance                                                                 |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Fly             | Empty `bitstockerz-api-jp` app; four runtime secrets staged; `sjc`, one shared CPU and 512 MB configured                         | Cost approval, billing, deployment and live checks                                   |
| Aiven           | Free MySQL 8.4.11 service `bitstockerz-mysql`, project `bitstockerz`, DigitalOcean San Francisco; empty application database     | Linux migration check, schema migration and recovery drill                           |
| Vercel          | Hobby `bitstockerz` project; Angular build/output paths; Vercel Authentication set to **All Deployments**                        | First protected deployment, stable origin and anonymous-access checks                |
| GitHub          | Seven production secrets; `FLY_APP_NAME`; main-only production environment with JustinPaoletta as required reviewer              | Final PR inspection and approval of protected workflows                              |
| Deployment gate | `PRODUCTION_DEPLOY_ENABLED=false`; monitoring URL absent                                                                         | Enable only after setup and release approval                                         |
| Database backup | First full provider backup observed at October 10, 00:58 UTC; encrypted export command and disposable CI recovery drill prepared | Select independent storage/key custody; export and recover the actual Aiven database |
| Alerts          | Aiven project notifications go to all admins/operators; GitHub health key stored separately                                      | Live delivery test and GitHub notification recipient confirmation                    |

GitHub's `DATABASE_URL` uses a migration account limited to the application database.
Fly's `DATABASE_URL` uses a separate account with SELECT, INSERT, UPDATE and DELETE privileges.
Both users require TLS. Neither deployment uses the provider administrator account.
The API's Prisma client passed a connection check with certificate verification enabled.

The macOS Prisma migration engine returned `P1011`: the certificate was not trusted.
The local Docker engine did not respond, so Linux migration verification is still pending.
Certificate verification was not disabled, and no schema migration was applied.

### What the owner must approve or supply

1. PR #17 is now merged, followed by PR #18 and PR #19.
   Inspect the new app release revision and complete its admission, native, and backend gates before deployment.
2. After merge, approve **Verify production database** in the protected production environment.
   The agent can start this workflow and diagnose its result. It runs `SELECT 1` through Prisma on Linux without deploying.
3. Approve a concrete Fly cost proposal and complete billing entry before paid compute starts.
   The former Aiven Free option has retired. See [current pricing and controls](#fly-and-aiven-setup-for-the-private-beta).
   Aiven generated an incomplete billing address with country Finland. Enter the actual billing address before any future paid upgrade.
4. Supply access to a licensed market-data account or approved data files.
   Confirm personal research rights for the selected feed. Do not paste API keys into chat.
5. Select independent backup storage and a secure location for the private decryption key.
   Confirm support contact, log retention and the external deletion-record location before inviting other users.
6. Complete the first passkey ceremony and approve the first deployment when the technical checks pass.

The agent can finish origin settings, migrations, data import, monitoring and deployed checks after these prerequisites.
Google and Apple sign-in remain optional for this passkey-based personal beta.
The Fly and Vercel deployment tokens have 90-day lifetimes; rotate them before January 7, 2027.

### Private beta access

The browser uses same-origin `/api` requests through `apps/web/api/proxy.mjs`.
Vercel Authentication must protect **All Deployments**, with no public exceptions or shared bypass links.
The function forwards to `API_UPSTREAM_ORIGIN` and adds `PRIVATE_BETA_PROXY_KEY` on the server.
The key is stored only in Vercel production and Fly; it is absent from Angular assets.

With mobile admission disabled, Fly rejects direct API requests without that key when `PRIVATE_BETA_ENABLED=true`.
Application sessions remain required on account routes.
The optional [mobile admission path](mobile-beta.md) also checks current admission and sessions on allowlisted user routes through the proxy.

Public GET/HEAD health probes remain available.
A different `PRIVATE_BETA_MONITOR_KEY` permits only GET `/api/market-data/health`.
That restricted key is stored in Fly and a GitHub repository secret for unattended monitoring.
Neither key appears in HTTP logs.

The proxy accepts bodies up to 1 MiB and forwards responses as streams.
Cross-origin browser calls are blocked, and upstream redirects are never followed with the gateway key.
Google/Apple callbacks need a separate access review before enabling them behind Vercel Authentication.

The Aiven database currently uses its default public IP filter.
TLS and scoped credentials are enforced. Static egress and a migration network path need approval before adding an IP allowlist.
Do not allow only Fly's egress address while migrations still run from GitHub-hosted runners.

### Historical release evidence

**Inspection — October 8, 2026:** PR #15 and
[post-merge main CI](https://github.com/JustinPaoletta/BitStockerz/actions/runs/37410465260)
passed, including all 19 migrations, five MySQL gates, and the production-image build.
The subsequent [Deploy run](https://github.com/JustinPaoletta/BitStockerz/actions/runs/37410465419)
failed at migration because `DATABASE_URL` was empty.
Production monitoring skipped because `PRODUCTION_API_BASE_URL` was absent.
Neither result establishes a running production service.
The October 2 inspection previously found no hosting or production credentials.
This inspection did not inspect cloud accounts or reveal secret values.

The October 8 observations above are historical. Use the current setup table for account and credential status.

## Big picture

The previous website architecture had three production pieces:

1. **Website** (Angular and private API proxy) → hosted on **Vercel**
2. **API** (NestJS + scheduled jobs) → hosted on **Fly.io**
3. **Database** (MySQL) → a **managed MySQL** service near the API

The repo already has CI, Docker, Fly config, Vercel config, and deploy workflows.
These files are deployment instructions; they do not provision cloud accounts,
an API app, a website project or a database. `deploy.yml` runs CI after pushes to `main` and accepts manual runs on `main`.
Deployment stays deferred until repository variable `PRODUCTION_DEPLOY_ENABLED` equals `true`.

After enabling it, a configuration check rejects missing settings before migration.
A deferred run records setup status and does not establish deployment success. CI success and a
merged PR do not mean the product is live.

## Launch setup

### 1. Create the three cloud pieces (accounts)

Use this procedure for a new environment.
For the existing beta, continue from the [setup table](#current-setup-and-next-approvals); do not create duplicate resources.

The required resources are:

| Piece      | Host                             | Resource                                                                                              |
| ---------- | -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| API server | [Fly.io](https://fly.io)         | One app that runs the API 24/7 (keep **one** machine while the built-in scheduler is on)              |
| Database   | Managed MySQL-compatible service | Aiven Free in San Francisco, near the Fly `sjc` region; migrations and recovery still need acceptance |
| Website    | [Vercel](https://vercel.com)     | A CLI-linked project that receives the `apps/web` upload; project Root Directory `.`                  |

You will end up with:

- An API URL (example shape: `https://something.fly.dev`)
- A website URL (example shape: `https://something.vercel.app`)
- A database connection string (`DATABASE_URL`)

Select a unique Fly app name. The workflow uses repository variable `FLY_APP_NAME`
instead of the template app name. Keep the API and managed MySQL in the same region.
If changing regions, update `primary_region` in `apps/api/fly.toml` before deployment.
The database must be reachable from both GitHub's migration runner and Fly.

Use the provider's secure connection requirements and least-privilege database credentials.
A private database requires a prepared migration network path; the workflow does not create one.

From `apps/web`, link the Vercel project after installing the pinned CLI:

```sh
npx vercel@63.1.0 link
```

Use interactive account authentication; do not paste tokens into shell commands.
The CLI upload starts at `apps/web`, so the Vercel project's Root Directory must be `.`.
Build Command is `npm run build -- --configuration production`.
Output Directory is `dist/web/browser`. Install Command is `npm ci`.

These settings and SPA rewrites are committed in `apps/web/vercel.json`.
The ignored `.vercel/project.json` contains the org/project IDs for GitHub configuration.
Separate Vercel Git deployments are disabled so they cannot bypass API readiness and release approval.
Project linking does not authorize the first production deployment.

### 2. Put secrets in GitHub (for automatic deploy)

In GitHub → this repo → **Settings → Environments → `production`**
If the environment does not exist, create it. Add these secrets:

| Secret name               | Plain English meaning                                                                  |
| ------------------------- | -------------------------------------------------------------------------------------- |
| `DATABASE_URL`            | MySQL connection string for the migration account, limited to the application database |
| `DATABASE_CA_CERT_BASE64` | Base64-encoded provider CA certificate; used for strict migration TLS                  |
| `FLY_API_TOKEN`           | Token so GitHub Actions can deploy to Fly                                              |
| `API_BASE_URL`            | Your live API URL (no trailing slash), e.g. `https://api.example.com`                  |
| `VERCEL_TOKEN`            | Token so GitHub Actions can deploy to Vercel                                           |
| `VERCEL_ORG_ID`           | Your Vercel org/team id                                                                |
| `VERCEL_PROJECT_ID`       | Your Vercel project id                                                                 |

**Never commit these into git or send them in chat.**
Use [GitHub environment settings](https://github.com/JustinPaoletta/BitStockerz/settings/environments)
for the seven secrets. The preflight prints only missing names or fixed validation codes.
`DATABASE_URL` must select MySQL and a named database; `API_BASE_URL` must be an HTTPS origin.
The release also checks Vercel token access and requires All Deployments protection before migration.
It does not establish database connectivity or successful deployment.

Set these repository variables under **Settings → Secrets and variables → Actions → Variables**:

| Variable                    | Value                            | When                                                                 |
| --------------------------- | -------------------------------- | -------------------------------------------------------------------- |
| `FLY_APP_NAME`              | Your provisioned Fly app name    | Before enabling deployment                                           |
| `PRODUCTION_API_BASE_URL`   | The same public HTTPS API origin | After the API and licensed data are ready                            |
| `PRODUCTION_DEPLOY_ENABLED` | `true`                           | After hosting, runtime settings, secrets, and backups are configured |

Keep `PRODUCTION_DEPLOY_ENABLED` absent or `false` during setup.
Restrict the `production` environment to `main`.
Use environment reviewers if your release policy requires them.
Enabling deployment permits later merges to deploy automatically after CI.
If needed, set the variable to `false` to stop future automatic deployments.
An existing in-progress deployment must be stopped separately.

### 3. Configure the API host (Fly secrets / env)

On the Fly app, set at least:

| Setting                                       | Plain English                                                                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                                | Separate runtime MySQL account; application database CRUD permissions only                                                           |
| `DATABASE_CA_CERT_BASE64`                     | Same provider CA as GitHub; Fly writes `/app/database-ca.pem` before Node starts                                                     |
| `NODE_EXTRA_CA_CERTS`                         | `/app/database-ca.pem`, configured in `fly.toml` for verified runtime TLS                                                            |
| `PRIVATE_BETA_ENABLED`                        | `true` for this launch; retain the server proxy requirement unless the optional mobile path authorizes the request                    |
| `PRIVATE_BETA_MOBILE_ENABLED`                 | Default `false`; enable only after the [mobile admission gates](mobile-beta.md#acceptance-gates) pass                                 |
| `PRIVATE_BETA_PROXY_KEY`                      | Same 32-byte hexadecimal key as the server-only Vercel production secret                                                             |
| `PRIVATE_BETA_MONITOR_KEY`                    | Separate 32-byte hexadecimal key, shared only with the GitHub health workflow                                                        |
| `TRUSTED_PROXY_CIDRS`                         | Actual ingress proxy IPs/CIDRs, determined from the deployed network; empty ignores forwarded IP headers. Never trust all addresses. |
| `CORS_ALLOWED_ORIGINS`                        | Exact website URL(s), e.g. `https://your-app.vercel.app` (no `*`)                                                                    |
| `WEBAUTHN_RP_ID`                              | Domain used for passkeys (often the website hostname)                                                                                |
| `WEBAUTHN_ALLOWED_ORIGINS`                    | Exact website origin(s), same idea as CORS                                                                                           |
| `AUTH_DEV_EMAIL_ENABLED=false`                | Disable dev email register/login in production                                                                                       |
| `AUTH_LEGACY_WEBAUTHN_ENABLED=false`          | Disable legacy WebAuthn bypass in production                                                                                         |
| `ERROR_TEST_ENABLED=false`                    | Keep forced-error test routes off in production                                                                                      |
| `OPENAPI_ENABLED=false`                       | Keep Swagger/OpenAPI off in production unless you explicitly want it                                                                 |
| `INGESTION_SCHEDULER_ENABLED=false` initially | The template is `false`; enable scheduling only after licensed data and live ingestion pass their checks                             |
| `AI_ENABLED=false`                            | Keep Kernel AI off in production until you intentionally enable it                                                                   |
| `JOBS_SYSTEM_USER_ID`                         | System user id for scheduled jobs (see `apps/api/.env.example`)                                                                      |

Configure Google/Apple before enabling their login and recovery buttons, using
the provider checklist below. Add `OPENAI_API_KEY` when enabling live Kernel AI.
Auth users, sessions, and passkeys persist in MySQL after migrations are applied.
After the first deployment, restart the API to test auth hydration.

For the private beta, set `API_UPSTREAM_ORIGIN` and `PRIVATE_BETA_PROXY_KEY` in Vercel production environment variables.
Never prefix these variables with a browser-public name or insert them into `environment.prod.ts`.
Keep `apiBaseUrl` empty so the browser uses the protected Vercel proxy.
The deploy workflow decodes the CA into a temporary file and passes its path through `DATABASE_CA_CERT_PATH`.
Prisma adds `sslcert` and `sslaccept=strict` for migrations, then the workflow removes the temporary CA file.

Before opening the product to users, populate licensed historical symbol/bar data
and verify a chart, backtest and paper trade against it. The repository now includes a licensed-data importer and Alpaca historical adapter.
Configure credentials/entitlement and verify actual data before enabling live
ingestion. Development fixture endpoints remain blocked in production. See
the procedures below for database gates, licensed data, backups, and alerts.

### 4. First production deploy

After the release-readiness changes are merged, complete sections 1–3 and configure automated backups.
Set `PRODUCTION_DEPLOY_ENABLED=true` only when you are ready to release.
Open [Deploy](https://github.com/JustinPaoletta/BitStockerz/actions/workflows/deploy.yml).
Select **Run workflow**, select `main`, and start the run.
The workflow repeats CI, checks configuration, applies migrations, deploys API, and tests readiness before deploying the website.
A missing setting must produce a sanitized configuration issue; do not skip that check.

The API deployment uses `--ha=false --strategy immediate` to avoid spare machines and overlapping schedulers.
Immediate replacement causes brief downtime. Confirm exactly one machine remains after deployment.
Existing extra machines must be removed through the Fly dashboard before enabling scheduled jobs.
See [Fly deploy options](https://fly.io/docs/flyctl/deploy/) for these flags.

Then complete these acceptance steps:

- [ ] Let GitHub Actions **CI** pass on `main`
- [ ] Run / allow the **Deploy** workflow (or deploy manually with Fly + Vercel using the configs in the repo)
- [ ] Confirm API health:
  - `GET {API_BASE_URL}/api/health/live` → ok
  - `GET {API_BASE_URL}/api/health/ready` → ready (needs a working database)
- [ ] Open the Vercel website, sign in, and smoke-test:
  - [ ] Login works
  - [ ] Symbol search works
  - [ ] Charts, backtests and paper trades use the imported real market data
  - [ ] Paper account / portfolio loads
  - [ ] Refreshing a deep link like `/strategies/...` still works
  - [ ] Browser is talking to the live API (no CORS errors)

### 5. Optional later (not required to “be live”)

These are **not** blocking go-live:

| Item                              | Meaning                                                                                                                                                                                                                      |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Turn on live Kernel AI            | Set `AI_ENABLED=true`, use OpenAI provider + key, after owner acceptance of costs and final disclaimer                                                                                                                       |
| Enable automated vendor ingestion | Optional for a historical-data launch after the required operator import above. The implemented Alpaca adapter requires credentials and live verification for current-market workflows. Production never synthesizes prices. |
| `#6.4.2` AI change previews       | Merged in PR #15 under a disabled flag; live verification pending                                                                                                                                                            |

---

# Technical deployment runbook (MVP Option A)

The legacy website topology used an always-on NestJS API on Fly.io, an Angular SPA with a Vercel proxy, and nearby managed MySQL.
Stateful services use one region; Vercel distributes static files globally.

An all-Vercel API was considered during planning.
It would require replacing in-process cron with an authenticated HTTP trigger and adapting backtests to function deadlines.
That alternative and its proposed `/api/internal/cron/market-data` route are not implemented.

## Topology

| Tier       | Platform    | Notes                                                                                             |
| ---------- | ----------- | ------------------------------------------------------------------------------------------------- |
| Web        | Vercel      | Angular output under `apps/web/dist/web/browser`; protected API proxy in `apps/web/api/proxy.mjs` |
| API + jobs | Fly.io      | `apps/api/Dockerfile` + `apps/api/fly.toml`; **one replica** while in-process cron is enabled     |
| DB         | Aiven MySQL | DigitalOcean San Francisco, near Fly `sjc`; Linux Prisma migration check still pending            |

## Deployment secrets

Use the names in [GitHub secret setup](#2-put-secrets-in-github-for-automatic-deploy).
The workflow uses `DATABASE_URL` for migration, Fly credentials for API deployment, and Vercel credentials for the web project.
`API_BASE_URL` supplies direct health smoke tests. Vercel's `API_UPSTREAM_ORIGIN` supplies the server proxy destination.
Store API runtime secrets on the host as well.

## Automated release sequence

1. CI green on `main` (build/lint/unit/coverage/e2e + web build).
2. Serialized production concurrency group.
3. Run `scripts/ops/check-deploy-config.mjs` before installing deployment tools or applying migrations.
4. Apply `prisma migrate deploy` once; inspect `prisma migrate status`.
5. Deploy API; wait for `/api/health/live` and `/api/health/ready`.
6. Build web with an empty `apiBaseUrl` for same-origin protected API requests.
7. Deploy web to Vercel production.

Workflows live in:

- `.github/workflows/ci.yml`
- `.github/workflows/deploy.yml`
- `.github/workflows/verify-production-database.yml` (read-only Linux connection check; owner approval required)

## Smoke checklist (after deploy)

- [ ] `GET /api/health/live` → ok
- [ ] `GET /api/health/ready` → ready with DB up (503 if DB missing in production)
- [ ] Auth session (passkey; email fallback only in non-production builds)
- [ ] Symbols search
- [ ] Paper account portfolio read
- [ ] SPA deep-link refresh (`/strategies/...`)
- [ ] Anonymous Vercel requests, including nested `/api/auth/providers`, require Vercel authentication on every alias.
- [ ] Direct Fly requests to data and signup endpoints return 401; health probes remain available.
- [ ] Vercel API requests preserve query strings, methods, user bearer tokens and export responses.
- [ ] No shared proxy key appears in browser assets, requests, responses or logs.
- [ ] Browser API calls remain same-origin; Fly CORS does not grant wildcard access.
- [ ] AI remains disabled (`AI_ENABLED=false`) until approved
- [ ] After live ingestion passes, enable scheduling.
      Confirm exactly one scheduled import job/audit event runs per interval on the single API replica.
- [ ] Configure only the actual trusted ingress CIDRs.
      Confirm two client IPs have separate auth rate-limit buckets.
      Confirm spoofed earlier forwarded hops cannot select an arbitrary client IP.
      Do not guess a broad Fly private-network range.
- [ ] Authenticated POST `/api/jobs` and POST `/api/market-data/ingestion/{equity,crypto}` return 403 in production; only internal scheduling updates shared market data.
- [ ] Database/provider outages return bounded public readiness details without hostnames, credentials or driver errors.
- [ ] Vercel responses include framing, MIME-sniffing and referrer security headers.

## Google/Apple login and recovery setup

The browser implementation cannot prove the live provider setup through mocked
tests. Complete this checklist on the real HTTPS deployments before claiming
Google/Apple recovery is production ready.

1. Set `AUTH_OAUTH_BROWSER_CALLBACK_URL` on the API to the exact SPA callback,
   for example `https://app.example.com/auth/oauth/callback`. This is the fixed
   browser destination; provider return URLs below point to the API instead.
2. Google: create a web OAuth client.
   Configure consent/branding and allowed users as needed. Register the exact API return URL
   `https://api.example.com/api/auth/oauth/google/callback`. Set
   `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and
   `GOOGLE_OAUTH_REDIRECT_URI` in API host secrets.
3. Apple: configure Sign in with Apple for the app/Services ID and website
   domain; register `https://api.example.com/api/auth/oauth/apple/callback`.
   Set `APPLE_OAUTH_CLIENT_ID`, `APPLE_OAUTH_TEAM_ID`, `APPLE_OAUTH_KEY_ID`,
   `APPLE_OAUTH_PRIVATE_KEY`, and `APPLE_OAUTH_REDIRECT_URI`. Preserve the signing
   key's newlines using host secret storage. Apple's callback is a form POST.
4. Before migrating an existing database, check for multiple identities for a
   single user's provider (the older auto-linking behavior allowed this):

   ```sql
   SELECT user_id, provider, COUNT(*) AS identity_count
   FROM oauth_identities
   GROUP BY user_id, provider
   HAVING COUNT(*) > 1;
   ```

   The new uniqueness rule allows one identity per provider per user. Resolve
   any returned rows with an explicit account-owner decision before migration;
   the migration does not silently delete recovery identities. Then deploy auth
   migrations before the API. Confirm `/api/auth/providers`
   reports only fully configured providers. The SPA callback must load directly
   and on refresh via its normal rewrite. Keep one API instance while the app
   uses its current in-memory auth cache/scheduler architecture.

5. For each enabled provider, test new signup and returning login. Confirm only one user/paper account is created.
   Confirm email collisions require existing-account sign-in and explicit linking without silently attaching an identity.
6. With a fresh passkey sign-in, open Profile and link a provider. Sign out.
   Use the linked provider for lost-device recovery.
   Confirm the original user, paper-account id/cash, strategies, and backtests. Repeat after API
   restart. Include Apple relay and a second login without its first-login form.
7. Test denial/cancellation, expired callback, refresh/replay and failed links.
   An unsuccessful link must preserve the existing session. Linking after five
   minutes asks for a fresh sign-in; restarting the API must not reset that age.
8. Save a display name. Refresh the page and sign in again. Confirm the name persists.
   Do desktop/mobile keyboard tests.
   Make sure callback URLs/logs contain no bearer token or provider identity payload.

Recovery requires a provider linked before device loss. There is no email reset
or manual ownership bypass in this release. Additional passkeys are locally implemented; deployed-device verification remains outstanding. They are optional
MVP+ work. Track each enabled provider's live smoke result separately from local
unit, HTTP, browser-mock and MySQL verification.

Provider setup references: [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
and [Apple environment configuration](https://developer.apple.com/documentation/signinwithapple/configuring-your-environment-for-sign-in-with-apple).

## Rollback

Before each release, record the source SHA, Fly image digest, Vercel deployment ID, migration status, backup ID, and smoke results.
A git SHA alone does not identify the deployed container image.
Keep the previous compatible image available before applying migrations.
Pinning CLI versions does not prove live deployment acceptance.

1. Set `PRODUCTION_DEPLOY_ENABLED=false` and stop any running deployment.
   Pause ingestion and runners; keep `AI_ENABLED=false` during incident recovery.
2. Inspect schema compatibility in an isolated restore with the previous API binary.
   Test auth, historical strategy pins, account cash, positions, orders, and idempotent retries.
   Do not apply reverse migrations or remove customer rows to roll back code.
3. Select the recorded Fly image digest. Use the actual app name:

   ```sh
   flyctl deploy --app "$FLY_APP_NAME" --config apps/api/fly.toml --image "$PREVIOUS_API_IMAGE" --ha=false --strategy immediate
   ```

   Supply deployment credentials through the normal host/secret manager.
   Use `PREVIOUS_API_IMAGE` from the release record; do not substitute an untested tag.

4. From the Vercel project dashboard, roll back to the recorded compatible production deployment.
   Make sure its embedded API origin and OAuth callback origin match the restored topology.
5. Repeat database readiness, auth/recovery, deep-link, chart, backtest, and paper-ledger smoke checks.
   Confirm one Fly machine and paused scheduling before resuming any work.
6. Record incident time, selected artifacts, schema compatibility, results, and recovery duration.
   Resume scheduling and automatic deployment only after the checks pass.

A staging rollback drill remains required before public release.
See [Vercel rollback](https://vercel.com/docs/instant-rollback).

## Ops knobs

| Action            | How                                                        |
| ----------------- | ---------------------------------------------------------- |
| Disable scheduler | Set `INGESTION_SCHEDULER_ENABLED=false` and restart API    |
| Rotate secrets    | Update Fly/Vercel/GitHub secrets; redeploy API             |
| Incident health   | `/api/health/*`, `/api/market-data/health`, `/api/metrics` |

## Related docs

- Product roadmap status: [docs/product/ROADMAP.md](../product/ROADMAP.md)
- Manual smoke (AI + cache): [docs/manual-testing/manual_testing.md](../manual-testing/manual_testing.md) (Sections 14–15)
- API env template: [apps/api/.env.example](../../apps/api/.env.example)

## Prelaunch security review

See [security-review.md](security-review.md) for scope, findings, fixes and verification.
The new identifier migration preserves existing data while giving OAuth subjects,
states, bearer tokens and passkey IDs binary collation. Apply it after the browser
handoff migration; neither migration rewrites previously deployed migration files.
The existing duplicate-provider preflight remains required before the unique index.
Authentication rate limits are process-local: keep one API replica or add a shared
limiter before scaling. Trusted ingress configuration must be checked on the live
network; defaulting to socket IPs is safe against spoofing but can group proxy clients.

## Database verification before release

All 19 migrations and five MySQL harnesses passed PR #15 and post-merge main CI in October.
Local Docker was unavailable during those checks. Hosted CI supplied the disposable-database evidence.
The runtime inventory now contains 21 migrations, including price provenance and mobile admission.
On November 4, local disposable MySQL passed the mobile admission migration and regression.
CI at revision `b1ce7c7` passed all six MySQL harnesses and the production-image build.

For a local repeat, start Docker Desktop or supply a disposable MySQL 8 database. Never point test harnesses at production or a valued database.
The mobile harness requires a localhost address and a `bitstockerz_*ci` database name; CI uses `bitstockerz_ci`.
It rejects remote hosts and other database names before changing data.
Use Node 24.21.0, apply `npm --prefix apps/api run db:deploy`, then run:

```sh
npm --prefix apps/api run test:mysql:backtest
npm --prefix apps/api run test:mysql:trading
npm --prefix apps/api run test:mysql:security
npm --prefix apps/api run test:mysql:auth
npm --prefix apps/api run test:mysql:mobile-admission
npm --prefix apps/api run test:mysql:workspace
```

Supply `DATABASE_URL` through your environment/secret manager, without placing
it in documentation or shell history. CI now includes the workspace harness,
which checks cost/benchmark persistence, watchlists, runner restart/idempotency,
enrollment-challenge ownership, reset archives, exports, deletion and isolation.

Passing CI on each release revision remains required. Three October 4 migrations add
simulation/benchmark/fee storage, enrollment binding, watchlists, reset archives,
retired order keys and runners. Later migrations add price provenance and mobile admission.
On an existing database, follow the OAuth identity
preflight in [Google/Apple setup](#googleapple-login-and-recovery-setup) before applying migrations.
Mobile admission does not grandfather existing accounts. Follow the [existing-account limitation](mobile-beta.md#existing-account-limitation) before enabling it.

## Licensed market data

Choose a source and confirm product display/redistribution rights. The Alpaca
adapter is implemented, but this does not establish entitlement. Configure
`ALPACA_API_KEY`, `ALPACA_SECRET_KEY` and `ALPACA_EQUITY_FEED` in host secrets;
`iex` is the default and `sip` requires the appropriate entitlement. Populate
supported symbols/history with the licensed importer or verified vendor jobs.
Validate imports first, then import into the intended database and restart the
API. Confirm timestamp alignment, completed candles, advertised ranges and
health for equity daily plus crypto daily/hourly.

Set `MARKET_DATA_LIVE_ENABLED=true` only after a real provider smoke. Provision
the configured `JOBS_SYSTEM_USER_ID`, enable scheduling and verify one ingestion
job per interval. Test vendor outage behavior, stale prices and runner pause,
then resume only after review. Verify adjusted stock history and choose freshness
thresholds that account for market closures. Never advertise seed data as real
prices. Demonstrate charts → backtest → manual paper fill → runner activity with
real data and record the dates/symbols/results.

## Live Kernel AI

Optional: create an OpenAI project/key and set `OPENAI_API_KEY` in host secrets.
Choose a model, project budget and daily-call limit. Test structured output,
timeouts, quota enforcement, safe logging and all advisory responses, including
parameter previews if enabled. Keep `AI_ENABLED=false` until verified. Configure
host alerts for provider failures, sustained latency and quota/cost thresholds.
Stub tests do not establish live provider behavior or operating cost.

## Backups, alerts, and support

Use the database provider's encrypted automated backups and restrict restore
access. Select retention periods for database backups and host logs.
Publish the selected periods.
An initial proposal is 30 days for backups and 14 days for operational logs.
Provider capability and owner requirements determine the final policy; these are not current promises.

Set recovery-point and recovery-time objectives (RPO/RTO). Assign an operator.

### Independent encrypted exports for Aiven Free

Aiven Free retains a single disaster-recovery backup and does not offer database forks.
This is not a 30-day backup history or a demonstrated customer restore path.
See [Aiven's plan comparison](https://aiven.io/pricing/mysql) and [free-tier limits](https://aiven.io/docs/products/mysql/concepts/mysql-free-tier).

`scripts/ops/backup-database.mjs` exports one application database with `mysqldump`.
It compresses the SQL stream and encrypts it with [age](https://github.com/FiloSottile/age).
Plaintext SQL is not written to disk during export.
The command requires certificate and hostname verification for cloud connections.
Credentials use a temporary file with owner-only permissions; they are excluded from process arguments and logs.

An existing output file is never replaced. Output paths inside this repository are rejected, including symbolic links.

The command requires Node.js, the MySQL 8 client tools and age on Linux or macOS.
Use a database account with the privileges needed for the application tables, views and triggers.
The application currently uses Prisma-managed tables; this command does not export server users, grants, routines or events.
Do not run schema migrations while the export is running.
See [MySQL's logical backup requirements](https://dev.mysql.com/doc/refman/8.4/en/mysqldump.html).

Before the first real export:

1. Select durable storage outside this repository, with an independent copy away from this Mac.
2. Select a secure location for the age identity file, separate from the backup storage.
3. Generate an identity with `age-keygen -o /secure/path/backup-identity.txt`.
4. Save the printed public recipient for the export job. Keep the private identity out of GitHub and chat.
5. Load `DATABASE_URL` through secret storage and set `DATABASE_CA_CERT_PATH` to the provider CA file.
6. Run the export with the public recipient and an unused absolute output path:

```sh
node scripts/ops/backup-database.mjs \
  --recipient "$BACKUP_AGE_RECIPIENT" \
  --output "$BACKUP_OUTPUT_FILE"
```

The output is an encrypted `.sql.gz.age` file with owner-only permissions.
Successful output includes the encrypted byte count and completion time, without connection details.
Keep the application revision, export start/end times and storage location in the restricted recovery record.
Scheduling and retention remain unconfigured until the owner selects storage and key custody.
Do not upload real database exports as GitHub Actions artifacts.

To prepare a restore, decrypt into a restricted temporary directory outside this repository:

```sh
umask 077
recovery_dir="$(mktemp -d)"
age --decrypt --identity "$BACKUP_IDENTITY_FILE" \
  --output "$recovery_dir/recovery.sql.gz" "$BACKUP_OUTPUT_FILE"
```

Continue only if age exits successfully. A failure can leave partial plaintext; remove that temporary directory before retrying.
Run `gzip --test "$recovery_dir/recovery.sql.gz"` before importing.
Use a new isolated database and a restore account with privileges only on that database.
The MySQL client option file must contain that account, the target host and verified TLS settings.
After checking that the target is empty, import the authenticated export:

```sh
set -o pipefail
gzip --decompress --stdout "$recovery_dir/recovery.sql.gz" | \
  MYSQL_TEST_LOGIN_FILE=/dev/null mysql --defaults-file="$RESTORE_CLIENT_CONFIG" "$RESTORE_DATABASE"
```

Complete the deletion replay, session invalidation and application checks below before allowing access.
Remove the temporary plaintext after the drill. File removal does not guarantee secure erasure on SSD storage.

CI runs this command against a disposable local fixture, decrypts the export, and restores it with a separate database account.
It compares foreign-key relationships, exact decimal balances, JSON, Unicode and binary values.
It also checks that a damaged export fails decryption and an existing backup cannot be overwritten.
The `--local-fixture` certificate exception requires `CI=true`, host `127.0.0.1` and a `bitstockerz_backup_fixture_` database prefix.
That fixture connection still requires TLS encryption.
This fixture check does not establish Aiven recovery, application login recovery, deletion replay or measured production RPO/RTO.

### Restoration drill

1. Configure encrypted automated backups and an operator with restricted restore access.
   Record provider, region, backup schedule, retention, encryption, and failure-alert recipient.
   Record the measured RPO/RTO targets; do not publish the example retention periods as promises.
2. Create staging fixture users with passkeys/providers, strategy versions, backtests, paper positions, and mobile admission.
   Save a restricted expected snapshot of identifiers, counts, decimal balances, and order IDs.
   Include admission status and invitation metadata. Do not save raw invitation tokens in the expected snapshot.
   Record the backup ID, UTC capture time, application SHA, and image digest.
3. Restore that backup into a new isolated database through the provider's restore procedure.
   Never overwrite production during a drill. Record restore start/end times and migration status.
   Use a separate Fly app/origin; keep scheduling, live ingestion, and live AI disabled.
4. Reapply deletion requests made after the backup capture before starting the restored application.
   Use the restricted deletion record below. Account deletion also removes child records and invalidates caches.
   Clear restored auth sessions and one-use OAuth/passkey challenges with the recovery operator's approved database procedure.
   Revoke every outstanding restored invitation before reopening enrollment.
   Old session tokens and callback codes must not become valid again after restoration.
   Reconcile admission revocations made after the backup against a restricted operator record.
   Do not assume restored active admission remains authorized. Clearing sessions alone still permits a new passkey login.
   Keep the restored service isolated if the correct admission state cannot be established.
5. Compare users, auth identities, and strategy versions with the expected snapshot.
   Compare admission status and invitation redemption/revocation state.
   Compare backtest results, trades, equity, order IDs, quantities, and cash.
   Confirm deleted users and their child records are absent.
   Do not run fixture-creating MySQL test harnesses against a restored customer database.
6. Start the isolated API with the recorded compatible binary.
   Test fresh login, account recovery, historical export, cash/position balances, and repeated order IDs.
   Restart the API and repeat the ownership and ledger checks.
7. Record recovered backup time, data loss, recovery duration, discrepancies, and pass/fail.
   Keep the restored database isolated if any check fails.
   Delete staging resources through the provider after capturing sanitized evidence.

Record the selected provider or independent-export recovery path:

| Required record      | Owner supplies                                                                                 |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| Restore procedure    | Provider documentation and exact console action                                                |
| Backup selection     | Backup ID and capture time                                                                     |
| Recovery destination | Isolated database/app names and region                                                         |
| Operator access      | Named operator and restricted role; no passwords                                               |
| Acceptance record    | Snapshot location, comparison results, deletion replay, session invalidation, measured RPO/RTO |

### Deletion record for recovery

Keep this record in restricted durable storage outside application backups and git.
Use account UUID, confirmed deletion time, and backup-expiry date; omit email, tokens, and personal exports.
The owner must select durable storage, permissions, retention, and the responsible operator.
This repository cannot select those account-specific settings.
The following record format is prepared for that setup:

```json
{
  "user_id": "00000000-0000-4000-8000-000000000001",
  "deleted_at": "2026-10-08T12:00:00.000Z",
  "purge_after": null
}
```

`purge_after` stays unset until all backups containing that user have expired.
Retain the record while any retained backup could restore that account.

Record confirmed deletions before declaring recovery controls complete.
If that record is unavailable, keep the restored database offline.
The application does not yet write to an external deletion journal.

It also does not write an external admission-revocation journal.
Before valuable beta data enters service, establish restricted records for post-backup admission changes and their recovery procedure.
Do not reactivate users through unreviewed database edits during recovery.
Storage configuration and operational capture remain owner prerequisites.
Purge expired backups and logs according to the published policy.

### Alerts and support

Set the repository variable `PRODUCTION_API_BASE_URL` to the public API origin
without a trailing slash for the prepared 15-minute health workflow. This read-only
monitor uses a public URL, so it can run without deployment-environment approval. Enable GitHub Actions failure
notifications for a named recipient and run it manually once. Add host-native
alerts for API/database failures, ingestion jobs, stale feeds and optional AI
failures/limits. Record severity, on-call recipient, escalation, and recovery steps.
Use this initial alert matrix after setting provider-specific thresholds:

| Trigger                                          | Recipient/action                                   | Recovery evidence                                     |
| ------------------------------------------------ | -------------------------------------------------- | ----------------------------------------------------- |
| Liveness or database readiness fails             | Operator; inspect Fly/DB status                    | Ready with database up; auth and ledger checks pass   |
| Stale/empty market data or provider circuit open | Operator; pause runners and scheduling             | Licensed series fresh; one ingestion job per interval |
| Backup failure or overdue backup                 | Recovery operator; repair provider backup schedule | Successful encrypted backup and a restoration drill   |
| Enabled AI failures or quota/cost limit          | Operator; disable live AI                          | Bounded provider requests and owner-approved budget   |

Enable GitHub workflow-failure notifications for the operator.
Send a test alert through each configured host notification channel.
Record delivery and recovery; a skipped health workflow does not test alert delivery. The GitHub check is a baseline, not a substitute for these alerts.

Provide a public support contact or issue channel accessible to customers and
update the Help page. Triage with request ID, UTC time and sanitized reproduction;
never request tokens or personal-data exports in a public issue. Review and
publish privacy/retention/provider-data terms with your actual hosting setup.
Active account deletion is implemented; backup expiry and restoration safeguards
must be operational before public release.

## Product extension smoke

Use disposable accounts for reset and deletion tests.
Test multi-indicator editing, costed backtests, comparison, benchmarks, exports, and watchlists.
Test session revocation, reset archives, and active-data deletion.

Enroll an additional passkey on the deployed HTTPS origin.
Do a login test with each key before and after an API restart.
Revoke another session and remove a spare key.
Do runner restart, repeated-job, stale-price, and provider-outage tests with fresh licensed data.

Do an API/web rollback drill in staging before release.
Record the revision, migration status, provider smoke results, backup drill, and rollback evidence.
Follow [RELEASE.md](../../RELEASE.md) for version, changelog, tag, and release-note steps.

## Owner handoff and release evidence

Use [current setup and next approvals](#current-setup-and-next-approvals) before repeating account setup.
Finish the Linux database check, HTTPS origins and matching runtime settings before deployment.
Complete Google/Apple configuration for each provider you advertise.
Supply licensed history before opening charts/backtests to customers.
Select public support contact, backup/log retention, and the external deletion record.
Optional Kernel setup additionally needs a provider key, budget, and disclaimer acceptance.

Keep this evidence in restricted operator storage; put only sanitized results in repository documentation:

| Evidence      | Record                                                                                |
| ------------- | ------------------------------------------------------------------------------------- |
| Release       | Source SHA, draft PR/CI URL, API image digest, Vercel deployment ID                   |
| Database      | Migration status, provider/region, backup ID/time, restore drill results              |
| Auth          | HTTPS origins/RP ID, enabled providers, login/recovery/restart results                |
| Data          | Source and license reference, symbols/ranges, coverage/freshness results              |
| Operations    | Single instance, alerts and recipients, retention, deletion replay, rollback drill    |
| Product smoke | Charts, strategy/backtest, comparisons/exports, passkeys, paper ledger, runner checks |

Mark a task complete only after recording its acceptance evidence.
Do not include credentials or customer identifiers in a PR, issue, or public release note.
