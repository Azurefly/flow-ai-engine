import { createHash } from "node:crypto";
import { mkdir, open, opendir, stat, unlink } from "node:fs/promises";
import path from "node:path";

type Row = Record<string, unknown>;
type Output = Record<string, unknown>;
export type ArtifactIndex = { sha256: string; offsets: number[]; hashes: string[] };
const chunkRows = 256;
const chunkDigest = (data: Buffer) => createHash("sha256").update(data).digest("hex");

export function artifactDirectory() {
  return path.resolve(process.env.FLOW_ARTIFACT_DIR || ".cache/dataflow-artifacts", "datasets");
}

function artifactPath(id: string) {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) throw new Error("数据产物标识无效。");
  return path.join(artifactDirectory(), id + ".ndjson");
}

export async function storeDataflowRows(id: string, rows: Row[]) {
  const file = artifactPath(id);
  await mkdir(path.dirname(file), { recursive: true });
  const handle = await open(file, "wx", 0o600);
  const hash = createHash("sha256");
  let bytes = 0;
  const offsets: number[] = [];
  const hashes: string[] = [];
  try {
    for (let start = 0; start < rows.length; start += chunkRows) {
      offsets.push(bytes);
      const data = Buffer.from(rows.slice(start, start + chunkRows).map(row => JSON.stringify(row) + "\n").join(""));
      bytes += data.length;
      hash.update(data);
      hashes.push(chunkDigest(data));
      await handle.writeFile(data);
    }
    await handle.sync();
  } catch (error) {
    await handle.close();
    await unlink(file);
    throw error;
  }
  await handle.close();
  if (process.platform !== "win32") {
    const directory = await open(path.dirname(file), "r");
    try { await directory.sync(); } finally { await directory.close(); }
  }
  return { bytes, index: { sha256: hash.digest("hex"), offsets, hashes } };
}

export async function readDataflowRows(id: string, index: ArtifactIndex, rowCount: number, offset = 0, limit = rowCount) {
  if (offset >= rowCount || !limit) return [];
  const chunks = Math.ceil(rowCount / chunkRows);
  if (index?.offsets?.length !== chunks || index.offsets[0] !== 0 || index.hashes?.length !== chunks) throw new Error("数据产物分块索引无效。");
  const file = await open(artifactPath(id), "r");
  const hash = offset === 0 && limit >= rowCount ? createHash("sha256") : undefined;
  const rows: Row[] = [];
  const end = Math.min(rowCount, offset + limit);
  try {
    const size = (await file.stat()).size;
    for (let chunk = Math.floor(offset / chunkRows); chunk * chunkRows < end; chunk++) {
      const start = index.offsets[chunk];
      const next = index.offsets[chunk + 1] ?? size;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(next) || start < 0 || next <= start || next > size) throw new Error("数据产物分块索引无效。");
      const bytes = Buffer.alloc(next - start);
      let read = 0;
      while (read < bytes.length) {
        const { bytesRead } = await file.read(bytes, read, bytes.length - read, start + read);
        if (!bytesRead) throw new Error("数据产物分块不完整。");
        read += bytesRead;
      }
      if (chunkDigest(bytes) !== index.hashes[chunk]) throw new Error("数据产物分块校验值不符。");
      hash?.update(bytes);
      const lines = bytes.toString("utf8").trimEnd().split("\n");
      if (lines.length !== Math.min(chunkRows, rowCount - chunk * chunkRows)) throw new Error("数据产物行数不符。");
      const from = Math.max(0, offset - chunk * chunkRows);
      const to = Math.min(lines.length, end - chunk * chunkRows);
      for (const line of lines.slice(from, to)) rows.push(JSON.parse(line));
    }
    if (rows.length !== end - offset || (hash && hash.digest("hex") !== index.sha256)) {
      throw new Error("数据产物行数或校验值不符。");
    }
    return rows;
  } finally {
    await file.close();
  }
}

export function needsDataflowFile(rows: Row[]) {
  if (rows.length > 1000) return true;
  let bytes = 0;
  return rows.some(row => (bytes += Buffer.byteLength(JSON.stringify(row)) + 1) > 512 * 1024);
}

export function sampleDataflowRows(rows: Row[]) {
  let bytes = 0;
  return rows.slice(0, 20).filter(row => (bytes += Buffer.byteLength(JSON.stringify(row)) + 1) <= 64 * 1024);
}

export function previewDataflowOutput(output: Output, id: string, rows: Row[]) {
  return { ...output, rows: sampleDataflowRows(rows), rowCount: rows.length, rowsTruncated: true, artifactId: id };
}

/** Only the dedicated dataset directory contains engine-owned immutable files. */
export async function collectOrphanDataflowFiles(isReferenced: (id: string) => Promise<boolean>, now = Date.now()) {
  const directory = await opendir(artifactDirectory()).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!directory) return;
  for await (const item of directory) {
    const match = /^([A-Za-z0-9_-]{16})\.ndjson$/.exec(item.name);
    if (!item.isFile() || !match) continue;
    const file = artifactPath(match[1]);
    try {
      if ((await stat(file)).mtimeMs < now - 86400000 && !await isReferenced(match[1])) await unlink(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
