import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { dataflowResultPageSize } from "@shared/dataflow-result-preview";
import { DataflowResultTable } from "./DataflowResultTable";

export function DataflowArtifactTable({ projectId, runId, artifactId, title }: {
  projectId: string; runId: string; artifactId: string; title: string;
}) {
  const [page, setPage] = useState(0);
  const result = trpc.data.artifactRows.useQuery({ projectId, runId, artifactId, offset: page * dataflowResultPageSize, limit: dataflowResultPageSize });
  if (result.isError) return <p role="alert">结果读取失败。<button type="button" onClick={() => void result.refetch()}>重新读取</button></p>;
  if (!result.data) return <p role="status">正在读取第 {page + 1} 页结果…</p>;
  return <DataflowResultTable rows={result.data.rows} title={title} pagination={{ page, total: result.data.total, onPage: setPage }} />;
}
