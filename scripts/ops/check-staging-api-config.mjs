import { X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { createSecureContext } from "node:tls";
import { pathToFileURL } from "node:url";
import { checkHealth } from "./check-health.mjs";

const bundleId = "com.bitstockerz.research.staging";
const nativeOrigin = "capacitor://localhost";
const required = [
  "DATABASE_URL",
  "RUNTIME_DATABASE_URL",
  "DATABASE_CA_CERT_BASE64",
  "DATABASE_NAME",
  "FLY_API_TOKEN",
  "FLY_APP_NAME",
  "API_BASE_URL",
  "WEBAUTHN_RP_ID",
  "WEBAUTHN_ALLOWED_ORIGINS",
  "CORS_ALLOWED_ORIGINS",
  "IOS_APP_ID_PREFIX",
  "IOS_ASSOCIATED_APP_IDS",
  "TRUSTED_PROXY_CIDRS",
  "PRIVATE_BETA_PROXY_KEY",
];

function database(value) {
  if (/[\r\n\0]/.test(value)) throw new Error();
  const url = new URL(value);
  const username = decodeURIComponent(url.username);
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    url.protocol !== "mysql:" ||
    !username ||
    /[\u0000-\u001f\u007f]/.test(username) ||
    !url.password ||
    !host.includes(".") ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    isIP(host) ||
    url.hash ||
    !/^\/[a-zA-Z0-9_]+_staging$/.test(url.pathname) ||
    // The native driver reads query keys literally.
    url.search !== "?ssl=true"
  )
    throw new Error();
  return { url, username };
}

function validProxy(value) {
  const [address, mask, extra] = value.split("/");
  const family = isIP(address);
  return (
    family &&
    extra === undefined &&
    (mask === undefined ||
      (/^\d+$/.test(mask) &&
        Number(mask) > 0 &&
        Number(mask) <= (family === 4 ? 32 : 128)))
  );
}

/** Validate the complete staging destination before migration or secret updates. */
export function checkStagingApiConfig(env) {
  const issues = required
    .filter((key) => !env[key]?.trim())
    .map((key) => `${key}_MISSING`);
  const present = (key) => Boolean(env[key]?.trim());
  if (
    present("FLY_APP_NAME") &&
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(env.FLY_APP_NAME)
  )
    issues.push("FLY_APP_NAME_INVALID");
  if (
    present("DATABASE_NAME") &&
    !/^[a-zA-Z0-9_]+_staging$/.test(env.DATABASE_NAME)
  )
    issues.push("DATABASE_NAME_INVALID");

  let migration, runtime;
  for (const key of ["DATABASE_URL", "RUNTIME_DATABASE_URL"]) {
    if (!present(key)) continue;
    try {
      const destination = database(env[key]);
      const { url } = destination;
      if (present("DATABASE_NAME") && url.pathname !== `/${env.DATABASE_NAME}`)
        issues.push(`${key}_DATABASE_MISMATCH`);
      if (key === "DATABASE_URL") migration = destination;
      else runtime = destination;
    } catch {
      issues.push(`${key}_INVALID`);
    }
  }
  if (migration && runtime) {
    if (
      migration.url.hostname !== runtime.url.hostname ||
      (migration.url.port || "3306") !== (runtime.url.port || "3306") ||
      migration.url.pathname !== runtime.url.pathname
    )
      issues.push("DATABASE_DESTINATIONS_MISMATCH");
    if (migration.username === runtime.username)
      issues.push("DATABASE_USERS_MUST_DIFFER");
  }
  if (present("DATABASE_CA_CERT_BASE64")) {
    try {
      const value = env.DATABASE_CA_CERT_BASE64;
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error();
      const ca = Buffer.from(value, "base64");
      if (!ca.toString("utf8").includes("-----BEGIN CERTIFICATE-----"))
        throw new Error();
      new X509Certificate(ca);
      createSecureContext({ ca });
    } catch {
      issues.push("DATABASE_CA_CERT_BASE64_INVALID");
    }
  }
  if (present("API_BASE_URL")) {
    try {
      const url = new URL(env.API_BASE_URL);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash ||
        url.port ||
        url.hostname !== `${env.FLY_APP_NAME}.fly.dev`
      )
        throw new Error();
    } catch {
      issues.push("API_BASE_URL_INVALID");
    }
  }
  if (
    present("WEBAUTHN_RP_ID") &&
    env.WEBAUTHN_RP_ID !== `${env.FLY_APP_NAME}.fly.dev`
  )
    issues.push("WEBAUTHN_RP_ID_MISMATCH");
  if (
    present("WEBAUTHN_ALLOWED_ORIGINS") &&
    env.WEBAUTHN_ALLOWED_ORIGINS !== `https://${env.WEBAUTHN_RP_ID}`
  )
    issues.push("WEBAUTHN_ALLOWED_ORIGINS_MISMATCH");
  if (
    present("CORS_ALLOWED_ORIGINS") &&
    env.CORS_ALLOWED_ORIGINS !== nativeOrigin
  )
    issues.push("CORS_ALLOWED_ORIGINS_MISMATCH");
  if (
    present("IOS_APP_ID_PREFIX") &&
    !/^[A-Z0-9]{10}$/.test(env.IOS_APP_ID_PREFIX)
  )
    issues.push("IOS_APP_ID_PREFIX_INVALID");
  if (
    present("IOS_ASSOCIATED_APP_IDS") &&
    env.IOS_ASSOCIATED_APP_IDS !== `${env.IOS_APP_ID_PREFIX}.${bundleId}`
  )
    issues.push("IOS_ASSOCIATED_APP_IDS_MISMATCH");
  if (
    present("TRUSTED_PROXY_CIDRS") &&
    env.TRUSTED_PROXY_CIDRS !== "none" &&
    !env.TRUSTED_PROXY_CIDRS.split(",").every((value) =>
      validProxy(value.trim()),
    )
  )
    issues.push("TRUSTED_PROXY_CIDRS_INVALID");
  if (
    present("PRIVATE_BETA_PROXY_KEY") &&
    !/^[a-f0-9]{64}$/.test(env.PRIVATE_BETA_PROXY_KEY)
  )
    issues.push("PRIVATE_BETA_PROXY_KEY_INVALID");
  if (
    env.PRIVATE_BETA_MONITOR_KEY &&
    !/^[a-f0-9]{64}$/.test(env.PRIVATE_BETA_MONITOR_KEY)
  )
    issues.push("PRIVATE_BETA_MONITOR_KEY_INVALID");
  return { configured: issues.length === 0, issues };
}

