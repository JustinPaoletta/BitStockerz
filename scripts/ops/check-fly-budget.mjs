import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

// Only the signed-in owner needs billing access. CI uses an app-scoped token.
function readFly(args) {
  const result = spawnSync("flyctl", args, {
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error();
  return JSON.parse(result.stdout);
}

export function usageReport(usage, billing) {
  const cents = billing.period ? billing.period.usage_cents : usage.usage_cents;
  if (
    !Number.isFinite(cents) ||
    cents < 0 ||
    !billing.organization ||
    billing.billed_by_parent !== false ||
    typeof billing.card_on_file !== "boolean"
  )
    throw new Error();
  if (
    !billing.period &&
    (billing.organization !== usage.organization ||
      usage.group_by !== "service" ||
      !usage.filter ||
      Object.values(usage.filter).some((v) => v !== null))
  )
    throw new Error();
  return {
    period: billing.period
      ? [billing.period.start, billing.period.end]
      : [usage.start_date, usage.end_date],
    plan: billing.plan,
    cardOnFile: billing.card_on_file,
    alertDollars:
      billing.spend_alert?.amount_cents != null
        ? billing.spend_alert.amount_cents / 100
        : null,
    usageBeforeCreditsUSD: cents / 100,
    status:
      cents >= 500
        ? "WAIVER_THRESHOLD_REACHED"
        : cents >= 400
          ? "PAUSE_AND_REVIEW"
          : cents >= 360
            ? "CHECK_FORECAST"
            : "BELOW_WARNING",
  };
}

// flyctl v0.5.37 serializes "stop" as true when showing local TOML as JSON.
export function checkPlan(config, app, stage) {
  const http = config?.http_service;
  const vm = config?.vm?.[0];
  if (
    !app ||
    config?.app !== app ||
    config.primary_region !== "sjc" ||
    config.processes ||
    config.mounts ||
    config.services ||
    config.deploy?.release_command ||
    http?.processes?.length !== 1 ||
    http.processes[0] !== "app" ||
    !Array.isArray(config.vm) ||
    config.vm.length !== 1 ||
    vm?.size !== "shared-cpu-1x" ||
    vm.cpus !== 1 ||
    vm.cpu_kind !== "shared" ||
    vm.memory !== "512mb" ||
    vm.memory_mb != null ||
    vm.max_memory_mb != null
  )
    return "UNEXPECTED_FLY_PLAN";
  if (stage === "staging") {
    if (
      ![true, "stop"].includes(http.auto_stop_machines) ||
      http.auto_start_machines !== true ||
      http.min_machines_running !== 0 ||
      config.env?.PRIVATE_BETA_MOBILE_ENABLED !== "true" ||
      config.env?.INGESTION_SCHEDULER_ENABLED !== "false" ||
      config.env.MARKET_DATA_LIVE_ENABLED !== "false" ||
      config.env.AI_ENABLED !== "false"
    )
      return "UNEXPECTED_STAGING_SETTINGS";
  } else if (
    stage !== "production" ||
    config.env?.PRIVATE_BETA_MOBILE_ENABLED === "true" ||
    http.min_machines_running !== 1 ||
    ![false, "off"].includes(http.auto_stop_machines)
  )
    return "UNEXPECTED_PRODUCTION_SETTINGS";
  return null;
}

export function checkInventory(machines, volumes, ips, phase, stage) {
  if (![machines, volumes, ips].every(Array.isArray))
    return "INVALID_INVENTORY";
  if (volumes.length) return "FLY_VOLUME_FOUND";
  if (
    ips.some(
      (ip) => !["shared_v4", "v6", "private_v6"].includes(ip?.Type ?? ip?.type),
    )
  )
    return "REVIEW_FLY_IP_COST";
  if (phase === "before" && !machines.length) return null;
  if (machines.length !== 1) return "EXPECTED_ONE_MACHINE";
  const machine = machines[0];
  const config = machine?.config;
  const guest = config?.guest;
  if (
    machine?.region !== "sjc" ||
    guest?.cpu_kind !== "shared" ||
    guest.cpus !== 1 ||
    guest.memory_mb !== 512 ||
    (guest.max_memory_mb ?? 0) > 512 ||
    config.mounts?.length ||
    config.metadata?.fly_process_group !== "app"
  )
    return "UNEXPECTED_FLY_MACHINE";
  // Both workflows historically use the same hostname. Do not repurpose a live app.
  if (
    (config.env?.PRIVATE_BETA_MOBILE_ENABLED === "true") !==
    (stage === "staging")
  )
    return "FLY_ENVIRONMENT_MISMATCH";
  if (
    phase === "after" &&
    stage === "staging" &&
    (!config.services?.length ||
      config.services.some(
        (service) =>
          ![true, "stop"].includes(service.autostop) ||
          service.autostart !== true ||
          (service.min_machines_running ?? 0) !== 0,
      ))
  )
    return "STAGING_AUTOSTOP_NOT_CONFIRMED";
  return null;
}

export function runCheck(args, app, read = readFly) {
  const [phase, stage, path] = args;
  if (args.length === 1 && phase === "usage") {
    // The detailed usage endpoint can lag or time out after billing activation.
    // Prefer the organization-wide pre-credit total from the current invoice.
    const billing = read(["billing", "-o", "personal", "--json"]);
    const usage = billing.period
      ? null
      : read(["billing", "usage", "-o", "personal", "--json"]);
    const report = usageReport(usage, billing);
    return {
      report,
      issue: ["PAUSE_AND_REVIEW", "WAIVER_THRESHOLD_REACHED"].includes(
        report.status,
      )
        ? report.status
        : null,
    };
  }
  if (
    args.length !== 3 ||
    !["before", "after"].includes(phase) ||
    !["staging", "production"].includes(stage) ||
    !path ||
    !app
  )
    return { issue: "INVALID_ARGUMENTS" };
  const config = read(["config", "show", "--local", "--config", path]);
  const issue = checkPlan(config, app, stage);
  if (issue) return { issue };
  const list = (name) => read([name, "list", "--app", app, "--json"]);
  return {
    issue: checkInventory(
      list("machine"),
      list("volumes"),
      list("ips"),
      phase,
      stage,
    ),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const result = runCheck(process.argv.slice(2), process.env.FLY_APP_NAME);
    console.log(JSON.stringify(result, null, 2));
    if (result.issue) process.exitCode = 1;
  } catch {
    // Provider output may include configuration or credentials.
    console.error(
      "Fly check unavailable. Verify flyctl, sign-in, billing status and read access.",
    );
    process.exitCode = 2;
  }
}
