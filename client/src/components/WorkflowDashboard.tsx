import { useEffect, useRef, useState } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import { Activity, AlertTriangle, CheckCircle2, Maximize, Minimize, RefreshCw, Timer } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { dashboardPeriods, type DashboardPeriod, type DashboardScope } from "@shared/workflow-dashboard";
import { WORKBENCH_STATUS_LABELS } from "@shared/workbench-list-status";
import type { AppRouter } from "../../../server/routers";
import "./workflow-dashboard.css";

const numberFormat = new Intl.NumberFormat("zh-CN");
const dayFormat = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", timeZone: "UTC" });
const hourFormat = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const updatedFormat = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const typeNames = { state: "状态流程", control: "控制流程", data: "数据流程" } as const;
const chartNames = { total: "发起", success: "成功", failed: "失败" } as const;
const chartSeries = Object.keys(chartNames) as (keyof typeof chartNames)[];

export default function WorkflowDashboard({ scope, onScopeChange }: {
  scope: DashboardScope;
  onScopeChange: (scope: DashboardScope) => void;
}) {
  const [period, setPeriod] = useState<DashboardPeriod>("7d");
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const screen = useRef<HTMLElement>(null);
  const selectedProjectId = scope.scope === "project" ? scope.projectId : null;
  const query = trpc.workflow.dashboard.useQuery(
    scope.scope === "project" ? { scope: "project", projectId: scope.projectId, period } : { scope: scope.scope, period }, {
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    retry: false,
    gcTime: 0,
  });
  const data = query.isError ? undefined : query.data;
  const scopeValue = selectedProjectId ? `project:${selectedProjectId}` : scope.scope;
  const scopeLabel = selectedProjectId
    ? data?.projects.find(project => project.id === selectedProjectId)?.name
    : scope.scope === "system" ? "全系统" : "我的可见项目";

  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement === screen.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  async function toggleFullscreen() {
    setFullscreenError(false);
    try {
      if (document.fullscreenElement === screen.current) await document.exitFullscreen();
      else await screen.current?.requestFullscreen();
    } catch {
      setFullscreenError(true);
    }
  }

  return (
    <section ref={screen} className="workflow-dashboard" aria-label="运行大屏">
      <header className="workflow-dashboard__header">
        <div>
          <h1>运行大屏</h1>
          <p>{data ? `${scopeLabel} · 更新于 ${updatedFormat.format(new Date(data.updatedAt))}` : "流程运行概览"}</p>
        </div>
        <div className="workflow-dashboard__controls">
          <select aria-label="展示范围" value={scopeValue} disabled={!data} onChange={event => {
            const value = event.target.value;
            if (value.startsWith("project:")) onScopeChange({ scope: "project", projectId: value.slice(8) });
            else onScopeChange({ scope: value === "system" ? "system" : "mine" });
          }}>
            <option value="mine">我的可见项目</option>
            {data?.canViewSystem && <option value="system">全系统</option>}
            {!data && scope.scope !== "mine" && <option value={scopeValue}>所选范围</option>}
            {data?.projects.length ? (
              <optgroup label="按项目">
                {data.projects.map(project => (
                  <option key={project.id} value={`project:${project.id}`}>{project.name}{project.archived ? "（已归档）" : ""}</option>
                ))}
              </optgroup>
            ) : null}
          </select>
          <select aria-label="统计时段" value={period} onChange={event => setPeriod(event.target.value as DashboardPeriod)}>
            {Object.entries(dashboardPeriods).map(([value, config]) => <option key={value} value={value}>{config.label}</option>)}
          </select>
          <button type="button" aria-label="刷新数据" title="刷新数据" disabled={query.isFetching} onClick={() => void query.refetch()}>
            <RefreshCw size={16} />
          </button>
          {document.fullscreenEnabled && (
            <button type="button" aria-label={fullscreen ? "退出全屏" : "全屏展示"} title={fullscreen ? "退出全屏" : "全屏展示"} onClick={() => void toggleFullscreen()}>
              {fullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
            </button>
          )}
        </div>
      </header>
      {fullscreenError && <p className="workflow-dashboard__feedback" role="status">无法进入或退出全屏，请检查浏览器的全屏设置。</p>}
      {query.isError ? (
        <div className="workflow-dashboard__feedback" role="alert">
          <p>{query.error.data?.code === "FORBIDDEN" ? "当前账号没有此范围的查看权限。" : "暂时无法读取运行数据，请重试。"}</p>
          {scope.scope !== "mine" && <button type="button" onClick={() => onScopeChange({ scope: "mine" })}>返回我的可见项目</button>}
        </div>
      ) : data ? (
        <DashboardMetrics data={data} period={period} />
      ) : (
        <p className="workflow-dashboard__feedback" role="status">正在读取运行数据…</p>
      )}
    </section>
  );
}

type DashboardData = inferRouterOutputs<AppRouter>["workflow"]["dashboard"];

function DashboardMetrics({ data, period }: { data: DashboardData; period: DashboardPeriod }) {
  const { counts, total, types, trend, busiestProjects } = data;
  const kpis = [
    { label: "发起运行", value: total, icon: Activity, tone: "sky" },
    { label: "进行中", value: counts.queued + counts.running + counts.waiting, icon: Timer, tone: "violet" },
    { label: "运行成功", value: counts.success, icon: CheckCircle2, tone: "green" },
    { label: "失败或阻塞", value: counts.failed + counts.blocked, icon: AlertTriangle, tone: "amber" },
  ];
  const projectPeak = busiestProjects[0]?.total ?? 0;
  return (
    <>
      <div className="workflow-dashboard__kpis">
        {kpis.map(({ label, value, icon: Icon, tone }) => (
          <div className="workflow-dashboard__kpi" data-tone={tone} key={label}>
            <div><span>{label}</span><strong>{numberFormat.format(value)}</strong></div>
            <Icon size={22} aria-hidden="true" />
          </div>
        ))}
      </div>
      <div className="workflow-dashboard__grid">
        <section className="workflow-dashboard__panel">
          <div className="workflow-dashboard__panel-header">
            <h2>运行趋势{period !== "24h" && <small>UTC 日期</small>}</h2>
            <ul aria-label="图例" className="workflow-dashboard__legend">
              {Object.entries(chartNames).map(([key, name]) => <li key={key} data-series={key}>{name}</li>)}
            </ul>
          </div>
          {total
            ? <RunTrend samples={trend} hourly={period === "24h"} />
            : <p className="workflow-dashboard__empty">所选范围在该时段没有运行记录。</p>}
        </section>
        <section className="workflow-dashboard__panel">
          <h2>运行状态</h2>
          <dl className="workflow-dashboard__status">
            {Object.entries(counts).map(([status, count]) => (
              <div key={status}>
                <dt>{WORKBENCH_STATUS_LABELS[status]}</dt>
                <dd>{numberFormat.format(count)}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section className="workflow-dashboard__panel">
          <h2>项目运行量</h2>
          {busiestProjects.length ? (
            <ul className="workflow-dashboard__bars">
              {busiestProjects.map(project => (
                <li key={project.id ?? "unassigned"}>
                  <span title={project.name}>{project.name}</span><strong>{numberFormat.format(project.total)}</strong>
                  <div aria-hidden="true"><i style={{ width: `${project.total / projectPeak * 100}%` }} /></div>
                </li>
              ))}
            </ul>
          ) : <p className="workflow-dashboard__empty">暂无项目运行记录。</p>}
        </section>
        <section className="workflow-dashboard__panel">
          <h2>流程类型</h2>
          <ul className="workflow-dashboard__bars">
            {Object.entries(typeNames).map(([key, name]) => {
              const count = types[key as keyof typeof types];
              return (
                <li key={key}>
                  <span>{name}</span><strong>{numberFormat.format(count)}</strong>
                  <div aria-hidden="true"><i style={{ width: `${total ? count / total * 100 : 0}%` }} /></div>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </>
  );
}

function RunTrend({ samples, hourly }: { samples: DashboardData["trend"]; hourly: boolean }) {
  const axisStep = Math.max(1, Math.ceil(Math.max(...samples.map(sample => sample.total)) / 4));
  const ceiling = axisStep * 4;
  const sampleLabel = hourly ? hourFormat : dayFormat;
  const labelIndices = Array.from({ length: Math.min(5, samples.length) }, (_, index) =>
    Math.round(index * (samples.length - 1) / (Math.min(5, samples.length) - 1))
  );
  return (
    <div className="workflow-dashboard__trend">
      <div className="workflow-dashboard__scale" aria-hidden="true">
        {[4, 3, 2, 1, 0].map(step => <span key={step}>{numberFormat.format(step * axisStep)}</span>)}
      </div>
      <ul className="workflow-dashboard__chart" aria-label="按发起时间统计的运行趋势">
        {samples.map(sample => (
          <li key={sample.time} aria-label={`${sampleLabel.format(sample.time)}，发起 ${sample.total}，成功 ${sample.success}，失败 ${sample.failed}`}
            title={`${sampleLabel.format(sample.time)} · 发起 ${sample.total} · 成功 ${sample.success} · 失败 ${sample.failed}`}>
            {chartSeries.map(key => (
              <i key={key} data-series={key} aria-hidden="true" style={{ height: `${sample[key] / ceiling * 100}%` }} />
            ))}
          </li>
        ))}
      </ul>
      <div className="workflow-dashboard__dates" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${samples.length}, minmax(0, 1fr))` }}>
        {labelIndices.map(index => (
          <span key={index} style={{ gridColumn: index + 1 }}>{sampleLabel.format(samples[index].time)}</span>
        ))}
      </div>
    </div>
  );
}
