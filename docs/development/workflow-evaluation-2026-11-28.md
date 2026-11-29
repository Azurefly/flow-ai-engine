# 线上评估整改范围

评估基线为 2026 年 11 月 28 日提供的实测报告和仓库提交 `ea40095`。报告中的项目、实例和生产账号仅用于理解现象。回归使用自建样本。

| 优先级 | 已确认的用户问题 | 本次改动及验收入口 |
| --- | --- | --- |
| P0 | 项目内置函数建好后，资源中心只有删除操作 | 有编辑权限的成员可审核启用或停用，画布重新读取可用函数。仅登记的函数保留元数据。[真实资源回归](../../server/p2-resource-dataflow.integration.test.ts) |
| P0 | 助手无法表达退回、多结果、持久子流程、双表关联，工具未创建时仍可能自报成功 | 将草稿模式与编译独立为模块，分别验证三个复杂图。提案沿用项目权限、资源就绪与签署检查，真实创建仍需用户确认及回执。[草稿](../../server/assistant-tools.test.ts) · [会话](../../server/assistant-runtime.test.ts) |
| P1 | 内联样本只能录一行，筛选缺少条件，派生金额需要在引擎外计算 | 首行和 JSON 数组可合计录入 200 行。筛选支持比较符及 AND/OR，派生可选两列四则运算和文本拼接。旧字面表达式按原义执行。[样本](../../shared/resource-sample.test.ts) · [算子](../../shared/dataflow-expressions.test.ts) |
| P1 | 版本下拉提示错误、流程代号正则报错、数字输入清空跳回文字、助手挡住操作区 | 资源版本使用专属提示，修正浏览器正则和数字编辑状态，助手入口移至顶部。同步子流程显示不兼容原因，兼容节点可按类别或搜索添加，预检和小地图适配深色主题。 |
| P1 | 单出口节点可拖回自身 | 画布限制单出口自环，服务端执行预检拦截没有出口的有界自环。保留条件重试以及数据流程从开始节点读取多个输入。[画布](../../server/workflow-canvas-connections.test.ts) · [循环](../../server/workflow-loop-validation.test.ts) |

## 11 月 29 日补充验收

| 范围 | 已实现的行为与复验入口 |
| --- | --- |
| 密集编辑 | 预检与命令共用紧凑的状态区，错误可定位到节点或连线。检查器最小化时仍可在画布删除连线并撤销。在 1280×800 的 Edge 中，编辑、预检失败、全屏、只读分别测得 538、538、739、520 像素。[浏览器用例](../../scripts/evaluation-editor-acceptance.cjs) |
| 节点选择与配置 | 状态流、控制流和数据流各有 15、15、20 个入口。按注册表去重是 33 种。浏览器逐一打开全部检查器，并操作键盘页签、关联输入提示、暗色小地图和紧凑模式连线工具。预算可直接输入货币金额，结构化模型输出可逐项配置字段。[节点目录](../../shared/workflow-node-contract.ts) · [编辑控件](../../client/src/components/editor-controls.test.tsx) |
| 宽屏工作区 | 六个业务页面共用响应式页边距。验收在 390、1280、1920、2560 像素下测量正文两侧的真实距离和横向溢出。[宽度测量](../../scripts/workspace-layout-checks.cjs) |
| 数据量与恢复 | 单个数据源支持 10,000 行。大结果以带索引及校验的 NDJSON 放在持久卷中，运行详情按权限分页。MySQL 回归从第 9,999 行读到第 10,000 行，聚合为 4,398,975。模拟 SQL 节点提交后 Worker 中断，再次领取原任务可复用既有数据。[真实数据库回归](../../server/p2-resource-dataflow.integration.test.ts) · [文件完整性与留存](../../server/dataflow-artifact-store.test.ts) |
| 多副本部署 | Web 提供网页和 API，独立 Worker 处理持久作业。两个迁移进程通过 MySQL 命名锁串行执行，登录失败窗口由所有 Web 副本共享。Web 依据同版本 Worker 心跳报告就绪。独立 Compose 演练中停掉最后一个 Worker 后就绪接口返回 503，恢复 Worker 后 Web 自行恢复就绪。[部署与恢复](../deployment-linux-docker.md) · [共享限流](../../server/login-rate-limit.integration.test.ts) |
| 测试与代码结构 | 节点字段编辑、账号管理、模型节点执行、系统配置和数据流执行已从宿主模块拆出。组件测试挂载真实 React 与查询层，模拟服务端回执，覆盖确认、失权、重试和保留输入。CI 也通过应用入口打开画布和六个工作区。历史用例与脚本移至 `tests/`。[界面交互](../../tests/functional/console-interactions.functional.test.tsx) · [审核与快照](../../client/src/components/workflow-governance.test.tsx) |
| 模型验收 | 回合按请求推送 SSE 进度，断线后可跟上原任务。复杂建流验收分别核对提案、人工确认后的流程 ID、编译结果与真实运行终态；供应商限流以原回执登记。[助手验收](assistant-review.md#回合进度与建流恢复) |
| 商业使用 | 已按项目所有者的决定保留当前许可。商业交付及企业内部经营、生产和管理使用均需事先取得书面授权。[许可原文](../../LICENSE) |

## 补测发现的问题

- 双管理员拿着同一版本同时提交角色配置时，应有一方成功，另一方收到 409 并保留填写。删除角色成功后，角色详情应随之关闭。[角色并发](../../scripts/custom-role-concurrency-acceptance.cjs)
- 在资源和系统设置填到一半时发起退出，选择继续编辑应保留填写并将焦点还给账户菜单。设置操作栏在桌面双列布局下随正文对齐，顶栏布局下占用正常内容宽度。[资源填写](../../scripts/resource-draft-acceptance.cjs) · [设置草稿](../../scripts/system-settings-draft-acceptance.cjs)
- 窄屏编辑节点时，保存状态变化应保持命令栏高度稳定。检查存量配置按需加载，模块请求失败后可关闭提示并继续原先的画布填写。[编辑器](../../scripts/editor-workspace-acceptance.cjs) · [存量配置检查](../../scripts/dataflow-config-conversion-acceptance.cjs)
- Windows 本机 Docker 测试库的回拨会影响即时授权和作业领取。使用回环隔离的 Windows 原生 MySQL 8.4 重跑完整集成套件，两次均通过 90 项测试，数据库时钟持续向前。[测试入口](../../scripts/test-mysql-windows.mjs)
