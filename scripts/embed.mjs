// Writes mod/collector_text.js from the collector, so the mod can install it on a machine.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "collector", "agent_map_collector.py"));
const version = /^VERSION\s*=\s*"([^"]+)"/m.exec(src.toString("utf8"))?.[1];
if (!version) throw new Error("VERSION not found in agent_map_collector.py");
writeFileSync(
  join(root, "mod", "collector_text.js"),
  `export const COLLECTOR_B64 = "${src.toString("base64")}";\nexport const COLLECTOR_VERSION = "${version}";\n`,
);
console.log(`embedded collector v${version} (${src.length} bytes)`);
