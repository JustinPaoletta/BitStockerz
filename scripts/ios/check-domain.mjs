import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { releaseModes, validateRelease } from "./build-config.mjs";

const nativeOrigin = "capacitor://localhost";
const applicationIdPattern =
  /^[A-Z0-9]{10}\.[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)+$/;

function isJson(response, { association = false } = {}) {
  const type = response.headers.get("content-type") ?? "";
  return association
    ? /^application\/json(?:\s*;|$)/i.test(type)
    : /^application\/(?:json|[a-z0-9.+-]+\+json)(?:\s*;|$)/i.test(type);
}

async function json(response, label) {
  if (!isJson(response)) throw new Error(`${label} did not return JSON.`);
  try {
    return await response.json();
  } catch {
    throw new Error(`${label} returned invalid JSON.`);
  }
}

function assertNativeCors(response, label) {
  if (response.headers.get("access-control-allow-origin") !== nativeOrigin)
    throw new Error(`${label} must allow exactly ${nativeOrigin}.`);
}

function assertApplicationId(config, applicationId, persistent) {
  // App ID prefixes can differ from Team IDs. Persistent checks require the
  // actual application-identifier from the signed app/provisioning profile.
  if (persistent && !applicationId)
    throw new Error(
      "Persistent checks require --application-id from the signed application-identifier; do not assume its prefix equals the Team ID.",
    );
  const expected = applicationId ?? `${config.teamId}.${config.bundleId}`;
  if (
    !applicationIdPattern.test(expected) ||
    expected.slice(expected.indexOf(".") + 1) !== config.bundleId
  )
    throw new Error(
      "Application identifier must match the prepared app bundle ID.",
    );
  return expected;
}

