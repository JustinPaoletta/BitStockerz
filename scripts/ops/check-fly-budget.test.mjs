import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  checkInventory,
  checkPlan,
  runCheck,
  usageReport,
} from "./check-fly-budget.mjs";

const app = "test-api";
const plan = {
  app,
  primary_region: "sjc",
  vm: [{ size: "shared-cpu-1x", cpus: 1, cpu_kind: "shared", memory: "512mb" }],
  http_service: {
    processes: ["app"],
    auto_stop_machines: true,
    auto_start_machines: true,
    min_machines_running: 0,
  },
  env: {
    PRIVATE_BETA_MOBILE_ENABLED: "true",
    INGESTION_SCHEDULER_ENABLED: "false",
    MARKET_DATA_LIVE_ENABLED: "false",
    AI_ENABLED: "false",
  },
};
const machine = {
  region: "sjc",
  state: "stopped",
  config: {
    guest: { cpus: 1, cpu_kind: "shared", memory_mb: 512 },
    metadata: { fly_process_group: "app" },
    env: { PRIVATE_BETA_MOBILE_ENABLED: "true" },
    services: [{ autostart: true, autostop: "stop" }],
  },
};
const ips = [{ Type: "shared_v4" }, { Type: "v6" }];

test("staging can sleep only with scheduled imports, live data and AI off", () => {
  assert.equal(checkPlan(plan, app, "staging"), null);
  for (const key of Object.keys(plan.env)) {
    const changed = structuredClone(plan);
    changed.env[key] = plan.env[key] === "true" ? "false" : "true";
    assert.ok(checkPlan(changed, app, "staging"));
  }
  for (const [key, value] of Object.entries({
    auto_stop_machines: false,
    auto_start_machines: false,
    min_machines_running: 1,
    processes: ["app", "worker"],
  })) {
    const changed = structuredClone(plan);
    changed.http_service[key] = value;
    assert.ok(checkPlan(changed, app, "staging"));
  }
  const production = structuredClone(plan);
  delete production.env.PRIVATE_BETA_MOBILE_ENABLED;
  production.http_service.auto_stop_machines = false;
  production.http_service.min_machines_running = 1;
  assert.equal(checkPlan(production, app, "production"), null);
  assert.ok(checkPlan(plan, app, "production"));
});

test("reject scope and size drift before any live calls", () => {
  for (const edit of [
    { app: "wrong" },
    { primary_region: "other" },
    { mounts: [{}] },
    { processes: { worker: "run" } },
    { deploy: { release_command: "worker" } },
    { vm: [...plan.vm, ...plan.vm] },
    ...[
      { memory: "1gb" },
      { memory_mb: 1024 },
      { max_memory_mb: 2048 },
      { cpus: 2 },
      { cpu_kind: "performance" },
      { size: "shared-cpu-2x" },
    ].map((change) => ({ vm: [{ ...plan.vm[0], ...change }] })),
  ]) {
    const result = runCheck(
      ["before", "staging", "test.toml"],
      app,
      ([key]) => {
        assert.equal(key, "config");
        return { ...plan, ...edit };
      },
    );
    assert.equal(result.issue, "UNEXPECTED_FLY_PLAN");
  }
});

test("only an empty first deployment or one matching machine passes", () => {
  const before = (machines, volumes = [], addresses = ips) =>
    checkInventory(machines, volumes, addresses, "before", "staging");
  assert.equal(before([], [], []), null);
  assert.equal(before([machine]), null);
  assert.equal(checkInventory([machine], [], ips, "after", "staging"), null);
  assert.ok(checkInventory([], [], ips, "after", "staging"));
  assert.ok(checkInventory([machine], [], ips, "before", "production"));
  for (const inventory of [
    null,
    {},
    [null],
    [machine, machine],
    [{ ...machine, region: "xxx" }],
  ])
    assert.ok(before(inventory));
  for (const edit of [
    { metadata: {} },
    { mounts: [{}] },
    { env: {} },
    ...[
      { memory_mb: 1024 },
      { cpu_kind: "performance" },
      { cpus: 2 },
      { max_memory_mb: 1024 },
    ].map((change) => ({ guest: { ...machine.config.guest, ...change } })),
  ])
    assert.ok(before([{ ...machine, config: { ...machine.config, ...edit } }]));
  assert.ok(before([], [{}]));
  for (const Type of ["v4", "egress_v4", "egress_v6", undefined])
    assert.ok(before([], [], [{ Type }]));
  const awake = structuredClone(machine);
  awake.config.services[0].autostop = "off";
  assert.ok(checkInventory([awake], [], ips, "after", "staging"));
});

