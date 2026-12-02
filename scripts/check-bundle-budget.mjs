import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";

const assetsDirectory = join(process.cwd(), "dist", "public", "assets");
const indexHtmlPath = join(process.cwd(), "dist", "public", "index.html");
const debugCollectorArtifact = join(
  process.cwd(),
  "dist",
  "public",
  "__manus__",
  "debug-collector.js"
);
const maxChunkBytes = 450 * 1024;
// Account status confirmation/recovery: 1422.16 KiB raw / 422.10 KiB gzip.
// Keep one-KiB headroom for this measured increment; chunk/HTML limits stay fixed.
// Project archive/restore and its history dialog add about 2.5 KiB gzip.
// Draft revision conflicts, export/reload recovery, and cancel-publish reconfirm add about 0.76 KiB gzip.
// Inline loop draft validation adds about 1.07 KiB raw / 0.38 KiB gzip.
// Task form trial preview and the shared task display contract add 2.53 KiB raw.
// Task opener lookup after nested dialogs adds about 0.23 KiB raw.
// Native schedule revisions, recovery actions and preset selection add < 1 KiB gzip.
// The resource center stays lazy loaded; per-chunk and HTML limits remain unchanged.
// Resource permission boundaries, recoverable forms and lazy loading add about 1.5 KiB gzip.
// Business and workflow pages no longer preload the resource-center module.
// Numeric input and draft-save validation: measured total about 1450.6 KiB raw / 434 KiB gzip.
// Keep the per-chunk and HTML limits unchanged, with bounded total headroom.
// Shared workspace styling and login introduction: 1451.33 KiB raw / 433.81 KiB gzip.
// Role presets, conflict recovery and draft protection: 1457.82 KiB raw / 436.07 KiB gzip.
// Workspace navigation/search, authorization relationships and context motion: 1471.83 / 441.61 KiB.
// Persistent settings drafts, diff/recovery actions and navigation guards: 1477.17 / 443.97 KiB.
// Lazy resource forms retain drafts through read failures/categories and guard exits: 1481.17 / 445.25 KiB.
// Account-scoped draft recovery through full-page unmounts: 1484.29 / 446.08 KiB.
// Response-loss recovery and shared creation receipts: 1487.59 / 447.49 KiB.
// Lazy review confirmation and compact snapshots: 1494.53 / 450.65 KiB.
// Publication policy guidance and retained drafts after unpublish: 1501.15 / 452.53 KiB.
// Private subflow snapshot guidance/recovery: measured 1506.57 / 454.01 KiB.
// Workflow view checks and retained drafts through access failures: about 1510 KiB raw / 455 KiB gzip.
// Project authorization drafts and submission protection: measured 1515.75 / 456.70 KiB.
// Lazy system-role forms add draft/configuration conflict protection; transfer cap stays 457 KiB.
// Organization snapshots/drafts and nonblocking recovery stay in lazy form code.
// The directory module shrinks from 51.87 to about 33 KiB; bounded total growth is < 5 KiB gzip.
// Lazy version restore confirmation with draft/publish choice: 1532.82 / 463.07 KiB.
// Creation/copy/archive dialogs load on demand; complete response-loss recovery adds ~4.96 KiB gzip.
// Measured 1542.35 / 468.03 KiB; retain one-KiB headroom and fixed per-chunk/HTML limits.
// Explicit dataflow conversion preview stays lazy: measured 1551.63 / 471.99 KiB.
// Keep bounded total headroom; individual chunks and the HTML shell retain their limits.
// Source capability hints and disabled resource choices: 1555.44 / 473.43 KiB.
// Explicit API Key management adds password entry, retained drafts and secure update/clear UX.
// Measured with shared-library/constant compaction: <1561 KiB raw / <477 KiB gzip.
// Department directory, aligned identity tables and recoverable account onboarding:
// previous release 1560.96 / 476.94 KiB; new UI adds about 11 / 5 KiB.
// Keep bounded total headroom; the 450 KiB per-chunk and HTML caps remain fixed.
// Paged role members and service-node sections: measured 1576.21 / 483.89 KiB.
// Visual node-value selection replaces raw template entry across existing editors.
// Measured increment is about 12 KiB raw / 4 KiB gzip; chunk and HTML caps stay fixed.
// Issue-triage fixes: catalog selection, governance form, input suggestions and guided navigation.
// Measured 1599.30 KiB raw / 491.76 KiB gzip; keep bounded headroom and existing chunk/HTML caps.
// Participant-state editor, example and per-person history: measured 1610.71 / 495.44 KiB.
// Composable personnel conditions: measured 1618.67 KiB raw / 497.71 KiB gzip.
// Dense graph navigation and on-demand configuration: 1621.01 KiB raw / 498.21 KiB gzip.
// Branch lists, single-condition editing and node summaries add about 11 KiB raw / 5 KiB gzip.
// Agent configuration, recoverable conversations and task links: 1652.74 KiB raw / 510.02 KiB gzip.
// Assistant version comparison, settings navigation and lazy canvas preview: 1656.3 KiB raw / 511.21 KiB gzip on Linux.
// CSV batch recovery, manual run receipts and paged assistant history: measured 1663.79 / 513.80 KiB with the node evidence view.
// Versioned connectors, durable subflows, directory import and assistant operations: 1688.58 / 522.52 KiB on Windows.
// Scoped proposal recovery, editable failed rows and editor run receipts: 1692.52 KiB raw / 523.83 KiB gzip.
// In-task progress, recoverable rejection and preserved input: 1692.84 KiB raw / 524.02 KiB gzip.
// Participant-route projection and shared canvas captions: about 1700 / 529.5 KiB.
// Contextual assistant shortcuts and default Agent controls: 1707.76 / 532.39 KiB on Windows.
// UDF approval, multi-row samples and structured filter/formula controls: 1717.80 / 535.55 KiB.
// The on-demand workflow scenario editor and review evidence bring the set to 1720.40 KiB.
// Linked child-run evidence in the scenario report measures 1721.36 KiB raw.
// Business-number configuration and exact lookup measure 1722.39 KiB raw.
// Running dashboard loads on demand; measured app total is about 1731 KiB raw.
const maxTotalBytes = 1_733 * 1024;
// A separate on-demand conversion dialog moves 3.5 kB off the initial canvas path.
// Workflow diagnostics, receiver selection and column suggestions measure 538.19 KiB.
// With workflow scenario editing and review evidence the compressed set is 545.51 KiB.
// The dashboard brings the compressed app set to about 549 KiB.
const maxTotalGzipBytes = 550 * 1024;
// The assistant loads its Markdown parser only when a reply is displayed.
const maxMarkdownBytes = 70 * 1024;
const maxMarkdownGzipBytes = 28 * 1024;
const maxHtmlBytes = 20 * 1024;