/** HTTP preparation checks only; native cryptography and account persistence require a device journey. */
export async function checkDomain(
  config,
  { applicationId, fetchImpl = fetch, probeId = randomUUID() } = {},
) {
  const demo = config.mode === "device-demo";
  const persistent = releaseModes.includes(config.mode);
  if (!demo && !persistent && (config.mode !== "device" || !config.teamId))
    throw new Error(
      "Run ios:prepare in device, staging, or production mode first.",
    );
  if (persistent) validateRelease(config);
  if (demo && !/^[a-f0-9]{64}$/.test(config.demoAccessKey ?? ""))
    throw new Error("Missing demo access key");
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(probeId))
    throw new Error("Invalid domain-check probe identifier.");

  const app = demo
    ? undefined
    : assertApplicationId(config, applicationId, persistent);
  const request = async (url, init = {}) => {
    const response = await fetchImpl(url, {
      ...init,
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(15000),
    });
    if (
      response.redirected ||
      (response.status >= 300 && response.status < 400)
    )
      throw new Error(
        `Redirects are not allowed for ${new URL(url).pathname}.`,
      );
    return response;
  };

  if (!demo) {
    const url = `https://${config.rpId}/.well-known/apple-app-site-association`;
    const response = await request(url);
    if (response.status !== 200 || !isJson(response, { association: true }))
      throw new Error(
        `Association file must return public HTTP 200 application/json without redirects; received ${response.status}.`,
      );
    const association = await json(response, "Association file");
    if (
      !Array.isArray(association.webcredentials?.apps) ||
      !association.webcredentials.apps.every(
        (id) => typeof id === "string" && applicationIdPattern.test(id),
      ) ||
      !association.webcredentials.apps.includes(app)
    )
      throw new Error(
        `Association file is missing the approved app ${app} or contains invalid app identifiers.`,
      );
    if (persistent) {
      const head = await request(url, { method: "HEAD" });
      if (head.status !== 200 || !isJson(head, { association: true }))
        throw new Error(
          "Association HEAD request must be publicly reachable as JSON.",
        );
    }
  }

  const preflight = await request(
    `${config.apiOrigin}/api/auth/webauthn/login/options`,
    {
      method: "OPTIONS",
      headers: {
        Origin: nativeOrigin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": demo
          ? "authorization,content-type,x-bitstockerz-beta-key"
          : "authorization,content-type",
      },
    },
  );
  if (!preflight.ok)
    throw new Error(
      "API preflight failed. Check native CORS and the private-beta gateway.",
    );
  assertNativeCors(preflight, "API preflight");
  const allowed =
    preflight.headers
      .get("access-control-allow-headers")
      ?.toLowerCase()
      .split(",")
      .map((value) => value.trim()) ?? [];
  if (
    !allowed.includes("authorization") ||
    !allowed.includes("content-type") ||
    (demo && !allowed.includes("x-bitstockerz-beta-key"))
  )
    throw new Error("API preflight does not allow the required headers.");
  if (persistent) {
    const methods =
      preflight.headers
        .get("access-control-allow-methods")
        ?.toUpperCase()
        .split(",")
        .map((value) => value.trim()) ?? [];
    if (!methods.includes("POST"))
      throw new Error("API preflight does not allow POST.");
    const otherOrigin = "https://unapproved-native-origin.example.invalid";
    const denied = await request(
      `${config.apiOrigin}/api/auth/webauthn/login/options`,
      {
        method: "OPTIONS",
        headers: {
          Origin: otherOrigin,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type",
        },
      },
    );
    if (
      [otherOrigin, "*"].includes(
        denied.headers.get("access-control-allow-origin"),
      )
    )
      throw new Error("API CORS permits an unapproved origin.");
  }

  const health = await request(
    `${config.apiOrigin}/api/health/ready`,
    persistent ? { headers: { Origin: nativeOrigin } } : {},
  );
  const readiness = await json(health, "API readiness");
  if (health.status !== 200 || readiness.ready !== true)
    throw new Error("API readiness check failed.");
  if (persistent) {
    assertNativeCors(health, "API readiness");
    if (readiness.checks?.database?.status !== "up")
      throw new Error("Persistent API readiness requires database status up.");

    const headers = {
      Origin: nativeOrigin,
      "Content-Type": "application/json",
    };
    const body = JSON.stringify({
      email: `native-domain-check-${probeId}@example.invalid`,
    });
    // This route-specific rejection proves the request passed the global beta
    // perimeter. A generic gateway 401/403 or an HTML login page is insufficient.
    const login = await request(
      `${config.apiOrigin}/api/auth/webauthn/login/options`,
      { method: "POST", headers, body },
    );
    assertNativeCors(login, "Passkey login bootstrap");
    const loginProblem = await json(login, "Passkey login bootstrap");
    if (
      login.status !== 401 ||
      loginProblem.code !== "UNAUTHORIZED" ||
      loginProblem.detail !== "No passkey account found for this email."
    )
      throw new Error(
        "Passkey login bootstrap is not reachable through the mobile admission policy (expected the nonexistent-account rejection).",
      );

    const registration = await request(
      `${config.apiOrigin}/api/auth/webauthn/register/options`,
      { method: "POST", headers, body },
    );
    assertNativeCors(registration, "Passkey enrollment bootstrap");
    const registrationProblem = await json(
      registration,
      "Passkey enrollment bootstrap",
    );
    if (
      registration.status !== 401 ||
      registrationProblem.code !== "UNAUTHORIZED" ||
      registrationProblem.detail !== "Mobile beta access is unavailable."
    )
      throw new Error(
        "Passkey enrollment must reject a missing invitation through mobile admission.",
      );

    for (const [path, method] of [
      ["/api/auth/me", "GET"],
      ["/api/jobs", "POST"],
      ["/api/auth/providers", "GET"],
    ]) {
      const response = await request(`${config.apiOrigin}${path}`, {
        method,
        headers,
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      assertNativeCors(response, "Protected API route");
      const problem = await json(response, "Protected API route");
      if (
        ![401, 403].includes(response.status) ||
        !["UNAUTHORIZED", "FORBIDDEN"].includes(problem.code)
      )
        throw new Error(
          `Unauthenticated requests must be rejected at ${path}.`,
        );
    }
    return { mode: config.mode, applicationId: app, persistent: true };
  }

  if (demo) {
    const blocked = await request(`${config.apiOrigin}/api/auth/providers`);
    if (blocked.status !== 401)
      throw new Error(
        "Demo API must reject requests without its disposable access key",
      );
  }
  const providers = await request(`${config.apiOrigin}/api/auth/providers`, {
    headers: demo ? { "x-bitstockerz-beta-key": config.demoAccessKey } : {},
  });
  if (!providers.ok || !isJson(providers))
    throw new Error(
      "The API authentication routes are not reachable from the app. Check deployment protection and the private-beta gateway; do not embed its key.",
    );
  return { mode: config.mode, applicationId: app, persistent: false };
}

async function main(args) {
  const { values } = parseArgs({
    args,
    options: { "application-id": { type: "string" } },
  });
  const config = JSON.parse(
    readFileSync(
      new URL("../../apps/web/.ios-prototype.local.json", import.meta.url),
      "utf8",
    ),
  );
  const result = await checkDomain(config, {
    applicationId: values["application-id"],
  });
  console.log(
    result.persistent
      ? "Public Apple association, persistent readiness, exact native CORS, reachable passkey bootstrap, and unauthenticated access rejection checks passed."
      : "API readiness, authentication-route access, and native CORS checks passed.",
  );
  console.log(
    config.mode === "device-demo"
      ? "Personal Team demo access gate verified. Native passkeys are deferred."
      : "Now verify signing, Apple domain association, and passkey registration/login on the iPhone. These HTTP checks do not prove native cryptography, invitation redemption, ownership isolation, or restart persistence.",
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
