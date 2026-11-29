import RoleAuthorizationPanel from "@/components/RoleAuthorizationPanel";
import { authorizationAuditActions, authorizationAuditCategories, auditDateBounds, type AuditCategory } from "@shared/role-audit-event";
import { IdentityDepartmentDirectory, type IdentityUnit } from "@/components/IdentityDepartmentDirectory";
import type { OrganizationTarget } from "@shared/organization-form";
import type { IdentityTab } from "@shared/console-route";
import { authorizationQueryPolicy } from "@shared/authorization-query-policy";
import { useContextReveal } from "@/hooks/useContextReveal";
import { AuthorizationDetailRefresh } from "@/components/AuthorizationDetailRefresh";
import { AccessRelationshipOverview, focusAccessGroup } from "@/components/AccessRelationshipOverview";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CreationDialog } from "@/components/CreationDialog";
import { useResourceDraftState, useResourceDraftPending } from "@/components/ResourceDraftSession";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { trpc } from "@/lib/trpc";
import ErrorBoundary from "@/components/ErrorBoundary";
import { CheckCircle2, ChevronDown, Eye, MoreHorizontal, Plus, Search, UsersRound, WandSparkles, X } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

// Reuse one static class token; emitted class values and handlers are unchanged.
export const mutedToneClass = "text-muted-foreground";

const OrganizationMutationDialog = lazy(() => import("@/components/OrganizationMutationDialog"));
const SystemRoleAssignmentDialog = lazy(() => import("@/components/SystemRoleAssignmentDialog"));
const CustomRoleDialog = lazy(() => import("@/components/CustomRoleDialog"));
const ResourceAccessDiagnosticDialog = lazy(() => import("@/components/ResourceAccessDiagnosticDialog"));

function formatTime(value: unknown) {
  if (!value) return "—";
  return new Date(String(value)).toLocaleString("zh-CN", { hour12: false });
}
const desktopFieldClass = "h-11 min-[1024px]:h-10";
const panelFooterClass = "flex items-center justify-between gap-2 border-t border-border px-3 py-2";
const panelClass = "min-w-0 overflow-hidden rounded-lg border border-border bg-card";
const identityCodeClass = "aiflow-type-meta mt-0.5 break-all font-mono text-foreground";
const searchIconClass = ("pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 " + mutedToneClass);
export const mutedMetaClass = ("text-xs " + mutedToneClass);
export const mutedTextClass = (mutedToneClass);
const compactFilterLabelClass = ("mb-1 block text-[10px] " + mutedToneClass + " min-[1024px]:hidden");
const emptyStateClass = ("p-8 text-center text-sm " + mutedToneClass);
const sectionTitleClass = "mb-2 font-semibold text-foreground";
const supportingTextClass = ("mt-1 break-words " + mutedToneClass);

type InternalUserForm = {
  username: string;
  name: string;
  password: string;
  email: string;
  role: "user" | "admin";
};

const internalAccountFields = [
  { key: "username", label: "用户名（3–64 位）", type: "text", placeholder: "字母开头，可含数字和 ._-", minLength: 3, maxLength: 64, pattern: "[A-Za-z][A-Za-z0-9._\\-]{2,63}" },
  { key: "name", label: "显示名称", type: "text", placeholder: "填写显示名称", maxLength: 160 },
  { key: "password", label: "初始密码（至少 12 位）", type: "password", placeholder: "包含字母和数字或符号", minLength: 12, maxLength: 256, pattern: "(?=.*[A-Za-z])(?=.*[0-9\\W_]).{12,256}" },
  { key: "email", label: "邮箱（可选）", type: "email", placeholder: "name@example.com" },
] as const;

type AiInternalUserForm = {
  goal: string;
  maxUsers: string;
  password: string;
  defaultRole: "user" | "admin";
};

type AiUserPreview = {
  username: string;
  displayName: string;
  email?: string;
  role: "user" | "admin";
  organizationSuggestion?: string;
  managerSuggestion?: string;
  rationale: string;
};


function auditActionLabel(action: string) {
  return authorizationAuditActions[action]?.label ?? "未识别操作";
}

function auditCategoryLabel(category: string) {
  return authorizationAuditCategories[category] ?? authorizationAuditCategories.other;
}

