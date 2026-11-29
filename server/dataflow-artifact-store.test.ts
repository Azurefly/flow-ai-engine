import { mkdtemp, open, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { artifactDirectory, collectOrphanDataflowFiles, needsDataflowFile, previewDataflowOutput, readDataflowRows, storeDataflowRows } from "./dataflow-artifact-store";

let directory: string;
const id = "test_dataset_001";
const rows = Array.from({ length: 1025 }, (_, i) => ({ name: "订单 " + i, note: "换行\n文字" }));
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "flow-artifact-"));
  vi.stubEnv("FLOW_ARTIFACT_DIR", directory);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

it("跨块翻页、完整恢复、空的末页以及宽行预览", async () => {
  const { index } = await storeDataflowRows(id, rows);
  expect(await readDataflowRows(id, index, rows.length, 254, 4)).toEqual(rows.slice(254, 258));
  expect(await readDataflowRows(id, index, rows.length)).toEqual(rows);
  expect(await readDataflowRows(id, index, rows.length, rows.length, 5)).toEqual([]);
  expect(previewDataflowOutput({ stage: "sql" }, id, rows)).toMatchObject({ rowCount: 1025, rows: rows.slice(0, 20), artifactId: id });
  const wide = [{ memo: "x".repeat(550000) }];
  expect(needsDataflowFile(wide)).toBe(true);
  expect(previewDataflowOutput({}, id, wide).rows).toEqual([]);
});

it("分块校验检测同长度损坏，已有文件不能覆盖", async () => {
  const { index } = await storeDataflowRows(id, rows);
  await expect(storeDataflowRows(id, [])).rejects.toMatchObject({ code: "EEXIST" });
  const file = await open(path.join(artifactDirectory(), id + ".ndjson"), "r+");
  try { await file.write(Buffer.from("X"), 0, 1, index.offsets[1] + 4); } finally { await file.close(); }
  await expect(readDataflowRows(id, index, rows.length, 300, 1)).rejects.toThrow("校验");
  await expect(readDataflowRows(id, index, rows.length)).rejects.toThrow("校验");
  await expect(readDataflowRows("missing_data_001", index, rows.length)).rejects.toMatchObject({ code: "ENOENT" });
});

it("只回收超过一天且未被数据库引用的引擎产物", async () => {
  const old = "old_orphan_00001", fresh = "new_orphan_00001";
  const file = (name: string) => path.join(artifactDirectory(), name);
  for (const item of [id, old, fresh]) await storeDataflowRows(item, rows.slice(0, 1));
  await writeFile(file("notes.txt"), "keep");
  for (const item of [id + ".ndjson", old + ".ndjson", "notes.txt"]) await utimes(file(item), new Date(0), new Date(0));
  const reference = vi.fn(async (item: string) => item === id);
  await collectOrphanDataflowFiles(reference);
  expect(reference.mock.calls.flat().sort()).toEqual([old, id].sort());
  await expect(readFile(file(old + ".ndjson"))).rejects.toMatchObject({ code: "ENOENT" });
  for (const item of [id + ".ndjson", fresh + ".ndjson", "notes.txt"]) expect((await readFile(file(item))).length).toBeGreaterThan(0);
});
