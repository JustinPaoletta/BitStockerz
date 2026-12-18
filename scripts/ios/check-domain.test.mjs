import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDomain } from "./check-domain.mjs";

const config = {
  mode: "staging",
  apiOrigin: "https://api.bitstockerz-fixture.com",
  rpId: "login.bitstockerz-fixture.com",
  bundleId: "com.bitstockerz.research.staging",
  teamId: "ABCDEFGHIJ",
  version: "0.1.0",
  buildNumber: "1",
  sourceRevision: "a".repeat(40),
  sourceDirty: true,
};
// The signed App ID prefix deliberately differs from the Apple Team ID.
const applicationId = "KLMNOPQRST.com.bitstockerz.research.staging";
const nativeOrigin = "capacitor://localhost";
const aasaPath = "/.well-known/apple-app-site-association";
const loginPath = "/api/auth/webauthn/login/options";
const registerPath = "/api/auth/webauthn/register/options";

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": nativeOrigin,
      ...headers,
    },
  });
}
function denied(detail = "Authentication is required.") {
  return json({ code: "UNAUTHORIZED", detail }, 401);
}
function preflight(headers = {}) {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": nativeOrigin,
      "Access-Control-Allow-Headers":
        "authorization,content-type,x-bitstockerz-beta-key",
      "Access-Control-Allow-Methods": "GET,HEAD,POST",
      ...headers,
    },
  });
}
function fixture(overrides = {}) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, init) => {
      const path = new URL(url).pathname;
      const method = init.method ?? "GET";
      const headers = new Headers(init.headers);
      calls.push({
        url,
        method,
        headers,
        body: init.body,
        redirect: init.redirect,
        credentials: init.credentials,
      });
      const key = `${method} ${path}`;
      const override = overrides[key];
      if (override) return override({ url, method, headers, body: init.body });
      if (path === aasaPath) {
        assert.equal(new URL(url).hostname, config.rpId);
        return method === "HEAD"
          ? new Response(null, {
              status: 200,
              headers: { "Content-Type": "application/json" },
            })
          : json({ webcredentials: { apps: [applicationId] } });
      }
      assert.equal(new URL(url).origin, config.apiOrigin);
      if (method === "OPTIONS")
        return headers.get("origin") === nativeOrigin
          ? preflight()
          : new Response(null, { status: 204 });
      if (path === "/api/health/ready")
        return json({ ready: true, checks: { database: { status: "up" } } });
      if (path === loginPath) {
        const body = JSON.parse(init.body);
        assert.match(
          body.email,
          /^native-domain-check-[a-zA-Z0-9-]+@example\.invalid$/,
        );
        return denied("No passkey account found for this email.");
      }
      if (path === registerPath)
        return denied("Mobile beta access is unavailable.");
      if (["/api/auth/me", "/api/auth/providers", "/api/jobs"].includes(path))
        return denied();
      throw new Error(`Unexpected probe: ${key}`);
    },
  };
}
function check(overrides = {}, patch = {}) {
  const host = fixture(overrides);
  return checkDomain(
    { ...config, ...patch },
    { ...host, applicationId, probeId: "fixture" },
  );
}

test("persistent checks use the signed App ID, reach admission bootstrap, and never send credentials", async () => {
  const host = fixture();
  const result = await checkDomain(config, {
    ...host,
    applicationId,
    probeId: "fixture",
  });
  assert.equal(result.applicationId, applicationId);
  assert.equal(result.persistent, true);
  assert.ok(
    host.calls.some(
      (c) => c.method === "HEAD" && new URL(c.url).pathname === aasaPath,
    ),
  );
  assert.ok(
    host.calls.some(
      (c) => c.method === "POST" && new URL(c.url).pathname === "/api/jobs",
    ),
  );
  for (const call of host.calls) {
    assert.equal(call.redirect, "manual");
    assert.equal(call.credentials, "omit");
    assert.equal(call.headers.has("authorization"), false);
    assert.equal(call.headers.has("x-bitstockerz-beta-key"), false);
  }
});

test("persistent checks require an explicit matching signed identity and stable release endpoints before contacting hosts", async () => {
  const host = fixture();
  await assert.rejects(
    checkDomain(config, host),
    /--application-id from the signed application-identifier/,
  );
  await assert.rejects(
    checkDomain(config, { ...host, applicationId: "KLMNOPQRST.com.other.app" }),
    /match the prepared app/,
  );
  await assert.rejects(
    checkDomain(
      { ...config, apiOrigin: "https://temporary.trycloudflare.com" },
      { ...host, applicationId },
    ),
    /stable public HTTPS/,
  );
  assert.equal(host.calls.length, 0);
});