function auditDetailsText(value: unknown) {
  if (value === null || value === undefined || value === "")
    return "无附加详情";
  if (typeof value !== "string") return JSON.stringify(value, null, 2);
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

async function copyAuditActionCode(value: string) {
  try {
    if (!navigator.clipboard?.writeText)
      throw new Error("clipboard unavailable");
    await navigator.clipboard.writeText(value);
    toast.success("原始操作码已复制。");
  } catch {
    toast.error("浏览器无法访问剪贴板；可选择操作码后手动复制。");
  }
}

export function IamCenter({
  tab,
  currentUserId,
  changingStatus,
  roles,
  form,
  setForm,
  onCreate,
  creating,
  onToggleStatus,
  aiForm,
  setAiForm,
  aiPreview,
  setAiPreview,
  onPreview,
  previewing,
  onConfirmPreview,
}: {
  tab: IdentityTab;
  roles: any[];
  currentUserId: number;
  changingStatus: boolean;
  form: InternalUserForm;
  setForm: (next: InternalUserForm) => void;
  onCreate: () => Promise<{ userId: number }>;
  creating: boolean;
  onToggleStatus: (id: number, status: "active" | "disabled", version: number) => Promise<unknown>;
  aiForm: AiInternalUserForm;
  setAiForm: (next: AiInternalUserForm) => void;
  aiPreview: { users: AiUserPreview[]; generatedBy: "ai" | "fallback" } | null;
  setAiPreview: (
    next: { users: AiUserPreview[]; generatedBy: "ai" | "fallback" } | null
  ) => void;
  onPreview: () => void;
  previewing: boolean;
  onConfirmPreview: (users: AiUserPreview[]) => Promise<{
    results: Array<{ username: string; success: boolean; error?: string }>;
    created: number;
    failed: number;
  }>;
}) {
  const [roleEditor, setRoleEditor] = useState<{
    mode: "create" | "edit" | "delete";
    role?: any;
  } | null>(null);
  const userPageSize = 10;
  const rolePageSize = 10;
  const auditPageSize = 10;
  const [normalDialogOpen, setNormalDialogOpen] = useState(false);
  const [userDetailOpen, setUserDetailOpen] = useState(false);
  const [roleDetailOpen, setRoleDetailOpen] = useState(false);
  const [unitFilter, setUnitFilter] = useState("");
  const [accountUnitId, setAccountUnitId] = useResourceDraftState("iam", "user-onboarding", "department", "", false);
  const [createdAccount, setCreatedAccount] = useResourceDraftState<{userId: number; username: string; name: string; unitId: string} | null>("iam", "user-onboarding", "created-account", null);
  const [accountReceipt, setAccountReceipt] = useState<{userId: number; username: string; name: string} | null>(null);
  const [departmentReceipt, setDepartmentReceipt] = useState<string | null>(null);
  const [organizationTarget, setOrganizationTarget] = useResourceDraftState<OrganizationTarget | null>("organization", "context", "identity-dialog", null, false);
  const [onboardingBusy, setOnboardingBusy] = useState(false);
  const onboardingLock = useRef(false);
  const beginOnboarding = useResourceDraftPending("iam", "user-onboarding");
  const departmentsQuery = trpc.config.organizationDirectory.useQuery(undefined, authorizationQueryPolicy(tab === "users"));
  const departmentUnits = (departmentsQuery.isSuccess && !departmentsQuery.isError ? departmentsQuery.data.units : []) as unknown as IdentityUnit[];
  const selectedDepartment = departmentUnits.find(unit => unit.id === unitFilter);
  const openCreateUser = () => {
    if (!createdAccount) setAccountUnitId(selectedDepartment?.status === "active" ? selectedDepartment.id : "");
    setNormalError(""); setNormalDialogOpen(true);
  };
  const showUser = (id: number) => { setSelectedUserId(id); setUserDetailOpen(true); };

  const [statusTarget, setStatusTarget] = useState<any>(null);
  const [statusError, setStatusError] = useState("");
  const [statusBusy, setStatusBusy] = useState(false);
  const statusAction = statusTarget?.status === "active" ? "停用" : "启用";
  const [normalError, setNormalError] = useState("");
  const [aiDialogOpen, setAiDialogOpen] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);
  const [selectedRoleId, setSelectedRoleId] = useState<number | null>(null);
  const [userSearch, setUserSearch] = useState("");
  const [userStatus, setUserStatus] = useState<"active" | "disabled" | "all">("active");
  const [userPage, setUserPage] = useState(0);
  const [rolePage, setRolePage] = useState(0);
  const [auditPage, setAuditPage] = useState(0);
  const [roleSearch, setRoleSearch] = useState("");
  const [auditSearch, setAuditSearch] = useState("");
  const [auditCategory, setAuditCategory] = useState<AuditCategory | "all" | "other">("all");
  const [auditSearchValue, setAuditSearchValue] = useState("");
  const [auditSnapshot, setAuditSnapshot] = useState<number>();
  useEffect(() => {
    const timer = setTimeout(() => setAuditSearchValue(auditSearch.trim()), 300);
    return () => clearTimeout(timer);
  }, [auditSearch]);
  const [auditFrom, setAuditFrom] = useState("");
  const [auditTo, setAuditTo] = useState("");
  const [expandedAuditId, setExpandedAuditId] = useState<string | null>(null);


  const [revokeTarget,setRevokeTarget]=useState<{id:string;userId:number;userLabel:string;roleName:string;scopeLabel:string}|null>(null);
  const pendingRevokeRoleId=revokeTarget?.id??null;
  const [revokeError,setRevokeError]=useState("");
  const roleWriteLock=useRef(false);
  const beginRoleWrite=useResourceDraftPending("iam","system-authorization");
  const [assignmentTarget,setAssignmentTarget]=useResourceDraftState<import("@/components/SystemRoleAssignmentDialog").SystemRoleTarget|null>("iam","system-authorization","dialog",null,false);
  const [selectedPreviewUsers, setSelectedPreviewUsers] = useState<Set<string>>(
    new Set()
  );
  const [batchResult, setBatchResult] = useState<Array<{
    username: string;
    success: boolean;
    error?: string;
  }> | null>(null);
  const auditDates = auditDateBounds(auditFrom, auditTo);
  const auditTyping = auditSearch.trim() !== auditSearchValue;
  const auditQuery = trpc.iam.authorizationAuditPage.useQuery({
    limit: auditPageSize, offset: auditPage * auditPageSize, search: auditSearchValue,
    category: auditCategory, from: auditDates.from, until: auditDates.until, snapshotBefore: auditSnapshot,
  }, { enabled: tab === "audit" && !auditDates.error && !auditTyping, retry: false });
  const auditBusy = auditTyping || auditQuery.isFetching || auditQuery.isPending;
  const auditReady = !auditBusy && !auditQuery.isError && !auditDates.error;
  const visibleAudit: any[] = auditReady ? auditQuery.data?.items ?? [] : [];
  const auditTotal = auditQuery.data?.total ?? 0;
  const auditPageCount = Math.max(1, Math.ceil(auditTotal / auditPageSize));
  const resetAuditPage = () => { setAuditPage(0); setAuditSnapshot(undefined); setExpandedAuditId(null); };
  const goToAuditPage = (page: number) => {
    setAuditSnapshot(auditQuery.data?.snapshotBefore); setExpandedAuditId(null);
    setAuditPage(Math.max(0, Math.min(auditPageCount - 1, page)));
  };
  const refreshAudit = () => {
    if (auditPage || auditSnapshot !== undefined) resetAuditPage();
    else void auditQuery.refetch();
  };
  const userDirectory = trpc.iam.userDirectory.useQuery(
    {
      search: userSearch.trim(),
      unitId: unitFilter && unitFilter !== "unassigned" ? unitFilter : undefined,
      unassigned: unitFilter === "unassigned",
      status: userStatus === "all" ? undefined : userStatus,
      offset: userPage * userPageSize,
      limit: userPageSize,
    },
    { enabled: tab === "users", retry: false }
  );
  const filteredUsers = userDirectory.data?.items ?? [];
  const userTotal = userDirectory.data?.total ?? 0;
  const userPageCount = Math.max(1, Math.ceil(userTotal / userPageSize));
  const utils = trpc.useUtils();
  const userDetails = trpc.iam.userAuthorizationDetails.useQuery(
    { userId: selectedUserId ?? 1 },
    authorizationQueryPolicy(tab === "users" && userDetailOpen && selectedUserId !== null)
  );
  const refreshRoleQueries = () => Promise.all([
    utils.iam.invalidate(), utils.auth.me.invalidate(),
    utils.workflow.invalidate(),
    utils.project.invalidate(),
  ]);
  const revokeRole = trpc.iam.revokeRoleAssignment.useMutation({
    onSuccess: () => { setRevokeTarget(null); setRevokeError(""); void refreshRoleQueries(); toast.success("直接角色授权已撤销。"); },
    onError: error => {setRevokeError(`${error.message} 请先读取列表核对结果。`);void utils.iam.roles.invalidate();},
  });
  const requestRoleRevoke = (id:string|null) => {
    if(roleWriteLock.current)return;
    if(!id){setRevokeTarget(null);return;}
    const role=userDetails.data?.directRoles.find((row:any)=>row.assignmentId===id);
    if(!role||!selectedUserId||!userDetails.data)return;
    setRevokeError("");setRevokeTarget({id,userId:selectedUserId,userLabel:userDetails.data.user.name||userDetails.data.user.username,roleName:role.roleName,scopeLabel:role.scopeType==="system"?"系统范围":role.scopeName||role.scopeId});
  };
  const confirmRoleRevoke = async () => {
    if(!revokeTarget||roleWriteLock.current)return;
    roleWriteLock.current=true;const finish=beginRoleWrite();setRevokeError("");
    try{await revokeRole.mutateAsync({assignmentId:revokeTarget.id});}catch{}finally{roleWriteLock.current=false;finish();}
  };

  const filteredRoles = useMemo(() => {
    const keyword = roleSearch.trim().toLowerCase();
    if (!keyword) return roles;
    return roles.filter(role =>
      [role.code, role.name, role.description].some(value =>
        String(value ?? "")
          .toLowerCase()
          .includes(keyword)
      )
    );
  }, [roleSearch, roles]);
  const rolePageCount = Math.max(
    1,
    Math.ceil(filteredRoles.length / rolePageSize)
  );
  const visibleRoles = filteredRoles.slice(
    rolePage * rolePageSize,
    (rolePage + 1) * rolePageSize
  );
  const selectedRole = roles.find(role => Number(role.id) === selectedRoleId);

  useEffect(() => {
    if (userDirectory.isSuccess && userPage >= userPageCount) setUserPage(userPageCount - 1);
  }, [userDirectory.isSuccess, userPage, userPageCount]);

  useEffect(() => {
    if (!filteredRoles.length) {
      if (selectedRoleId !== null) setSelectedRoleId(null);
      return;
    }
    if (
      filteredRoles.length &&
      !filteredRoles.some(role => Number(role.id) === selectedRoleId)
    )
      setSelectedRoleId(Number(filteredRoles[0].id));
  }, [filteredRoles, selectedRoleId]);
  useEffect(() => {
    if (rolePage >= rolePageCount) setRolePage(rolePageCount - 1);
  }, [rolePage, rolePageCount]);
  useEffect(() => {
    setSelectedPreviewUsers(
      new Set((aiPreview?.users ?? []).map(account => account.username))
    );
    setBatchResult(null);
  }, [aiPreview]);

  const submitNormalUser = async () => {
    if (onboardingLock.current) return;
    onboardingLock.current = true; setOnboardingBusy(true); setNormalError("");
    const finish = beginOnboarding();
    let account = createdAccount;
    try {
      if (!account) {
        const identity = { username: form.username, name: form.name, unitId: accountUnitId };
        const result = await onCreate();
        account = { ...identity, userId: result.userId };
        setCreatedAccount(account);
        setForm({ ...form, password: "" });
      }
      if (account.unitId) {
        const current = await utils.config.organizationMemberConfiguration.fetch({ userId: account.userId }, { staleTime: 0 });
        if (!current.memberships.some(row => row.unitId === account!.unitId)) {
          await utils.client.config.assignOrganizationMember.mutate({
            userId: account.userId, unitId: account.unitId, isPrimary: true,
            expectedMembershipToken: current.membershipToken, onlyIfAbsent: true,
          });
        }
      }
      setAccountReceipt(account); setDepartmentReceipt(null);
      setUserSearch(""); setUserStatus("active"); setUserPage(0); setUnitFilter(account.unitId);
      setCreatedAccount(null); setNormalDialogOpen(false);
      setForm({ username: "", name: "", password: "", email: "", role: "user" });
      void Promise.allSettled([utils.iam.invalidate(), utils.config.organizationDirectory.invalidate(), utils.config.organizationMembersPage.invalidate()]);
      toast.success(account.unitId ? "用户已创建并加入部门。" : "用户已创建。");
    } catch (error) {
      setNormalError((account ? "账号已创建，加入部门尚未完成。重试只会继续加入部门。" : "") + (error instanceof Error ? error.message : "保存失败，请重试。"));
    } finally { onboardingLock.current = false; setOnboardingBusy(false); finish(); }
  };

  const submitAiUser = async () => {
    if (!aiPreview) {
      onPreview();
      return;
    }
    const selected = aiPreview.users.filter(account =>
      selectedPreviewUsers.has(account.username)
    );
    if (!selected.length) {
      toast.error("请至少选择一条用户建议。");
      return;
    }
    const result = await onConfirmPreview(selected);
    setBatchResult(result.results);
    if (!result.failed) {
      setAiDialogOpen(false);
      setAiForm({
        goal: "",
        maxUsers: "10",
        password: "",
        defaultRole: "user",
      });
      setAiPreview(null);
    }
  };

  const resetPreview = (next: AiInternalUserForm) => {
    setAiForm(next);
    setAiPreview(null);
  };

  const openUserAssignment=()=>{if(!selectedUserId||!userDetails.data)return;setAssignmentTarget({mode:"user",userId:String(selectedUserId),userLabel:`${userDetails.data.user.name||userDetails.data.user.username}（${userDetails.data.user.username}）`});};
  const openRoleAssignment=()=>{if(!selectedRole||selectedRole.scope!=="system")return;setAssignmentTarget({mode:"role",roleCode:selectedRole.code,roleName:selectedRole.name,configToken:selectedRole.configToken});};

  return (
    <div data-iam-center className="min-w-0 space-y-5 [&_input]:h-11 [&_select]:h-11 [&_button]:min-h-11 min-[1024px]:[&_input]:h-10 min-[1024px]:[&_select]:h-10 min-[1024px]:[&_button]:min-h-10">
      {roleEditor && (
        <ErrorBoundary>
          <Suspense fallback={<p role="status">正在加载角色编辑器…</p>}>
            <CustomRoleDialog
              mode={roleEditor.mode}
              role={roleEditor.role}
              onClose={() => setRoleEditor(null)}
              onSaved={async code => {
                if (roleEditor.mode === "delete") {
                  setRoleDetailOpen(false);
                  setSelectedRoleId(null);
                }
                await Promise.all([
                  refreshRoleQueries(),
                  utils.workflow.customRoles.invalidate(),
                  utils.workflow.customRoleAssignments.invalidate(),
                ]);
                setRoleSearch(code ?? "");
                setRolePage(0);
                toast.success(
                  roleEditor.mode === "delete"
                    ? "自定义角色已删除。"
                    : "自定义角色已保存。"
                );
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className={"aiflow-type-meta font-medium " + mutedToneClass}>
            系统管理
          </p>
          <h1
            data-aiflow-page-title=""
            className="aiflow-type-page-title mt-1 font-semibold"
          >
            {tab === "users" ? "用户账号" : tab === "roles" ? "角色与权限" : "授权审计"}
          </h1>
          <p className={"aiflow-type-body mt-1 " + mutedToneClass}>
            {tab === "users" ? "管理账号与角色，查看有效权限和授权来源。" : tab === "roles" ? "配置角色权限，核对直接绑定与组织继承来源。" : "按操作者、对象与时间追溯授权变更。"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {tab === "users" && <>
            <Button variant="outline" disabled={!departmentsQuery.isSuccess || departmentsQuery.isError} onClick={() => setOrganizationTarget({kind:"unit", mode:selectedDepartment ? "child" : "root", unit:selectedDepartment})}><Plus size={15}/>新增部门</Button>
            <Button onClick={openCreateUser}><Plus size={15}/>{createdAccount ? "继续完成用户" : "新增用户"}</Button>
            <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                aria-label="更多创建方式"
                className="min-h-11 min-[1024px]:min-h-0"
                data-iam-account-create-menu
              >
                <Plus size={15} />
                更多创建方式
                <ChevronDown size={14} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onClick={openCreateUser}>
                <Plus size={14} />
                新增单个账号
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => {
                  setAiPreview(null);
                  setBatchResult(null);
                  setAiDialogOpen(true);
                }}
              >
                <WandSparkles size={14} />
                AI 辅助批量创建
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu></>}
          {tab === "roles" && <Button onClick={() => setRoleEditor({ mode: "create" })}><Plus size={15} />新增角色</Button>}
        </div>
      </div>

      {tab === "users" && accountReceipt && <div className="identity-next-step" role="status">
        <CheckCircle2 size={20}/><div><strong>{accountReceipt.name || accountReceipt.username} 已创建</strong><p>可继续分配个人角色，或查看部门继承与最终生效的权限。</p></div>
        <Button onClick={() => setAssignmentTarget({mode:"user", userId:String(accountReceipt.userId), userLabel:`${accountReceipt.name}（${accountReceipt.username}）`})}>分配角色</Button>
        <Button variant="outline" onClick={() => showUser(accountReceipt.userId)}>查看有效权限</Button>
        <Button variant="ghost" size="icon" aria-label="关闭创建成功提示" onClick={() => setAccountReceipt(null)}><X size={16}/></Button>
      </div>}
      {tab === "users" && departmentReceipt && <div className="identity-next-step" role="status">
        <CheckCircle2 size={20}/><div><strong>部门已创建</strong><p>继续添加成员，或为部门绑定可继承的角色。</p></div>
        <Button disabled={departmentsQuery.isFetching} onClick={openCreateUser}>在此部门新增用户</Button>
        <Button variant="outline" disabled={!selectedDepartment || departmentsQuery.isFetching} onClick={() => setOrganizationTarget({kind:"role", unit:selectedDepartment})}>绑定部门角色</Button>
        <Button variant="ghost" size="icon" aria-label="关闭部门创建提示" onClick={() => setDepartmentReceipt(null)}><X size={16}/></Button>
      </div>}
      {organizationTarget && <Suspense fallback={<p role="status">正在加载部门表单…</p>}><OrganizationMutationDialog target={organizationTarget} units={departmentUnits} bindings={departmentsQuery.data?.roleBindings ?? []} reading={departmentsQuery.isFetching} onClose={() => setOrganizationTarget(null)} onRead={() => departmentsQuery.refetch()} onSaved={value => {
        if (value?.createdId) {setUnitFilter(value.createdId); setAccountUnitId(value.createdId); setDepartmentReceipt(value.createdId); setAccountReceipt(null); setUserPage(0);setUserSearch("");}
        void Promise.allSettled([utils.config.organizationDirectory.invalidate(),utils.iam.invalidate()]);
      }}/></Suspense>}
      <CreationDialog open={!!statusTarget} onOpenChange={open => { if (!open) setStatusTarget(null); }}
        title={`确认${statusAction}账号`}
        description={statusAction === "停用" ? "停用会退出所有会话，不能办理任务，授权与记录保留。" : "启用需重新登录，有效权限恢复。"}
        submitLabel={statusError ? "刷新并重新确认" : `确认${statusAction}`}
        pending={changingStatus || statusBusy} errorMessage={statusError}
        onSubmit={async () => {
          if (!statusTarget) return;
          setStatusBusy(true);
          try {
            if (statusError) {
              const fresh = (await utils.iam.userDirectory.fetch({ search: statusTarget.username, offset: 0, limit: 10 }, { staleTime: 0 })).items.find(account => Number(account.id) === Number(statusTarget.id));
              if (!fresh) throw new Error("账号已不存在，请返回目录。");
              setStatusTarget(fresh); setStatusError(""); return;
            }
            await onToggleStatus(statusTarget.id, statusTarget.status, statusTarget.statusVersion);
            setStatusTarget(null); toast.success("账号状态已更新。");
          } catch (error) { setStatusError(error instanceof Error ? error.message : "修改失败，请重试。"); }
          finally { setStatusBusy(false); }
        }}>
        <p className="break-words font-semibold">{statusTarget?.name || statusTarget?.username}（{statusTarget?.username}）</p>
      </CreationDialog>
      <CreationDialog
        open={normalDialogOpen}
        onOpenChange={setNormalDialogOpen}
        title="新增内部账号"
        description="填写账号、选择归属部门；创建完成后可继续分配角色。"
        submitLabel={createdAccount ? accountUnitId ? "继续加入部门" : "完成（暂不分配部门）" : accountUnitId ? "创建并加入部门" : "创建账号"}
        cancelLabel={createdAccount ? "稍后继续" : "取消"}
        pending={creating || onboardingBusy}
        submitDisabled={!!accountUnitId && (!departmentsQuery.isSuccess || departmentsQuery.isError || !departmentUnits.some(unit => unit.id === accountUnitId && unit.status === "active"))}
        errorMessage={normalError}
        onSubmit={submitNormalUser}
      >
        {createdAccount && <p role="status" className="identity-partial-notice">账号 {createdAccount.username} 已创建。此处继续加入部门，不会重复创建账号。</p>}
        <fieldset disabled={!!createdAccount} className="grid gap-3 sm:grid-cols-2">
        {internalAccountFields.map(({ key, label, ...props }) => (
          <label key={key} className="grid gap-1.5 text-sm font-medium text-foreground">
            {label}
            <Input {...props} className="h-11" autoFocus={key === "username"}
              autoComplete={key === "password" ? "new-password" : "off"}
              value={form[key]} onChange={event => setForm({ ...form, [key]: event.target.value })}
              required={!createdAccount && key !== "email"} />
          </label>
        ))}
        <label className="grid gap-1.5 text-sm font-medium text-foreground">
          账号类型
        <select
          className="h-11 rounded-md border border-border bg-card px-2 text-sm"
          value={form.role}
          onChange={event =>
            setForm({
              ...form,
              role: event.target.value as InternalUserForm["role"],
            })
          }
        >
          <option value="user">普通用户</option>
          <option value="admin">管理员</option>
        </select>
        </label>
        </fieldset>
        <label className="grid gap-1.5 text-sm font-medium">归属部门
          <select aria-label="新用户归属部门" className="h-11 rounded-md border border-border bg-card px-2" value={accountUnitId} onChange={event => {setAccountUnitId(event.target.value);if(createdAccount)setCreatedAccount({...createdAccount,unitId:event.target.value});}}>
            {accountUnitId && !departmentUnits.some(unit => unit.id === accountUnitId && unit.status === "active") && <option value={accountUnitId} disabled>原部门不可用，请重新选择</option>}
            <option value="">暂不分配部门</option>
            {departmentUnits.filter(unit => unit.status === "active").map(unit => <option key={unit.id} value={unit.id}>{unit.displayPath || unit.name}（{unit.code}）</option>)}
          </select>
        </label>
        {departmentsQuery.isError && <p role="alert">部门目录读取失败。可暂不分配部门，或关闭窗口后重新读取部门。</p>}
        <p className="text-sm text-muted-foreground">加入部门后可继承部门角色；个人额外权限在创建完成后分配。</p>
      </CreationDialog>

      <CreationDialog
        open={aiDialogOpen}
        onOpenChange={setAiDialogOpen}
        title="AI 辅助创建用户"
        description="模型生成非敏感账号预览；密码不会发送给模型，确认后才创建。"
        submitLabel={
          aiPreview
            ? `创建选中的 ${selectedPreviewUsers.size} 个用户`
            : "生成用户预览"
        }
        pending={previewing || creating}
        onSubmit={submitAiUser}
        className="max-w-5xl"
      >
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_140px_160px]">
          <textarea
            autoFocus
            className="min-h-24 w-full rounded-md border border-border bg-card p-3 text-sm outline-none focus:border-violet-400 focus:ring-2 focus:ring-violet-100 md:row-span-2"
            placeholder="例如：创建 5 名财务审核专员，使用 example.com 测试邮箱。"
            value={aiForm.goal}
            onChange={event =>
              resetPreview({ ...aiForm, goal: event.target.value })
            }
            required
          />
          <label className={"grid min-w-0 gap-1 text-xs " + mutedToneClass}>
            最多生成
            <Input
              type="number"
              min={1}
              max={30}
              value={aiForm.maxUsers}
              onChange={event =>
                resetPreview({ ...aiForm, maxUsers: event.target.value })
              }
              required
            />
          </label>
          <label className={"grid min-w-0 gap-1 text-xs " + mutedToneClass}>
            账号角色
            <select
              className="h-9 min-w-0 rounded-md border border-border bg-card px-2 text-sm"
              value={aiForm.defaultRole}
              onChange={event =>
                resetPreview({
                  ...aiForm,
                  defaultRole: event.target
                    .value as AiInternalUserForm["defaultRole"],
                })
              }
            >
              <option value="user">普通用户</option>
              <option value="admin">管理员</option>
            </select>
          </label>
          <p className={"aiflow-type-body self-end break-words " + mutedToneClass + " md:col-span-2"}>
            模型不能提升指定角色；预览不创建账号。
          </p>
        </div>
        {aiPreview && (
          <div className="min-w-0 rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 aiflow-type-control text-foreground">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="aiflow-type-body font-semibold text-indigo-950">
                即将创建的用户（{aiPreview.users.length}）
              </p>
              <span className="rounded-full bg-card px-2 py-1 text-[10px] text-aiflow-info">
                {aiPreview.generatedBy === "ai" ? "AI 生成" : "安全回退"}
              </span>
            </div>
            <div className="max-h-[360px] overflow-auto rounded-md border border-indigo-100 bg-card">
              <table className="w-full min-w-[880px] table-fixed text-left">
                <thead className={"sticky top-0 bg-muted " + mutedToneClass}>
                  <tr>
                    <th className="w-10 p-2">
                      <input
                        aria-label="选择全部预览用户"
                        type="checkbox"
                        checked={
                          selectedPreviewUsers.size === aiPreview.users.length
                        }
                        onChange={event =>
                          setSelectedPreviewUsers(
                            event.target.checked
                              ? new Set(
                                  aiPreview.users.map(
                                    account => account.username
                                  )
                                )
                              : new Set()
                          )
                        }
                      />
                    </th>
                    <th className="w-36 p-2">用户名</th>
                    <th className="w-32 p-2">显示名</th>
                    <th className="w-44 p-2">邮箱</th>
                    <th className="w-24 p-2">角色</th>
                    <th className="w-36 p-2">组织/上级建议</th>
                    <th className="p-2">生成依据</th>
                  </tr>
                </thead>
                <tbody>
                  {aiPreview.users.map(account => (
                    <tr
                      key={account.username}
                      className="border-t border-border align-top"
                    >
                      <td className="p-2">
                        <input
                          aria-label={`选择 ${account.username}`}
                          type="checkbox"
                          checked={selectedPreviewUsers.has(account.username)}
                          onChange={event =>
                            setSelectedPreviewUsers(current => {
                              const next = new Set(current);
                              if (event.target.checked)
                                next.add(account.username);
                              else next.delete(account.username);
                              return next;
                            })
                          }
                        />
                      </td>
                      <td className="break-all p-2 font-mono text-aiflow-info">
                        {account.username}
                      </td>
                      <td className="break-words p-2 font-medium">
                        {account.displayName}
                      </td>
                      <td className={"break-all p-2 " + mutedToneClass}>
                        {account.email || "—"}
                      </td>
                      <td className="p-2">
                        {account.role === "admin" ? "管理员" : "普通用户"}
                      </td>
                      <td className={"break-words p-2 " + mutedToneClass}>
                        {account.organizationSuggestion || "—"}
                        <br />
                        {account.managerSuggestion || ""}
                      </td>
                      <td className={"break-words p-2 " + mutedToneClass}>
                        {account.rationale}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <label className={"mt-3 grid gap-1 text-xs font-medium " + mutedToneClass + " sm:max-w-md"}>
              统一初始密码（不会发送给大模型）
              <Input
                type="password"
                minLength={12}
                placeholder="至少 12 位；仅用于本次确认创建"
                value={aiForm.password}
                onChange={event =>
                  setAiForm({ ...aiForm, password: event.target.value })
                }
                required
              />
            </label>
          </div>
        )}
        {batchResult && (
          <div className="aiflow-type-body rounded-md border border-aiflow-warning-border bg-aiflow-warning-surface p-3">
            <p className="font-semibold text-amber-900">
              部分账号创建失败，请修正目标后重新生成
            </p>
            {batchResult
              .filter(item => !item.success)
              .map(item => (
                <p
                  key={item.username}
                  className="mt-1 break-all text-aiflow-warning"
                >
                  {item.username}：{item.error || "创建失败"}
                </p>
              ))}
          </div>
        )}
      </CreationDialog>

      {assignmentTarget && <Suspense fallback={<p role="status">正在加载角色授权表单…</p>}><SystemRoleAssignmentDialog key={`${assignmentTarget.mode}:${assignmentTarget.userId||assignmentTarget.roleCode}`} target={assignmentTarget} onClose={()=>setAssignmentTarget(null)}/></Suspense>}


      {tab === "users" && (
        <div data-iam-user-workbench data-identity-table-layout>
          <IdentityDepartmentDirectory units={departmentUnits} selected={unitFilter} onSelect={id => {setUnitFilter(id);setUserPage(0);setDepartmentReceipt(null);}} loading={departmentsQuery.isPending} error={departmentsQuery.error?.message} onRetry={() => void departmentsQuery.refetch()} onCreate={() => setOrganizationTarget({kind:"unit",mode:selectedDepartment ? "child" : "root",unit:selectedDepartment})}/>
          <section className="identity-list-panel">
            <div className="identity-list-toolbar">
              <div><h2>{selectedDepartment?.name || (unitFilter === "unassigned" ? "未分配部门" : "全部用户")}</h2><p>{selectedDepartment ? "直属成员" : "账号目录"} · {userDirectory.isPending ? "正在读取…" : `共 ${userTotal} 人`}</p></div>
              <div className="identity-list-filters">
                <label className="relative"><Search className={searchIconClass} size={15}/><Input aria-label="搜索用户" maxLength={160} className="pl-9" placeholder="搜索姓名、账号或邮箱" value={userSearch} onChange={event => {setUserSearch(event.target.value.slice(0, 160));setUserPage(0);}}/></label>
                <select aria-label="账号状态" value={userStatus} onChange={event => {setUserStatus(event.target.value as typeof userStatus);setUserPage(0);setSelectedUserId(null);setUserDetailOpen(false);}}>
                  <option value="active">启用账号</option><option value="disabled">停用账号</option><option value="all">全部账号</option>
                </select>
              </div>
            </div>
            <div className="identity-table-scroll">
              <table className="identity-table" aria-label="用户列表">
                <thead><tr><th scope="col">用户 / 账号</th><th scope="col">归属部门</th><th scope="col">账号类型</th><th scope="col">状态</th><th scope="col">最近登录</th><th scope="col">操作</th></tr></thead>
                <tbody>
                  {userDirectory.isPending && <tr><td colSpan={6} className="identity-table-empty" role="status">正在读取用户目录…</td></tr>}
                  {userDirectory.isError && <tr><td colSpan={6} className="identity-table-empty"><p role="alert">用户目录读取失败：{userDirectory.error.message}</p><Button variant="outline" onClick={() => void userDirectory.refetch()}>重试</Button></td></tr>}
                  {userDirectory.isSuccess && filteredUsers.map(account => <tr key={account.id} data-iam-user-row="">
                    <td><button className="identity-person" onClick={() => showUser(Number(account.id))} aria-label={`查看用户权限：${account.name || account.username}`}><span className="identity-avatar" aria-hidden="true">{(account.name || account.username || "?").slice(0,1)}</span><span><strong>{account.name || account.username}</strong><span className="identity-account-code" title={account.username || undefined}>{account.username || "未设置登录名"}</span></span></button></td>
                    <td><div className="identity-department-labels">{account.departments.length ? account.departments.map((department: any) => <span key={department.unitId} title={departmentUnits.find(unit => unit.id === department.unitId)?.displayPath || department.unitName}>{department.unitName}{department.isPrimary ? <small>主</small> : null}{department.unitStatus !== "active" ? "（停用）" : ""}</span>) : <span className="text-muted-foreground">未分配</span>}</div></td>
                    <td>{account.role === "admin" ? "系统管理员" : "普通用户"}</td>
                    <td><span className="identity-status" data-active={account.status === "active"}>{account.status === "active" ? "启用" : "停用"}</span></td>
                    <td className="identity-date">{formatTime(account.lastSignedIn)}</td>
                    <td><div className="identity-row-actions"><Button variant="link" onClick={() => setAssignmentTarget({mode:"user",userId:String(account.id),userLabel:`${account.name || account.username}（${account.username}）`})} disabled={account.status !== "active"}>分配角色</Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={`更多账号操作：${account.name || account.username || "内部账号"}`}
                        className={"h-11 w-11 shrink-0 " + mutedToneClass + " min-[1024px]:h-10 min-[1024px]:w-10"}
                        data-iam-user-more-actions
                      >
                        <MoreHorizontal size={16} />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onClick={() => {
                          showUser(Number(account.id));

                        }}
                      >
                        <Eye size={14} />
                        查看权限与角色
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        data-iam-account-status-action=""
                        className={
                          account.status === "active"
                            ? "text-aiflow-danger focus:text-aiflow-danger"
                            : "text-aiflow-success focus:text-aiflow-success"
                        }
                        disabled={changingStatus || Number(account.id) === currentUserId || !account.statusVersion}
                        onClick={() => { setStatusError(""); setStatusTarget(account); }}
                      >
                        {Number(account.id) === currentUserId ? "当前登录账号" : account.status === "active" ? "停用账号" : "启用账号"}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                    </div></td>
                  </tr>)}
                  {userDirectory.isSuccess && !filteredUsers.length && <tr><td colSpan={6} className="identity-table-empty"><UsersRound size={28}/><strong>暂无匹配的用户</strong><p>{selectedDepartment ? "在此部门新增用户，或调整筛选条件。" : "新增用户，或调整搜索与状态筛选。"}</p><Button variant="outline" onClick={openCreateUser}>新增用户</Button></td></tr>}
                </tbody>
              </table>
            </div>
            {userDirectory.isSuccess && userTotal > userPageSize && (
              <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={userPage === 0}
                  className={desktopFieldClass}
                  onClick={() => setUserPage(page => page - 1)}
                >
                  上一页
                </Button>
                <span aria-live="polite" className={mutedTextClass}>
                  {userPage + 1} / {userPageCount}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={userPage + 1 >= userPageCount}
                  className={desktopFieldClass}
                  onClick={() => setUserPage(page => page + 1)}
                >
                  下一页
                </Button>
              </div>
            )}
          </section>
          <Dialog open={userDetailOpen} onOpenChange={setUserDetailOpen}>
            <DialogContent className="identity-detail-dialog sm:max-w-3xl">
              <DialogHeader><DialogTitle>用户权限与来源</DialogTitle><DialogDescription>查看当前用户的直接角色、部门继承角色和最终有效权限。</DialogDescription></DialogHeader>
              <UserAuthorizationPanel selectedUserId={selectedUserId} details={userDetails} onAssign={openUserAssignment} onRevoke={requestRoleRevoke} revoking={revokeRole.isPending}/>
            </DialogContent>
          </Dialog>


        </div>
      )}

      {tab === "roles" && (
        <div
          data-iam-role-workbench data-identity-table-layout
          className="grid min-w-0 gap-5 min-[1024px]:grid-cols-[280px_minmax(0,1fr)]"
        >
          <section className={panelClass}>
            <div className="identity-list-toolbar">
              <div className="flex items-center gap-3">
                <p className="font-semibold">角色列表</p>
                <span className={mutedMetaClass}>
                  {filteredRoles.length} / {roles.length}
                </span>
              </div>
              <label className="relative block min-w-0 w-72 max-w-full">
                <Search
                  className={searchIconClass}
                  size={14}
                />
                <Input
                  aria-label="搜索角色"
                  className="min-h-11 min-w-0 pl-9 min-[1024px]:min-h-0"
                  placeholder="搜索角色名称或编码"
                  value={roleSearch}
                  onChange={event => {
                    setRoleSearch(event.target.value);
                    setRolePage(0);
                  }}
                />
              </label>
            </div>
            <div className="identity-table-scroll">
              <table className="identity-table" aria-label="角色列表"><thead><tr><th scope="col">角色 / 编码</th><th scope="col">说明</th><th scope="col">适用范围</th><th scope="col">来源</th><th scope="col">操作</th></tr></thead><tbody>
                {visibleRoles.map(role => <tr key={role.id} data-iam-role-row="">
                  <td><button className="identity-role-name" onClick={() => {setSelectedRoleId(Number(role.id));setRoleDetailOpen(true);}}><strong>{role.name}</strong><span className="identity-account-code">{role.code}</span></button></td>
                  <td className="identity-description">{role.description || "未填写说明"}</td>
                  <td><span data-role-scope={role.scope}>{role.scope === "system" ? "系统级" : role.scope === "workflow" ? "流程级" : role.scope}</span></td>
                  <td><span data-role-origin={Number(role.isSystem) ? "builtin" : "custom"}>{Number(role.isSystem) ? "内置" : "自定义"}</span></td>
                  <td><div className="identity-row-actions"><Button variant="link" onClick={() => {setSelectedRoleId(Number(role.id));setRoleDetailOpen(true);}}>查看权限</Button><Button variant="link" disabled={role.scope !== "system"} title={role.scope !== "system" ? "流程角色需在具体流程中分配" : undefined} onClick={() => setAssignmentTarget({mode:"role",roleCode:role.code,roleName:role.name,configToken:role.configToken})}>分配用户</Button></div></td>
                </tr>)}
                {!filteredRoles.length && <tr><td colSpan={5} className="identity-table-empty">没有匹配的角色。</td></tr>}
              </tbody></table>
            </div>
            {filteredRoles.length > rolePageSize && (
              <div className={panelFooterClass}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={desktopFieldClass}
                  disabled={rolePage === 0}
                  onClick={() => {
                    const nextPage = Math.max(0, rolePage - 1);
                    setRolePage(nextPage);
                    setSelectedRoleId(
                      Number(filteredRoles[nextPage * rolePageSize]?.id)
                    );
                  }}
                >
                  上一页
                </Button>
                <span
                  aria-live="polite"
                  className={mutedMetaClass}
                >
                  {rolePage + 1} / {rolePageCount}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={desktopFieldClass}
                  disabled={rolePage + 1 >= rolePageCount}
                  onClick={() => {
                    const nextPage = Math.min(rolePageCount - 1, rolePage + 1);
                    setRolePage(nextPage);
                    setSelectedRoleId(
                      Number(filteredRoles[nextPage * rolePageSize]?.id)
                    );
                  }}
                >
                  下一页
                </Button>
              </div>
            )}
          </section>
          <Dialog open={roleDetailOpen} onOpenChange={setRoleDetailOpen}><DialogContent className="identity-detail-dialog identity-role-dialog sm:max-w-5xl"><DialogHeader><DialogTitle>{selectedRole?.name || "角色权限详情"}</DialogTitle><DialogDescription>查看角色权限、直接成员与部门继承来源。</DialogDescription></DialogHeader>
            {selectedRole && <RoleAuthorizationPanel
              key={selectedRole.id}
              roleId={Number(selectedRole.id)}
              onAssign={openRoleAssignment}
              onManage={(mode, role) => setRoleEditor({ mode, role })}
              onRevoke={record => {
                if (roleWriteLock.current) return;
                setRevokeError("");
                setRevokeTarget({ id: record.assignmentId, userId: record.userId,
                  userLabel: record.name || record.username, roleName: record.roleName,
                  scopeLabel: record.scopeType === "system" ? "系统范围" : `流程 ${record.scopeId}` });
              }}
            />}
</DialogContent></Dialog>


        </div>
      )}

          <Dialog
            open={pendingRevokeRoleId !== null}
            onOpenChange={open => {
              if (!open && !revokeRole.isPending) requestRoleRevoke(null);
            }}
          >
            <DialogContent className="max-w-md">
              <DialogHeader>
                <DialogTitle>撤销直接角色授权</DialogTitle>
                <DialogDescription>将从“{revokeTarget?.userLabel}”移除“{revokeTarget?.roleName}”在“{revokeTarget?.scopeLabel}”的直接授权；其他授权来源继续生效。</DialogDescription>
              </DialogHeader>
              {revokeError&&<p role="alert" className="aiflow-type-body text-destructive">{revokeError}</p>}
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={revokeRole.isPending}
                  onClick={() => requestRoleRevoke(null)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={!pendingRevokeRoleId || revokeRole.isPending}
                  onClick={() => void confirmRoleRevoke()}
                >
                  {revokeRole.isPending ? "正在撤销…" : "确认撤销"}
                </Button>
              </div>
            </DialogContent>
          </Dialog>

      {tab === "audit" && (
        <section className="rounded-lg border border-border bg-card">
          <div className={"flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2 text-sm " + mutedToneClass}>
            <span>{auditReady && auditQuery.data ? `共 ${auditTotal} 条匹配记录 · 截至 ${formatTime(new Date(auditQuery.data.snapshotBefore - 1))}` : "全部历史记录"}</span>
            <Button variant="ghost" size="sm" onClick={refreshAudit} disabled={auditBusy || Boolean(auditDates.error)} title="刷新查看新记录">刷新审计记录</Button>
          </div>
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2 border-b border-border bg-muted/60 p-3 min-[1024px]:grid-cols-[minmax(180px,1fr)_140px_auto_auto] min-[1024px]:items-start">
            <Input
              aria-label="搜索授权审计"
              maxLength={160}
              className="col-span-2 min-h-11 min-w-0 bg-card min-[1024px]:col-span-1 min-[1024px]:min-h-0"
              placeholder="搜索操作、操作者、对象或请求 ID"
              value={auditSearch}
              onChange={event => {
                setAuditSearch(event.target.value);
                resetAuditPage();
              }}
            />
            <select
              aria-label="授权审计类别"
              className="col-span-2 h-11 min-w-0 rounded-md border border-border bg-card px-2 min-[1024px]:col-span-1 min-[1024px]:h-10"
              value={auditCategory}
              onChange={event => {
                setAuditCategory(event.target.value as typeof auditCategory);
                resetAuditPage();
              }}
            >
              {Object.entries(authorizationAuditCategories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <details
              data-iam-audit-date-filter
              className="group relative min-w-0"
            >
              <summary
                aria-label={`日期筛选，已应用 ${Number(Boolean(auditFrom)) + Number(Boolean(auditTo))} 项`}
                className="flex h-11 cursor-pointer list-none items-center justify-center gap-2 rounded-md border border-border bg-card px-3 text-sm text-foreground hover:bg-muted min-[1024px]:h-10"
              >
                日期范围
                {(auditFrom || auditTo) && (
                  <span className="aiflow-type-meta rounded-full bg-aiflow-info-surface px-1.5 py-0.5 text-aiflow-info">
                    {Number(Boolean(auditFrom)) + Number(Boolean(auditTo))}
                  </span>
                )}
              </summary>
              <div className="absolute left-0 z-20 mt-1 grid w-[min(23rem,calc(100vw-4rem))] min-w-0 gap-3 rounded-lg border border-border bg-card p-3 shadow-xl min-[1024px]:left-auto min-[1024px]:right-0 sm:grid-cols-2">
                <label className={"grid min-w-0 gap-1 text-sm " + mutedToneClass}>
                  起始日期
                  <Input
                    aria-label="审计起始日期"
                    type="date"
                    className="min-h-11 min-w-0 bg-card min-[1024px]:min-h-10"
                    value={auditFrom}
                    onChange={event => {
                      setAuditFrom(event.target.value);
                      resetAuditPage();
                    }}
                  />
                </label>
                <label className={"grid min-w-0 gap-1 text-sm " + mutedToneClass}>
                  结束日期
                  <Input
                    aria-label="审计结束日期"
                    type="date"
                    className="min-h-11 min-w-0 bg-card min-[1024px]:min-h-10"
                    value={auditTo}
                    onChange={event => {
                      setAuditTo(event.target.value);
                      resetAuditPage();
                    }}
                  />
                </label>
              </div>
            </details>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={desktopFieldClass}
              onClick={() => {
                setAuditSearch("");
                setAuditCategory("all");
                setAuditFrom("");
                setAuditTo("");
                resetAuditPage();
              }}
            >
              重置
            </Button>
          </div>
          {auditDates.error ? <p role="alert" className="p-4 text-aiflow-danger">{auditDates.error}</p> : auditQuery.isError ? <div role="alert" className="p-4"><p>授权审计读取失败，筛选条件已保留。</p><Button variant="outline" disabled={auditBusy} onClick={() => void auditQuery.refetch()}>重新读取授权审计</Button></div> : auditBusy ? <p role="status" className="p-4">正在读取授权审计…</p> : null}
          <div className={"hidden grid-cols-[150px_minmax(130px,1fr)_minmax(150px,1fr)_minmax(150px,1.1fr)_80px_90px] gap-3 border-b border-border bg-muted px-4 py-2 text-[10px] font-medium " + mutedToneClass + " min-[1024px]:grid"}>
            <span>时间</span>
            <span>操作者 → 对象</span>
            <span>操作</span>
            <span>资源</span>
            <span>记录</span>
            <span>详情</span>
          </div>
          <div>
            {visibleAudit.map(item => {
              const action = authorizationAuditActions[item.action];
              const category = action?.category ?? "other";
              const outcome =
                item.action === "login_failed" ? "失败" : "已记录";
              const expanded = expandedAuditId === String(item.id);
              return (
                <div
                  key={item.id}
                  data-iam-audit-row=""
                  className="border-b border-border last:border-b-0"
                >
                  <div className="aiflow-type-body grid min-w-0 grid-cols-2 gap-x-3 gap-y-2 px-4 py-3 min-[1024px]:grid-cols-[150px_minmax(130px,1fr)_minmax(150px,1fr)_minmax(150px,1.1fr)_80px_90px] min-[1024px]:items-center min-[1024px]:gap-3">
                    <div className="min-w-0">
                      <span className={compactFilterLabelClass}>
                        时间
                      </span>
                      <span className={"aiflow-type-meta " + mutedToneClass}>
                        {formatTime(item.createdAt)}
                      </span>
                    </div>
                    <div
                      aria-label={`记录状态：${outcome}`}
                      className="min-w-0 justify-self-end min-[1024px]:col-start-5 min-[1024px]:justify-self-start"
                      role="group"
                    >
                      <span
                        className={`aiflow-type-meta inline-flex rounded-full px-2 py-0.5 ${outcome === "失败" ? "bg-aiflow-danger-surface text-aiflow-danger" : ("bg-muted " + mutedToneClass)}`}
                      >
                        {outcome}
                      </span>
                    </div>
                    <div className="col-span-2 min-w-0 min-[1024px]:col-span-1 min-[1024px]:col-start-2">
                      <span className={compactFilterLabelClass}>
                        操作者 → 对象
                      </span>
                      <span
                        className="block break-words text-foreground [overflow-wrap:anywhere]"
                        title={`${item.actorUsername || "系统"} → ${item.targetUsername || "—"}`}
                      >
                        {item.actorUsername || "系统"} →{" "}
                        {item.targetUsername || "—"}
                      </span>
                    </div>
                    <div className="min-w-0 min-[1024px]:col-start-3">
                      <span className={compactFilterLabelClass}>
                        操作
                      </span>
                      <span
                        className="block truncate font-medium text-foreground"
                        title={item.action}
                      >
                        {auditActionLabel(item.action)}
                      </span>
                      {!action && (
                        <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
                          <code
                            className={"min-w-0 truncate font-mono text-[10px] " + mutedToneClass}
                            title={item.action}
                          >
                            {item.action}
                          </code>
                          <button
                            type="button"
                            className="aiflow-type-control inline-flex min-h-11 shrink-0 items-center px-2 text-aiflow-info hover:underline min-[1024px]:min-h-0 min-[1024px]:px-0"
                            onClick={() =>
                              void copyAuditActionCode(item.action)
                            }
                          >
                            复制原码
                          </button>
                        </div>
                      )}
                      <span className={"mt-0.5 inline-flex rounded bg-muted px-1.5 py-0.5 text-[10px] " + mutedToneClass}>
                        {auditCategoryLabel(category)}
                      </span>
                    </div>
                    <div className="min-w-0 min-[1024px]:col-start-4">
                      <span className={compactFilterLabelClass}>
                        资源
                      </span>
                      <span
                        className={"block truncate " + mutedToneClass}
                        title={item.resourceType || item.targetUsername || "—"}
                      >
                        {item.resourceType || item.targetUsername || "—"}
                      </span>
                      {item.resourceId && (
                        <code
                          className={"mt-0.5 block truncate font-mono text-[10px] " + mutedToneClass}
                          title={item.resourceId}
                        >
                          {item.resourceId}
                        </code>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-expanded={expanded}
                      aria-label={`${expanded ? "收起" : "查看"}授权审计事件：${auditActionLabel(item.action)}；${item.actorUsername || "系统"} → ${item.targetUsername || "—"}；记录 ${item.id}`}
                      className="aiflow-type-control col-span-2 h-11 justify-self-start px-3 text-aiflow-info min-[1024px]:col-span-1 min-[1024px]:col-start-6 min-[1024px]:h-10 min-[1024px]:px-2"
                      onClick={() =>
                        setExpandedAuditId(expanded ? null : String(item.id))
                      }
                    >
                      {expanded ? "收起事件" : "查看事件"}
                    </Button>
                  </div>
                  {expanded && (
                    <div
                      data-iam-audit-detail=""
                      className="border-t border-border bg-muted px-4 py-3"
                    >
                      <dl className="aiflow-type-meta grid gap-2 sm:grid-cols-3">
                        <div>
                          <dt className={mutedTextClass}>原始操作码</dt>
                          <dd className={identityCodeClass}>
                            {item.action}
                          </dd>
                        </div>
                        <div>
                          <dt className={mutedTextClass}>
                            资源类型 / ID
                          </dt>
                          <dd className="aiflow-type-body mt-0.5 break-words text-foreground">
                            {item.resourceType || "—"} ·{" "}
                            <code className="aiflow-type-meta break-all font-mono">
                              {item.resourceId || "—"}
                            </code>
                          </dd>
                        </div>
                        <div>
                          <dt className={mutedTextClass}>请求 ID</dt>
                          <dd className={identityCodeClass}>
                            {item.requestId || "—"}
                          </dd>
                        </div>
                      </dl>
                      <pre className={"aiflow-type-code mt-3 whitespace-pre-wrap break-words rounded bg-card p-3 " + mutedToneClass + " min-[1024px]:max-h-40 min-[1024px]:overflow-auto"}>
                        {auditDetailsText(item.detailsJson)}
                      </pre>
                    </div>
                  )}
                </div>
              );
            })}
            {auditReady && !visibleAudit.length && (
              <p className={emptyStateClass}>没有符合当前筛选条件的审计记录。</p>
            )}
          </div>
          {auditReady && auditQuery.data && (
            <div className={panelFooterClass}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={desktopFieldClass}
                disabled={auditPage === 0}
                onClick={() => goToAuditPage(auditPage - 1)}
              >
                上一页
              </Button>
              <span
                aria-live="polite"
                className={mutedMetaClass}
              >
                {auditPage + 1} / {auditPageCount} · 每页 {auditPageSize} 条 · 共 {auditTotal} 条
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={desktopFieldClass}
                disabled={auditPage + 1 >= auditPageCount}
                onClick={() => goToAuditPage(auditPage + 1)}
              >
                下一页
              </Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function UserAuthorizationPanel({
  details,
  selectedUserId,
  onAssign,
  onRevoke,
  revoking,
  embedded = false,
}: {
  details: any;
  selectedUserId: number | null;
  onAssign: () => void;
  onRevoke: (assignmentId: string) => void;
  revoking: boolean;
  embedded?: boolean;
}) {
  const reveal = useContextReveal<HTMLDivElement>(selectedUserId);
  const [diagnosticOpen,setDiagnosticOpen] = useState(false);
  const groups = useRef<(HTMLDivElement | null)[]>([]);
  const data =
    selectedUserId && Number(details.data?.user?.id) === selectedUserId
      ? details.data
      : null;
  return (
    <>
      <div
        className={`flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border ${embedded ? "pb-3" : "px-4 py-3"}`}
      >
        <div className="min-w-0">
          <p className="font-semibold">用户权限详情</p>
          <Button variant="link" className="h-8 p-0" disabled={!data} onClick={()=>setDiagnosticOpen(true)}>诊断业务与流程权限</Button>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="aiflow-type-control h-11 shrink-0 min-[1024px]:h-10"
          disabled={!data || details.isLoading || data.user.status !== "active"}
          onClick={onAssign}
        >
          <Plus size={13} />
          绑定角色
        </Button>
      </div>
      <AuthorizationDetailRefresh
        query={details}
        label="刷新用户权限详情"
        disabled={!selectedUserId}
        embedded={embedded}
      />
      {diagnosticOpen && data && <Suspense fallback={<p role="status">正在加载权限诊断…</p>}><ResourceAccessDiagnosticDialog key={selectedUserId} userId={selectedUserId!} name={data.user.name || data.user.username} onClose={()=>setDiagnosticOpen(false)}/></Suspense>}
      <div
        ref={reveal}
        data-iam-detail-scroll=""
        className={`${embedded ? "pt-4" : "max-h-[620px] overflow-y-auto p-4"} aiflow-type-body`}
      >
        {!selectedUserId && (
          <p className={mutedTextClass}>请从左侧选择用户。</p>
        )}
        {selectedUserId && details.isLoading && (
          <p className={mutedTextClass}>正在读取角色与权限…</p>
        )}
        {selectedUserId && details.error && (
          <p className="break-words text-aiflow-danger">
            {details.error.message}
          </p>
        )}
        {data && (
          <div className="space-y-4">
            <div>
              <p className="aiflow-type-body break-words font-semibold text-foreground">
                {data.user.name || data.user.username}
              </p>
              <p className={"break-all font-mono " + mutedToneClass}>
                {data.user.username}
              </p>
            </div>
            {data.user.status !== "active" && (
              <p
                role="status"
                className="rounded-lg bg-aiflow-warning-surface p-3 text-aiflow-warning"
              >
                账号停用：不可登录、办理或接受新授权。已有角色保留。
              </p>
            )}
            <AccessRelationshipOverview identity={selectedUserId!} label={data.user.name || data.user.username} nodes={[{ label: "直接角色", count: data.directRoles.length }, { label: "组织继承角色", count: data.inheritedRoles.length }, { label: "有效权限", count: data.effectivePermissions.length }]} onSelect={index => focusAccessGroup(groups.current[index])} />
            <div ref={element => { groups.current[0] = element; }} tabIndex={-1} data-access-details-target="">
            <RoleDetailGroup
              title="直接角色"
              roles={data.directRoles}
              source="直接授权"
              onRevoke={onRevoke}
              revoking={revoking}
            />
            </div>
            <div ref={element => { groups.current[1] = element; }} tabIndex={-1} data-access-details-target="">
            <RoleDetailGroup
              title="组织继承角色"
              roles={data.inheritedRoles}
              source="组织继承"
            />
            </div>
            <div ref={element => { groups.current[2] = element; }} tabIndex={-1} data-access-details-target="">
              <p className={sectionTitleClass}>
                系统级有效权限（{data.effectivePermissions.length}）
              </p>
              <p className={"mb-2 " + mutedToneClass}>
                {data.authorizationSummary}
              </p>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {data.effectivePermissions.map((permission: any) => (
                  <div
                    key={permission.code}
                    className="min-w-0 rounded-md bg-muted p-2"
                  >
                    <p className="break-all font-mono text-aiflow-info">
                      {permission.code}
                    </p>
                    <p className={"mt-0.5 break-words " + mutedToneClass}>
                      {permission.name}
                    </p>
                    <p className={"text-xs break-words " + mutedToneClass}>{permission.sourceLabels?.join("；")}</p>
                  </div>
                ))}
                {!data.effectivePermissions.length && (
                  <p className={mutedTextClass}>无</p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function RoleDetailGroup({
  title,
  roles,
  source,
  onRevoke,
  revoking = false,
}: {
  title: string;
  roles: any[];
  source: string;
  onRevoke?: (assignmentId: string) => void;
  revoking?: boolean;
}) {
  return (
    <div>
      <p className={sectionTitleClass}>
        {title}（{roles.length}）
      </p>
      <div className="grid gap-1.5">
        {roles.map((role, index) => (
          <div
            key={`${role.roleId}-${role.assignmentId || role.unitId || index}`}
            className="min-w-0 rounded-md border border-border p-2"
          >
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
              <p className="break-words font-medium text-foreground">
                {role.roleName}
              </p>
              <div className="flex shrink-0 items-center gap-1">
                <span className="rounded-full bg-aiflow-info-surface px-2 py-0.5 text-[10px] text-aiflow-info">
                  {source}
                </span>
                {onRevoke && role.assignmentId && (
                  <button
                    type="button"
                    className="aiflow-type-control min-h-11 rounded px-3 min-[1024px]:min-h-10 text-aiflow-danger hover:bg-aiflow-danger-surface disabled:opacity-50"
                    disabled={revoking}
                    onClick={() => onRevoke(role.assignmentId)}
                  >
                    撤销
                  </button>
                )}
              </div>
            </div>
            <p className="mt-0.5 break-all font-mono text-aiflow-info">
              {role.roleCode}
            </p>
            <p className={supportingTextClass}>
              {role.unitName
                ? `来源组织：${role.unitName}`
                : role.scopeType === "system"
                  ? "范围：系统全局"
                  : `范围：指定流程 ${role.scopeName || role.scopeId || ""}`}
            </p>
            <p className={"mt-1 " + mutedToneClass}>
              {role.expiresAt
                ? `有效至 ${formatTime(role.expiresAt)}`
                : "长期有效"}
            </p>
            {role.note && (
              <p className={supportingTextClass}>
                授权备注：{role.note}
              </p>
            )}
          </div>
        ))}
        {!roles.length && <p className={mutedTextClass}>无</p>}
      </div>
    </div>
  );
}