let assets;
try {
  assets = readdirSync(assetsDirectory).filter(file => file.endsWith(".js"));
} catch (error) {
  throw new Error(
    `Bundle budget cannot inspect ${assetsDirectory}: ${String(error)}`
  );
}

if (assets.length === 0) {
  throw new Error(
    `Bundle budget found no JavaScript assets in ${assetsDirectory}`
  );
}

let html;
try {
  html = readFileSync(indexHtmlPath, "utf8");
} catch (error) {
  throw new Error(
    `Bundle budget cannot inspect ${indexHtmlPath}: ${String(error)}`
  );
}

const htmlBytes = Buffer.byteLength(html, "utf8");
const sizes = assets
  .map(file => {
    const contents = readFileSync(join(assetsDirectory, file));
    try {
      execFileSync(process.execPath, ["--check", join(assetsDirectory, file)], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      const detail = String(error.stderr ?? "").split(/\r?\n/).find(line => line.startsWith("SyntaxError:"));
      throw new Error(`JavaScript syntax check failed: ${file}${detail ? ` (${detail})` : ""}`);
    }
    return {
      file,
      bytes: statSync(join(assetsDirectory, file)).size,
      gzipBytes: gzipSync(contents).length,
    };
  })
  .sort((left, right) => right.bytes - left.bytes);
const totalBytes = sizes.reduce((sum, asset) => sum + asset.bytes, 0);
const totalGzipBytes = sizes.reduce((sum, asset) => sum + asset.gzipBytes, 0);
const markdown = sizes.find(asset => /^assistant-markdown-[\w-]+\.js$/.test(asset.file));
const appBytes = totalBytes - (markdown?.bytes ?? 0);
const appGzipBytes = totalGzipBytes - (markdown?.gzipBytes ?? 0);
console.log(`JavaScript syntax verified: ${assets.length} modules`);
const oversized = sizes.filter(asset => asset.bytes > maxChunkBytes);

for (const asset of sizes) {
  console.log(`bundle ${asset.file}: ${(asset.bytes / 1024).toFixed(2)} KiB`);
}
console.log(`bundle total: ${(totalBytes / 1024).toFixed(2)} KiB`);
console.log(`bundle gzip total: ${(totalGzipBytes / 1024).toFixed(2)} KiB`);
if (markdown) console.log(`assistant Markdown: ${(markdown.bytes / 1024).toFixed(2)} KiB raw, ${(markdown.gzipBytes / 1024).toFixed(2)} KiB gzip`);
console.log(`HTML shell: ${(htmlBytes / 1024).toFixed(2)} KiB`);
console.log(
  `bundle budget: ${maxChunkBytes / 1024} KiB/chunk, app ${maxTotalBytes / 1024}/${maxTotalGzipBytes / 1024} KiB raw/gzip, optional Markdown ${maxMarkdownBytes / 1024}/${maxMarkdownGzipBytes / 1024} KiB raw/gzip, ${maxHtmlBytes / 1024} KiB HTML`
);

const details = oversized.map(
  asset => `${asset.file}=${(asset.bytes / 1024).toFixed(2)} KiB`
);
if (appBytes > maxTotalBytes || appGzipBytes > maxTotalGzipBytes)
  details.push(`app=${(appBytes / 1024).toFixed(2)}/${(appGzipBytes / 1024).toFixed(2)} KiB raw/gzip`);
if (markdown && (markdown.bytes > maxMarkdownBytes || markdown.gzipBytes > maxMarkdownGzipBytes))
  details.push(`Markdown=${(markdown.bytes / 1024).toFixed(2)}/${(markdown.gzipBytes / 1024).toFixed(2)} KiB raw/gzip`);
if (htmlBytes > maxHtmlBytes)
  details.push(`index.html=${(htmlBytes / 1024).toFixed(2)} KiB`);
if (html.includes('id="manus-runtime"'))
  details.push("production HTML includes the Manus editor runtime");
if (existsSync(debugCollectorArtifact))
  details.push("production assets include the Manus debug collector");

if (details.length > 0) {
  throw new Error(`Bundle budget exceeded: ${details.join(", ")}`);
}