test("association rejects wrong identities, wildcards, HTML gateways, redirects, and protected HEAD", async () => {
  for (const apps of [
    ["ABCDEFGHIJ.com.other.app"],
    [applicationId, "*.com.other.app"],
  ])
    await assert.rejects(
      check({ [`GET ${aasaPath}`]: () => json({ webcredentials: { apps } }) }),
      /approved app|invalid app identifiers/,
    );
  await assert.rejects(
    check({
      [`GET ${aasaPath}`]: () =>
        new Response("Sign in", { headers: { "Content-Type": "text/html" } }),
    }),
    /application\/json/,
  );
  await assert.rejects(
    check({
      [`GET ${aasaPath}`]: () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://login.bitstockerz-fixture.com/signin" },
        }),
    }),
    /Redirects are not allowed/,
  );
  await assert.rejects(
    check({ [`HEAD ${aasaPath}`]: () => denied() }),
    /HEAD request must be publicly reachable/,
  );
});

test("persistent readiness cannot pass with an unconfigured database or an unready service", async () => {
  await assert.rejects(
    check({
      "GET /api/health/ready": () =>
        json({
          ready: true,
          checks: { database: { status: "not_configured" } },
        }),
    }),
    /database status up/,
  );
  await assert.rejects(
    check({
      "GET /api/health/ready": () =>
        json({ ready: false, checks: { database: { status: "down" } } }, 503),
    }),
    /readiness check failed/,
  );
});

test("native CORS rejects wildcard, missing authorization, disallowed POST, and reflected foreign origins", async () => {
  const key = `OPTIONS ${loginPath}`;
  for (const [headers, error] of [
    [{ "Access-Control-Allow-Origin": "*" }, /allow exactly/],
    [{ "Access-Control-Allow-Headers": "content-type" }, /required headers/],
    [{ "Access-Control-Allow-Methods": "GET,HEAD" }, /does not allow POST/],
  ])
    await assert.rejects(check({ [key]: () => preflight(headers) }), error);
  await assert.rejects(
    check({
      [key]: ({ headers }) =>
        preflight({ "Access-Control-Allow-Origin": headers.get("origin") }),
    }),
    /unapproved origin/,
  );
  await assert.rejects(
    check({
      "GET /api/health/ready": () =>
        json({ ready: true, checks: { database: { status: "up" } } }, 200, {
          "Access-Control-Allow-Origin": "*",
        }),
    }),
    /allow exactly/,
  );
});

test("generic authentication gateways and non-route responses cannot establish mobile bootstrap reachability", async () => {
  const key = `POST ${loginPath}`;
  await assert.rejects(
    check({ [key]: () => denied() }),
    /not reachable through the mobile admission policy/,
  );
  await assert.rejects(
    check({
      [key]: () =>
        new Response("Sign in", {
          status: 403,
          headers: {
            "Content-Type": "text/html",
            "Access-Control-Allow-Origin": nativeOrigin,
          },
        }),
    }),
    /did not return JSON/,
  );
  for (const status of [400, 403, 404, 500])
    await assert.rejects(
      check({
        [key]: () =>
          json(
            {
              code: "UNAUTHORIZED",
              detail: "No passkey account found for this email.",
            },
            status,
          ),
      }),
      /not reachable through the mobile admission policy/,
    );
  await assert.rejects(
    check({ [key]: () => new Response(null, { status: 307 }) }),
    /Redirects are not allowed/,
  );
});

test("enrollment without an invitation and user/operator routes must stay protected", async () => {
  await assert.rejects(
    check({
      [`POST ${registerPath}`]: () => json({ challenge_id: "unexpected" }),
    }),
    /missing invitation/,
  );
  await assert.rejects(
    check({ [`POST ${registerPath}`]: () => denied() }),
    /missing invitation/,
  );
  for (const key of [
    "GET /api/auth/me",
    "POST /api/jobs",
    "GET /api/auth/providers",
  ])
    await assert.rejects(
      check({ [key]: () => json({ public: true }) }),
      /Unauthenticated requests must be rejected/,
    );
});

test("prototype device and demo checks retain their original authentication path", async () => {
  const prototypeId = "ABCDEFGHIJ.com.bitstockerz.research";
  const common = {
    apiOrigin: config.apiOrigin,
    rpId: config.rpId,
    teamId: config.teamId,
    bundleId: "com.bitstockerz.research",
  };
  for (const mode of ["device", "device-demo"]) {
    const seen = [];
    const demoAccessKey = "b".repeat(64);
    const fetchImpl = async (url, init) => {
      const path = new URL(url).pathname;
      const headers = new Headers(init.headers);
      seen.push({ path, headers });
      if (path === aasaPath)
        return json({ webcredentials: { apps: [prototypeId] } });
      if (init.method === "OPTIONS") return preflight();
      if (path === "/api/health/ready") return json({ ready: true });
      if (path === "/api/auth/providers")
        return mode === "device-demo" &&
          headers.get("x-bitstockerz-beta-key") !== demoAccessKey
          ? denied()
          : json({ providers: [] });
      throw new Error(`Unexpected prototype request ${path}`);
    };
    const result = await checkDomain(
      {
        ...common,
        mode,
        demoAccessKey: mode === "device-demo" ? demoAccessKey : undefined,
      },
      { fetchImpl },
    );
    assert.equal(result.persistent, false);
    assert.equal(
      seen.some((c) => c.path === aasaPath),
      mode === "device",
    );
    assert.equal(
      seen.filter((c) => c.path === "/api/auth/providers").length,
      mode === "device-demo" ? 2 : 1,
    );
  }
});
