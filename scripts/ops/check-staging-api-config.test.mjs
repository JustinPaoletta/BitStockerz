import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { rootCertificates } from "node:tls";
import {
  checkHostedStagingApi,
  checkStagingApiConfig,
  renderStagingFlyConfig,
} from "./check-staging-api-config.mjs";

const template = readFileSync(
  new URL("../../apps/api/fly.staging.toml", import.meta.url),
  "utf8",
);
function fixture() {
  const credential = randomBytes(20).toString("hex");
  return {
    DATABASE_URL: `mysql://migration:${credential}@database.example.test:3306/bitstockerz_staging?ssl=true`,
    RUNTIME_DATABASE_URL: `mysql://runtime:${credential}@database.example.test:3306/bitstockerz_staging?ssl=true`,
    DATABASE_CA_CERT_BASE64: Buffer.from(rootCertificates[0]).toString(
      "base64",
    ),
    DATABASE_NAME: "bitstockerz_staging",
    FLY_API_TOKEN: randomBytes(24).toString("hex"),
    FLY_APP_NAME: "fixture-staging-api",
    API_BASE_URL: "https://fixture-staging-api.fly.dev",
    WEBAUTHN_RP_ID: "fixture-staging-api.fly.dev",
    WEBAUTHN_ALLOWED_ORIGINS: "https://fixture-staging-api.fly.dev",
    CORS_ALLOWED_ORIGINS: "capacitor://localhost",
    IOS_APP_ID_PREFIX: "ABCD123456",
    IOS_ASSOCIATED_APP_IDS: "ABCD123456.com.bitstockerz.research.staging",
    TRUSTED_PROXY_CIDRS: "192.0.2.0/24,2001:db8::/64",
    PRIVATE_BETA_PROXY_KEY: randomBytes(32).toString("hex"),
  };
}

test("requires complete API-only staging settings, with no Vercel dependency", () => {
  const env = fixture();
  assert.deepEqual(checkStagingApiConfig(env), {
    configured: true,
    issues: [],
  });
  for (const key of Object.keys(env)) {
    assert.ok(
      checkStagingApiConfig({ ...env, [key]: "" }).issues.includes(
        `${key}_MISSING`,
      ),
      key,
    );
  }
});

test("rejects production destinations and database URLs that can disable TLS or redirect the driver", () => {
  const env = fixture();
  for (const value of [
    env.DATABASE_URL.replace("mysql:", "postgres:"),
    env.DATABASE_URL.replace("database.example.test", "127.0.0.1"),
    env.DATABASE_URL.replace("database.example.test", "localhost"),
    env.DATABASE_URL.replace("bitstockerz_staging", "bitstockerz"),
    env.DATABASE_URL.replace("ssl=true", "ssl=false"),
    env.DATABASE_URL.replace("ssl=true", "%73sl=true"),
    env.DATABASE_URL + "&sslaccept=accept_invalid_certs",
    env.DATABASE_URL + "&ssl=true",
    env.DATABASE_URL + "&host=another.example.test",
    env.DATABASE_URL + "&database=production",
    env.DATABASE_URL + "#fragment",
    env.DATABASE_URL + "\nSECOND_SECRET=injected",
  ]) {
    assert.ok(
      checkStagingApiConfig({ ...env, DATABASE_URL: value }).issues.includes(
        "DATABASE_URL_INVALID",
      ),
    );
  }
});

test("binds migration and runtime credentials to the same isolated DB with different users", () => {
  const env = fixture();
  assert.ok(
    checkStagingApiConfig({
      ...env,
      DATABASE_NAME: "bitstockerz",
    }).issues.includes("DATABASE_NAME_INVALID"),
  );
  assert.ok(
    checkStagingApiConfig({
      ...env,
      DATABASE_NAME: "other_staging",
    }).issues.includes("DATABASE_URL_DATABASE_MISMATCH"),
  );
  for (const value of [
    env.RUNTIME_DATABASE_URL.replace(
      "database.example.test",
      "other.example.test",
    ),
    env.RUNTIME_DATABASE_URL.replace(":3306", ":3307"),
    env.RUNTIME_DATABASE_URL.replace("bitstockerz_staging", "other_staging"),
  ]) {
    assert.ok(
      checkStagingApiConfig({
        ...env,
        RUNTIME_DATABASE_URL: value,
      }).issues.includes("DATABASE_DESTINATIONS_MISMATCH"),
    );
  }
  assert.ok(
    checkStagingApiConfig({
      ...env,
      RUNTIME_DATABASE_URL: env.DATABASE_URL,
    }).issues.includes("DATABASE_USERS_MUST_DIFFER"),
  );
});

