const { execFileSync, spawn } = require("node:child_process");
const { acceptanceSsh, acceptanceTarget } = require("./acceptance-target.cjs");

/** Select the fixture container before the suite creates accounts or launches a browser. */
function browserFixtureProcess(env, inspect = (name, format) =>
  execFileSync("docker", ["inspect", "--format", format, name], { encoding: "utf8", windowsHide: true }).trim()) {
  if (!env.FLOW_ACCEPTANCE_LOCAL_CONTAINER) {
    const { key, target, app } = acceptanceSsh(env);
    return () => spawn("ssh", ["-i", key, "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
      target, "sudo -n docker exec -i " + app + " node --input-type=module -"], { windowsHide: true });
  }
  const url = new URL(acceptanceTarget(env));
  const container = env.FLOW_ACCEPTANCE_LOCAL_CONTAINER;
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(container)) {
    throw new Error("Local browser fixtures require a named loopback acceptance container");
  }
  const labels = JSON.parse(inspect(container, "{{json .Config.Labels}}"));
  const ports = JSON.parse(inspect(container, "{{json .NetworkSettings.Ports}}"))?.["3000/tcp"];
  if (labels?.["org.flow-ai-engine.acceptance"] !== "true" || labels["com.docker.compose.service"] !== "app" ||
      ports?.length !== 1 || ports[0].HostIp !== url.hostname || ports[0].HostPort !== (url.port || "80")) {
    throw new Error("Local fixture container must be the acceptance app serving the confirmed origin");
  }
  return () => spawn("docker", ["exec", "-i", container, "node", "--input-type=module", "-"], { windowsHide: true });
}

module.exports = { browserFixtureProcess };