/** Render public runtime settings only; credentials are separately staged via stdin. */
export function renderStagingFlyConfig(env, template) {
  if (!checkStagingApiConfig(env).configured)
    throw new Error("Invalid staging configuration");
  const fields = [
    "FLY_APP_NAME",
    "WEBAUTHN_RP_ID",
    "WEBAUTHN_ALLOWED_ORIGINS",
    "IOS_ASSOCIATED_APP_IDS",
    "TRUSTED_PROXY_CIDRS",
  ];
  let output = template;
  for (const field of fields) {
    if (!output.includes(`"__${field}__"`))
      throw new Error("Invalid staging template");
    // An explicit "none" keeps Express on the socket peer for single-user staging.
    const value =
      field === "TRUSTED_PROXY_CIDRS" && env[field] === "none"
        ? ""
        : env[field];
    output = output.replaceAll(`"__${field}__"`, JSON.stringify(value));
  }
  if (/__[A-Z_]+__/.test(output))
    throw new Error("Unresolved staging configuration");
  return output;
}

/** Hosted smoke covers public association/transport and rejection, not a native ceremony. */
export async function checkHostedStagingApi(env, request = fetch) {
  const issues = [];
  const health = await checkHealth(env.API_BASE_URL, request, {
    marketData: false,
  });
  issues.push(...health.issues);
  async function probe(path, options = {}) {
    return request(new URL(path, env.API_BASE_URL), {
      signal: AbortSignal.timeout(10000),
      redirect: "error",
      ...options,
    });
  }
  try {
    const response = await probe("/.well-known/apple-app-site-association");
    const body = await response.json();
    if (
      response.status !== 200 ||
      !/^application\/json(?:;|$)/i.test(
        response.headers.get("content-type") || "",
      ) ||
      JSON.stringify(body.webcredentials?.apps) !==
        JSON.stringify([env.IOS_ASSOCIATED_APP_IDS])
    )
      issues.push("APPLE_ASSOCIATION");
  } catch {
    issues.push("APPLE_ASSOCIATION");
  }
  try {
    const response = await probe("/api/auth/providers");
    if (response.status !== 401) issues.push("UNSUPPORTED_AUTH_ACCESS");
  } catch {
    issues.push("UNSUPPORTED_AUTH_ACCESS");
  }
  const route = "/api/auth/webauthn/register/options";
  try {
    // Invalid DTOs must reach validation through the mobile bootstrap lane.
    // This creates no account/challenge and distinguishes a closed proxy-only API.
    const response = await probe(route, {
      method: "POST",
      headers: { origin: nativeOrigin, "content-type": "application/json" },
      body: "{}",
    });
    if (
      response.status !== 400 ||
      response.headers.get("access-control-allow-origin") !== nativeOrigin
    )
      issues.push("MOBILE_BOOTSTRAP_ACCESS");
  } catch {
    issues.push("MOBILE_BOOTSTRAP_ACCESS");
  }
  for (const origin of [nativeOrigin, "https://untrusted.invalid"]) {
    try {
      const response = await probe(route, {
        method: "OPTIONS",
        headers: { origin, "access-control-request-method": "POST" },
      });
      const allowed = response.headers.get("access-control-allow-origin");
      if (
        origin === nativeOrigin
          ? !response.ok || allowed !== nativeOrigin
          : allowed !== null
      )
        issues.push(origin === nativeOrigin ? "NATIVE_CORS" : "UNTRUSTED_CORS");
    } catch {
      issues.push(origin === nativeOrigin ? "NATIVE_CORS" : "UNTRUSTED_CORS");
    }
  }
  return { healthy: issues.length === 0, issues };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = checkStagingApiConfig(process.env);
  if (result.configured) {
    const args = process.argv.slice(2);
    if (args.length === 2 && args[0] === "--write-config") {
      try {
        const template = readFileSync(
          new URL("../../apps/api/fly.staging.toml", import.meta.url),
          "utf8",
        );
        writeFileSync(args[1], renderStagingFlyConfig(process.env, template), {
          mode: 0o600,
          flag: "wx",
        });
      } catch {
        result.issues.push("FLY_CONFIG_WRITE_FAILED");
      }
    } else if (args.length === 1 && args[0] === "--verify-hosted") {
      result.issues.push(...(await checkHostedStagingApi(process.env)).issues);
    } else if (args.length > 0) result.issues.push("ARGUMENTS_INVALID");
    result.configured = result.issues.length === 0;
  }
  // Secret values, provider bodies and parser exceptions never leave this process.
  console.log(JSON.stringify(result));
  if (!result.configured) process.exitCode = 1;
}