test("compares decoded database usernames and rejects malformed encoded identities", () => {
  const env = fixture();
  for (const [migration, runtime] of [
    [env.DATABASE_URL, env.DATABASE_URL.replace("migration:", "%6digration:")],
    [env.DATABASE_URL.replace("migration:", "%6Digration:"), env.DATABASE_URL],
  ]) {
    const result = checkStagingApiConfig({
      ...env,
      DATABASE_URL: migration,
      RUNTIME_DATABASE_URL: runtime,
    });
    assert.equal(result.configured, false);
    assert.ok(result.issues.includes("DATABASE_USERS_MUST_DIFFER"));
  }
  assert.equal(
    checkStagingApiConfig({
      ...env,
      RUNTIME_DATABASE_URL: env.RUNTIME_DATABASE_URL.replace(
        "runtime:",
        "%72untime:",
      ),
    }).configured,
    true,
  );
  for (const key of ["DATABASE_URL", "RUNTIME_DATABASE_URL"]) {
    const original = key === "DATABASE_URL" ? "migration:" : "runtime:";
    for (const encoded of ["%xx:", "%E0%A4:", "%00:"]) {
      const result = checkStagingApiConfig({
        ...env,
        [key]: env[key].replace(original, encoded),
      });
      assert.equal(result.configured, false);
      assert.ok(result.issues.includes(`${key}_INVALID`));
    }
  }
});

test("rejects mismatched API, RP, CORS and associated app identity before migration", () => {
  const env = fixture();
  for (const [key, value, issue] of [
    ["FLY_APP_NAME", "--other-app", "FLY_APP_NAME_INVALID"],
    [
      "API_BASE_URL",
      "http://fixture-staging-api.fly.dev",
      "API_BASE_URL_INVALID",
    ],
    ["API_BASE_URL", "https://another.fly.dev", "API_BASE_URL_INVALID"],
    ["API_BASE_URL", env.API_BASE_URL + "/api", "API_BASE_URL_INVALID"],
    [
      "API_BASE_URL",
      env.API_BASE_URL + "/?token=private",
      "API_BASE_URL_INVALID",
    ],
    [
      "API_BASE_URL",
      "https://private@fixture-staging-api.fly.dev",
      "API_BASE_URL_INVALID",
    ],
    ["WEBAUTHN_RP_ID", "another.fly.dev", "WEBAUTHN_RP_ID_MISMATCH"],
    [
      "WEBAUTHN_ALLOWED_ORIGINS",
      "capacitor://localhost",
      "WEBAUTHN_ALLOWED_ORIGINS_MISMATCH",
    ],
    [
      "WEBAUTHN_ALLOWED_ORIGINS",
      env.WEBAUTHN_ALLOWED_ORIGINS + ",https://untrusted.invalid",
      "WEBAUTHN_ALLOWED_ORIGINS_MISMATCH",
    ],
    ["CORS_ALLOWED_ORIGINS", "*", "CORS_ALLOWED_ORIGINS_MISMATCH"],
    [
      "CORS_ALLOWED_ORIGINS",
      "capacitor://localhost,https://untrusted.invalid",
      "CORS_ALLOWED_ORIGINS_MISMATCH",
    ],
    ["IOS_APP_ID_PREFIX", "invalid", "IOS_APP_ID_PREFIX_INVALID"],
    [
      "IOS_ASSOCIATED_APP_IDS",
      "ABCD123456.com.bitstockerz.research",
      "IOS_ASSOCIATED_APP_IDS_MISMATCH",
    ],
    [
      "IOS_ASSOCIATED_APP_IDS",
      "OTHERTEAM1X.com.bitstockerz.research.staging",
      "IOS_ASSOCIATED_APP_IDS_MISMATCH",
    ],
  ]) {
    assert.ok(
      checkStagingApiConfig({ ...env, [key]: value }).issues.includes(issue),
      `${key}: ${issue}`,
    );
  }
});