test("deployment reads only the target inventory and never needs billing access", () => {
  const calls = [];
  const result = runCheck(["after", "staging", "test.toml"], app, (args) => {
    calls.push(args);
    return { config: plan, machine: [machine], ips, volumes: [] }[args[0]];
  });
  assert.equal(result.issue, null);
  assert.deepEqual(calls, [
    ["config", "show", "--local", "--config", "test.toml"],
    ...["machine", "volumes", "ips"].map((k) => [
      k,
      "list",
      "--app",
      app,
      "--json",
    ]),
  ]);
  assert.throws(() =>
    runCheck(["before", "staging", "test.toml"], app, () => {
      throw new Error("unavailable");
    }),
  );
  assert.ok(runCheck(["typo"], app).issue);
});

test("owner usage reads unfiltered totals and warns before the strict $5 boundary", () => {
  const billing = {
    organization: "owner",
    card_on_file: false,
    billed_by_parent: false,
    plan: "Developer Plan",
    spend_alert: { amount_cents: 400 },
  };
  const usage = {
    organization: "owner",
    usage_cents: 0,
    filter: { service: null, app: null, sprite: null },
    group_by: "service",
  };
  for (const [amount, status] of [
    [0, "BELOW_WARNING"],
    [359.99, "BELOW_WARNING"],
    [360, "CHECK_FORECAST"],
    [400, "PAUSE_AND_REVIEW"],
    [499.99, "PAUSE_AND_REVIEW"],
    [500, "WAIVER_THRESHOLD_REACHED"],
    [800, "WAIVER_THRESHOLD_REACHED"],
  ]) {
    const result = runCheck(["usage"], null, (args) =>
      args.includes("usage") ? { ...usage, usage_cents: amount } : billing,
    );
    assert.equal(result.report.status, status);
    assert.equal(result.report.alertDollars, 4);
    assert.equal(Boolean(result.issue), amount >= 400);
  }
  for (const patch of [
    { usage_cents: null },
    { usage_cents: -2 },
    { filter: { app: "only-one" } },
    { organization: "different" },
  ])
    assert.throws(() => usageReport({ ...usage, ...patch }, billing));
});

test("active billing reads usage before credits even when the amount due is zero", () => {
  const result = runCheck(["usage"], null, (args) => {
    assert.deepEqual(args, ["billing", "-o", "personal", "--json"]);
    return {
      organization: "owner",
      card_on_file: true,
      billed_by_parent: false,
      period: {
        start: "2026-12-01",
        end: "2027-01-01",
        usage_cents: 411,
        total_cents: 0,
      },
      spend_alert: { amount_cents: 400 },
    };
  });
  assert.equal(result.report.usageBeforeCreditsUSD, 4.11);
  assert.equal(result.issue, "PAUSE_AND_REVIEW");
});

test("workflows check before migration and after deployment and keep staging read-only by default", () => {
  for (const [file, stage] of [
    ["deploy-staging-api", "staging"],
    ["deploy", "production"],
  ]) {
    const text = readFileSync(
      new URL("../../.github/workflows/" + file + ".yml", import.meta.url),
      "utf8",
    );
    const before = text.indexOf("check-fly-budget.mjs before " + stage);
    const after = text.indexOf("check-fly-budget.mjs after " + stage);
    assert.ok(before > 0 && before < text.indexOf("npx prisma migrate deploy"));
    assert.ok(after > text.indexOf("flyctl deploy "));
    assert.match(text, /group: bitstockerz-fly-api/);
    assert.match(text, /--ha=false --strategy immediate/);
    if (stage === "staging") {
      assert.match(text, /type: boolean\s+default: false/);
      assert.ok(text.indexOf("SHOW SESSION STATUS") > before);
      assert.match(
        text,
        /if \[ "\$APPLY_MIGRATIONS" != "true" \]; then[\s\S]*exit 0\s+fi\s+npx prisma migrate deploy/,
      );
      assert.equal(text.match(/if: inputs\.deploy/g)?.length, 4);
    }
  }
});
