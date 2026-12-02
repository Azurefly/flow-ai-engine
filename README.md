# Flow AI Engine

面向业务流程、自动化和数据处理的可视化引擎，支持人工办理、系统调用和 AI 助手。

[功能清单](docs/features.md) · [流程使用指南](docs/workflow-guide.md) · [下载发布包](https://github.com/Azurefly/flow-ai-engine/releases/latest) · [Docker 部署](docs/deployment-linux-docker.md)

## 控制台界面

![Flow AI Engine 业务中心](docs/images/workspace-home.png)

[登录页](docs/images/workspace-login.png) · [深色流程设计器](docs/images/workflow-editor.png) · [三类流程运行截图](docs/workflow-guide.md)

### 运行大屏

从「已启动流程 → 运行大屏」进入，也可在项目工作区打开。普通用户可查看单个授权项目或汇总可见项目，系统管理员可查看全系统。支持时段筛选、自动刷新和全屏，跟随控制台明暗主题。

[浅色截图](docs/images/workflow-dashboard-light.png) · [深色全屏截图](docs/images/workflow-dashboard-dark-fullscreen.png)（合成数据）

## 项目演示

### 设备报警处置主演示

用合成报警演练分级派发、人工处置与结案统计。[演练仓库](https://github.com/Azurefly/alarm-response-demo) · [对接说明](https://github.com/Azurefly/alarm-response-demo/blob/main/docs/flow-engine-integration.md) · [处置台截图](docs/images/alarm-demo-console.png)

### 请假审批辅助演示

在浏览器里模拟员工、直属上级和部门经理依次办理。[提交前截图](docs/images/leave-approval-start.png) · [审批完成截图](docs/images/leave-approval-complete.png) · [本机预览与发布](#本机预览与发布演示)

## 本机预览与发布演示

在仓库根目录用 PowerShell 执行。需 Node.js 22 和项目指定的 pnpm。

```powershell
pnpm install --frozen-lockfile
pnpm demo:build
pnpm demo:preview
```

[GitHub Pages 发布工作流](.github/workflows/demo-pages.yml) · [完整应用部署](docs/deployment-linux-docker.md)

## 模型服务配置

由管理员在「系统配置 → 模型服务」配置模型和凭据。恢复数据库时须保留对应的 `.llm-master-key`。

[助手使用与配置](docs/development/assistant-review.md) · [助手作业与运维](docs/development/optimization/G04-IMPLEMENTATION.md)

## 开发与验收

[开发索引](docs/development/INDEX.md) · [协作约定](Agent.md) · [发布验收记录](docs/development/optimization/PRODUCT-RELEASE.md) · [路由验收脚本](scripts/router-label-acceptance.mjs)（仅在专用验收环境运行）

### 仓库文件约定

临时测试产物存放在 `.cache/`。源码、迁移和长期维护文档随仓库保存。详见[提交约定](docs/development/contributing.md)。

## 许可与使用范围

采用[非商业使用许可](LICENSE)。商业集成、项目交付和企业实际经营使用须取得著作权人事先书面授权。
