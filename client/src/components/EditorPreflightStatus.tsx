import { ChevronDown } from "lucide-react";

export type CompileDiagnostic = {
  code: string;
  message: string;
  location: { kind: "definition" | "node" | "edge"; nodeId?: string; edgeId?: string; field?: string };
};

export type CompileCheckState = {
  status: "idle" | "checking" | "passed" | "failed";
  checkedAt?: number;
  message?: string;
};

type DiagnosticGraph = {
  nodes: { id: string; name: string }[];
  edges: { id: string; sourceNodeId: string; targetNodeId: string }[];
};

function locate(button: HTMLButtonElement, { nodeId, edgeId }: CompileDiagnostic["location"]) {
  const popup = button.closest("details");
  if (popup) popup.open = false;
  window.dispatchEvent(new CustomEvent("flow:focus-node", { detail: { nodeId, edgeId, focusInspector: true } }));
}

function locatorLabel({ nodeId, edgeId }: CompileDiagnostic["location"], graph?: DiagnosticGraph | null) {
  const nameOf = (id: string) => graph?.nodes.find(node => node.id === id)?.name.trim() || id;
  if (nodeId) return `节点 ${nameOf(nodeId)}`;
  const edge = graph?.edges.find(item => item.id === edgeId);
  return edge ? `连线 ${nameOf(edge.sourceNodeId)} → ${nameOf(edge.targetNodeId)}` : `连线 ${edgeId}`;
}

export function EditorPreflightStatus({ check, diagnostics, graph }: {
  check: CompileCheckState;
  diagnostics: CompileDiagnostic[];
  graph?: DiagnosticGraph | null;
}) {
  if (check.status === "idle") return null;
  const failed = check.status === "failed";
  const title = check.status === "checking" ? "正在预检流程" : check.status === "passed" ? "流程预检通过"
    : diagnostics.length ? "流程预检未通过" : "流程预检请求失败";
  const first = diagnostics.find(item => item.location.nodeId || item.location.edgeId);
  return (
    <div className="editor-preflight" data-result={check.status} aria-label="流程预检结果">
      <span className="sr-only" role={failed ? "alert" : "status"}>{title}{failed && diagnostics.length ? `，共 ${diagnostics.length} 项问题` : ""}</span>
      {failed ? <details className="editor-notice" name="editor-status">
        <summary><span>{title}</span><span>{diagnostics.length ? `${diagnostics.length} 项问题` : "查看原因"}</span><ChevronDown size={14} /></summary>
        <div>
          {first && <button type="button" className="underline" onClick={event => locate(event.currentTarget, first.location)}>定位第一项</button>}
          {diagnostics.length ? <ul className="grid gap-2">
            {diagnostics.map((item, i) => <li key={`${item.code}-${i}`} className="flex flex-wrap items-baseline gap-2">
              <code>{item.code}</code><span>{item.message}</span>
              {(item.location.nodeId || item.location.edgeId) && <button type="button" className="underline" onClick={event => locate(event.currentTarget, item.location)}>
                {locatorLabel(item.location, graph)}
              </button>}
            </li>)}
          </ul> : <p>{check.message || "编译服务未能完成本次检查。"}</p>}
        </div>
      </details> : <span className="editor-preflight-label" aria-hidden="true">{title}</span>}
    </div>
  );
}