test("requires a valid provider CA, explicit bounded ingress trust, and strong server keys", () => {
  const env = fixture();
  for (const value of [
    "private-data",
    Buffer.from("invalid certificate").toString("base64"),
  ]) {
    assert.ok(
      checkStagingApiConfig({
        ...env,
        DATABASE_CA_CERT_BASE64: value,
      }).issues.includes("DATABASE_CA_CERT_BASE64_INVALID"),
    );
  }
  for (const value of [
    "true",
    "0.0.0.0/0",
    "::/0",
    "192.0.2.1/33",
    "2001:db8::/129",
    "192.0.2.1,",
  ]) {
    assert.ok(
      checkStagingApiConfig({
        ...env,
        TRUSTED_PROXY_CIDRS: value,
      }).issues.includes("TRUSTED_PROXY_CIDRS_INVALID"),
    );
  }
  assert.ok(
    checkStagingApiConfig({
      ...env,
      PRIVATE_BETA_PROXY_KEY: "weak",
    }).issues.includes("PRIVATE_BETA_PROXY_KEY_INVALID"),
  );
  assert.ok(
    checkStagingApiConfig({
      ...env,
      PRIVATE_BETA_MONITOR_KEY: "weak",
    }).issues.includes("PRIVATE_BETA_MONITOR_KEY_INVALID"),
  );
});

test("staging can explicitly ignore all forwarded IP headers without a guessed proxy range", () => {
  const env = { ...fixture(), TRUSTED_PROXY_CIDRS: "none" };
  assert.equal(checkStagingApiConfig(env).configured, true);
  assert.match(
    renderStagingFlyConfig(env, template),
    /^  TRUSTED_PROXY_CIDRS = ""$/m,
  );
  for (const value of ["", "none,192.0.2.1", "0.0.0.0/0", "::/0"]) {
    assert.equal(
      checkStagingApiConfig({ ...env, TRUSTED_PROXY_CIDRS: value }).configured,
      false,
    );
  }
});

test("renders one securely configured API machine while excluding all credentials", () => {
  const env = fixture();
  const rendered = renderStagingFlyConfig(env, template);
  for (const value of [
    env.DATABASE_URL,
    env.RUNTIME_DATABASE_URL,
    env.FLY_API_TOKEN,
    env.PRIVATE_BETA_PROXY_KEY,
    env.DATABASE_CA_CERT_BASE64,
  ]) {
    assert.equal(rendered.includes(value), false);
  }
  assert.match(rendered, /app = "fixture-staging-api"/);
  assert.match(rendered, /WEBAUTHN_RP_ID = "fixture-staging-api.fly.dev"/);
  assert.match(
    rendered,
    /IOS_ASSOCIATED_APP_IDS = "ABCD123456.com.bitstockerz.research.staging"/,
  );
  for (const flag of [
    "INGESTION_SCHEDULER_ENABLED",
    "MARKET_DATA_LIVE_ENABLED",
    "AI_ENABLED",
    "AUTH_DEV_EMAIL_ENABLED",
    "AUTH_LEGACY_WEBAUTHN_ENABLED",
    "ERROR_TEST_ENABLED",
    "OPENAPI_ENABLED",
  ]) {
    assert.match(rendered, new RegExp(`${flag} = "false"`));
  }
  assert.match(rendered, /NODE_ENV = "production"/);
  assert.match(rendered, /PRIVATE_BETA_MOBILE_ENABLED = "true"/);
  assert.match(rendered, /auto_stop_machines = "stop"/);
  assert.match(rendered, /auto_start_machines = true/);
  assert.match(rendered, /min_machines_running = 0/);
  assert.match(rendered, /memory = "512mb"/);
  assert.doesNotMatch(rendered, /__[A-Z_]+__/);
  assert.throws(() =>
    renderStagingFlyConfig(
      { ...env, API_BASE_URL: "https://wrong.fly.dev" },
      template,
    ),
  );
  assert.throws(() =>
    renderStagingFlyConfig(env, template + '\nextra = "__MISSING__"'),
  );
});

test("CLI refuses overwrites and emits fixed errors without secret values", () => {
  const env = fixture();
  const directory = mkdtempSync(join(tmpdir(), "bitstockerz-staging-config-"));
  const path = join(directory, "fly.toml");
  const script = new URL("./check-staging-api-config.mjs", import.meta.url)
    .pathname;
  try {
    const success = spawnSync(
      process.execPath,
      [script, "--write-config", path],
      { env, encoding: "utf8" },
    );
    assert.equal(success.status, 0, success.stderr);
    assert.deepEqual(JSON.parse(success.stdout), {
      configured: true,
      issues: [],
    });
    assert.equal(statSync(path).mode & 0o777, 0o600);
    writeFileSync(path, "retained file");
    const repeat = spawnSync(
      process.execPath,
      [script, "--write-config", path],
      { env, encoding: "utf8" },
    );
    assert.equal(repeat.status, 1);
    assert.deepEqual(JSON.parse(repeat.stdout).issues, [
      "FLY_CONFIG_WRITE_FAILED",
    ]);
    assert.equal(readFileSync(path, "utf8"), "retained file");
    const invalid = spawnSync(process.execPath, [script], {
      env: { ...env, DATABASE_URL: "private-invalid-database-secret" },
      encoding: "utf8",
    });
    assert.equal(invalid.status, 1);
    assert.deepEqual(JSON.parse(invalid.stdout).issues, [
      "DATABASE_URL_INVALID",
    ]);
    for (const result of [success, repeat, invalid]) {
      assert.equal(result.stderr, "");
      for (const secret of [
        env.FLY_API_TOKEN,
        env.PRIVATE_BETA_PROXY_KEY,
        env.DATABASE_URL,
        "private-invalid-database-secret",
      ])
        assert.equal(result.stdout.includes(secret), false);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function hosted(env, overrides = {}) {
  return async (url, options) => {
    assert.equal(options.redirect, "error");
    const path = new URL(url).pathname;
    if (overrides[path]) return overrides[path](options);
    if (path === "/api/health/live") return Response.json({ status: "ok" });
    if (path === "/api/health/ready")
      return Response.json({
        ready: true,
        checks: { database: { status: "up" } },
      });
    if (path === "/.well-known/apple-app-site-association")
      return Response.json({
        webcredentials: { apps: [env.IOS_ASSOCIATED_APP_IDS] },
      });
    if (path === "/api/auth/providers")
      return new Response("", { status: 401 });
    if (path === "/api/auth/webauthn/register/options") {
      if (options.method === "POST") {
        assert.equal(options.body, "{}");
        return new Response(null, {
          status: 400,
          headers: { "access-control-allow-origin": "capacitor://localhost" },
        });
      }
      assert.equal(options.method, "OPTIONS");
      return new Response(null, {
        status: 204,
        headers:
          options.headers.origin === "capacitor://localhost"
            ? { "access-control-allow-origin": "capacitor://localhost" }
            : {},
      });
    }
    throw new Error("Unexpected request");
  };
}

test("hosted smoke verifies DB readiness, exact association, native CORS and private legacy access", async () => {
  const env = fixture();
  assert.deepEqual(await checkHostedStagingApi(env, hosted(env)), {
    healthy: true,
    issues: [],
  });
  for (const [path, response, expected] of [
    [
      "/api/health/ready",
      () =>
        Response.json({
          ready: true,
          checks: { database: { status: "not_configured" } },
        }),
      "DEPENDENCY_READINESS",
    ],
    [
      "/.well-known/apple-app-site-association",
      () => Response.json({ webcredentials: { apps: ["other.app"] } }),
      "APPLE_ASSOCIATION",
    ],
    [
      "/.well-known/apple-app-site-association",
      () => new Response("{}", { headers: { "content-type": "text/html" } }),
      "APPLE_ASSOCIATION",
    ],
    ["/api/auth/providers", () => Response.json({}), "UNSUPPORTED_AUTH_ACCESS"],
    [
      "/api/auth/webauthn/register/options",
      () => new Response(null, { status: 401 }),
      "MOBILE_BOOTSTRAP_ACCESS",
    ],
    [
      "/api/auth/webauthn/register/options",
      () =>
        new Response(null, {
          status: 204,
          headers: { "access-control-allow-origin": "*" },
        }),
      "NATIVE_CORS",
    ],
    [
      "/api/auth/webauthn/register/options",
      () =>
        new Response(null, {
          status: 204,
          headers: { "access-control-allow-origin": "capacitor://localhost" },
        }),
      "UNTRUSTED_CORS",
    ],
  ]) {
    const result = await checkHostedStagingApi(
      env,
      hosted(env, { [path]: response }),
    );
    assert.equal(result.healthy, false);
    assert.ok(result.issues.includes(expected), expected);
  }
  const failed = await checkHostedStagingApi(env, async () => {
    throw new Error("private-provider-response");
  });
  assert.equal(failed.healthy, false);
  assert.equal(
    JSON.stringify(failed).includes("private-provider-response"),
    false,
  );
});

test("Fly resolves the staging Dockerfile relative to the rendered config", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/deploy-staging-api.yml", import.meta.url),
    "utf8",
  );
  const directory = workflow.match(/working-directory: (\S+)/)?.[1];
  const config = workflow.match(/STAGING_CONFIG: (\S+)/)?.[1];
  assert.equal(directory, "apps/api");
  assert.match(config, /^[\w.-]+\.toml$/);
  const dockerfile = template.match(/^\s*dockerfile\s*=\s*"([^"]+)"/m)?.[1];
  assert.ok(dockerfile);
  const file = new URL(`../../${directory}/${config}`, import.meta.url);
  assert.ok(statSync(new URL(dockerfile, file)).isFile());
  assert.match(workflow, /--write-config "\$STAGING_CONFIG"/);
  assert.match(workflow, /flyctl deploy .*--config "\$STAGING_CONFIG"/);
  for (const phase of ["before", "after"]) {
    assert.ok(
      workflow.includes(
        `check-fly-budget.mjs ${phase} staging "$STAGING_CONFIG"`,
      ),
    );
  }
});

test("deployment cannot be triggered by a push or skip main, CI, isolation and TLS gates", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/deploy-staging-api.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /on:\n  workflow_dispatch:\n/);
  assert.doesNotMatch(workflow, /^  (push|pull_request):/m);
  const deploy = workflow.slice(workflow.indexOf("  deploy-api:"));
  assert.match(deploy, /needs: ci-gate\n/);
  assert.match(
    deploy,
    /if: github.ref == 'refs\/heads\/main' && vars.STAGING_DEPLOY_ENABLED == 'true'/,
  );
  assert.match(deploy, /environment: staging\n/);
  assert.ok(
    deploy.indexOf("check-staging-api-config.mjs --write-config") <
      deploy.indexOf("npx prisma migrate deploy"),
  );
  assert.ok(
    deploy.indexOf("DATABASE_CA_CERT_PATH") <
      deploy.indexOf("npx prisma db execute"),
  );
  assert.ok(
    deploy.indexOf("npx prisma db execute") <
      deploy.indexOf("npx prisma migrate deploy"),
  );
  assert.ok(
    deploy.indexOf("npx prisma migrate status") <
      deploy.indexOf("flyctl deploy"),
  );
  assert.match(deploy, /secrets', 'import', '--stage'/);
  assert.match(deploy, /DATABASE_URL: process.env.RUNTIME_DATABASE_URL/);
  assert.match(deploy, /--ha=false --strategy immediate/);
  assert.match(deploy, /check-staging-api-config.mjs --verify-hosted/);
  assert.doesNotMatch(
    workflow,
    /VERCEL_|environment: production|PRODUCTION_DEPLOY_ENABLED:/,
  );
});
