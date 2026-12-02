import { readDurableRunLinks, redactHiddenChildReferences } from "./durable-subflow-runtime";
import { readWorkflowDashboard, workflowDashboardInput } from "./workflow-dashboard";
import { effectiveWorkerStatus } from "./worker-presence";
import { getLlmServiceStatus } from "./llm-configuration";
import { commitProjectImport, previewProjectImport, projectImportStatus, projectImportHistory } from "./project-import";
import { projectCorrectionByteLimit } from "../shared/project-import";
import { throwTaskSubmissionError } from "./task-submission-error";
import { dataflowRunReceipt } from "./p2-service";
import { connectorRouter } from "./data-connector-router";
import { getRoleAuthorizationOverview, listRoleMembersPage, roleMemberPageInput } from "./role-member-directory";
import { checkLlmService } from "./llm-service-check";
import { cancelDataflowRun } from "./dataflow-run-control";
import { authorizationAuditPageInput } from "./authorization-audit-pagination";
import { workflowConfigurationToken } from "./workflow-creation-request";
import { workflowScenarioSaveSchema, workflowScenarioStartSchema } from "../shared/workflow-scenario";
import { workflowBusinessKeyMaxLength } from "../shared/workflow-business-key";
import { resourceRequestKeyPattern } from "../shared/resource-creation";
import { getWorkflowPublicationAccess } from "./workflow-publication-access";
import {
  listWorkflowCustomRoles,
  listWorkflowRoleAssignments,
  assignWorkflowCustomRole,
  revokeWorkflowCustomRole,
} from "./workflow-role-service";
import { TEMPLATE_NODE_TYPES } from "../shared/workflow-template";
import { publicAuthAccount } from "./auth-account";
import { isWorkflowRunController, workflowRunControlCapabilities } from "../shared/workflow-run-controls";
import { previewOperateApproval } from "./workflow-approval-preview";
import { parse } from "cookie";
import { searchWorkflowParticipants } from "./workflow-participant-directory";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { assistantRouter } from "./assistant-router";
import {
  adminProcedure,
  iamManageProcedure,
  protectedProcedure,
  publicProcedure,
  router,
} from "./_core/trpc";
import {
  createUser,
  ensureBootstrapAdmin,
  FLOW_SESSION_COOKIE,
  listUsers,
  listUsersPage,
  login,
  logout,
  setUserStatus,
} from "./internal-auth";
import {
  assignRole,
  createCustomRole,
  deleteCustomRole,
  getRoleAuthorizationDetails,
  getCustomRoleConfiguration,
  listAssignableRoleUsersPage,
  getUserAuthorizationDetails,
  getWorkflowAccess,
  hasSystemPermission,
  grantWorkflowMember,
  listActiveUsersForWorkflowAssignment,
  listAuthorizationAudit,
  listAuthorizationAuditPage,
  listRoles,
  listPermissionCatalog,
  listWorkflowMembers,
  recordAuthorizationAudit,
  revokeRoleAssignment,
  revokeWorkflowMember,
  updateCustomRole,
} from "./iam-service";
import {
  getRuntimeModels,
  getWorkflowRun,
  getWorkflowRunMetrics,
  listRunAlerts,
  listWorkflowRunHistoryPage,
  listWorkflowRuns,
  markRunAlertRead,
  controlWorkflowRun,
  pauseWorkflowRun,
  resumeWorkflowRun,
  signalWorkflowMessage,
  resolveDurableChildFailure,
} from "./workflow-engine";
import { submitWorkflowRun, wakeWorkflowWorker } from "./workflow-worker";
import { checkReadiness, getRuntimeInfo } from "./runtime-info";
import { changeProjectStatus, projectLifecycleInput } from "./project-lifecycle";
import { previewUserBatch, previewUserCreation } from "./iam-ai-service";
import {
  archiveWorkflow,
  compileWorkflowDraft,
  createNodeTemplate,
  createSubflow,
  createWorkflow,
  deleteNodeTemplate,
  deleteSubflow,
  diffWorkflowVersions,
  duplicateWorkflow,
  getWorkflow,
  hasWorkflowPermission,
  listArchivedWorkflows,
  listNodeTemplates,
  listSubflows,
  listWorkflowVersions,
  listWorkflows,
  listWorkflowPage,
  searchWorkflowDirectory,
  listDurableTargets,
  restoreWorkflow,
  rollbackWorkflowVersion,
  updateNodeTemplate,
  updateSubflow,
  updateWorkflow,
} from "./workflow-service";
import {
  createFolder,
  createProject,
  createProjectWorkflow,
  deleteFolder,
  exportProjectWorkflows,
  getProjectAccess,
  getProject,
  grantProjectMember,
  grantProjectUnit,
  listActiveUnits,
  listActiveUsers,
  searchActiveUnits,
  searchActiveUsers,
  listProjectMembers,
  listProjectUnits,
  listProjects,
  listProjectPage,
  projectPageInput,
  existingProjectCodes,
  getProjectLifecycleRecord,
  listProjectWorkflowAudit,
  listProjectWorkflows,
  getProjectWorkflowStatistics,
  listWarehouse,
  moveProjectWorkflow,
  resetProjectWorkflowAudit,
  revokeProjectMember,
  revokeProjectUnit,
  setProjectWorkflowAudit,
  updateFolder,
  updateProjectWorkflowInfo,
} from "./project-service";
import {
  createProjectServiceEndpoint,
  listProjectServiceEndpoints,
  setProjectServiceEndpointEnvironment,
  setProjectServiceEndpointStatus,
} from "./service-endpoint-service";
import {
  batchClaimWorkflowTasks,
  batchCompleteWorkflowTasks,
  addWorkflowTaskSigner,
  claimWorkflowTask,
  completeWorkflowTask,
  delegateWorkflowTask,
  executeWorkflowTask,
  createWorkDomain,
  getP1SystemSettings,
  getPublicGeneralSettings,
  getTaskCalendar,
  getTaskDashboard,
  getWorkflowTask,
  handoverWorkflowTask,
  reassignWorkflowTask,
  listActiveWorkDomains,
  listProcessInstances,
  listWorkDomains,
  pageProcessInstances,
  pageWorkflowTasks,
  listWorkflowTaskAssignees,
  listWorkflowTasks,
  removeWorkflowTaskSigner,
  returnWorkflowTaskToPending,
  updateP1SystemSetting,
  updateWorkDomain,
} from "./p1-service";
import {
  assignOrganizationMember,
  bindOrganizationRole,
  createOrganizationUnit,
  deleteOrganizationUnit,
  listOrganization,
  listOrganizationDirectory,
  listOrganizationMembersPage,
  organizationMemberConfiguration,
  moveOrganizationMember,
  removeOrganizationMember,
  setPrimaryOrganizationMembership,
  unbindOrganizationRole,
  updateOrganizationUnit,
} from "./organization-service";
import {
  activateDataflowSchedule,
  createDataAsset,
  createDataSource,
  createDataTag,
  createDataUdf,
  createProjectPlugin,
  deleteDataAsset,
  deleteDataSource,
  deleteDataTag,
  deleteDataUdf,
  deleteDataflowSchedule,
  deleteProjectPlugin,
  getDataflowRun,
  getDataflowArtifactRows,
  getDataflowRunLineage,
  listDataSourceTests,
  listDataflowRuns,
  pageDataflowRuns,
  listDataflowSchedules,
  listDataflows,
  listDataResources,
  listDataResourceOptions,
  pauseDataflowSchedule,
  runDataflow,
  testDataSource,
  saveDataflowScheduleDraft,
  updateDataAsset,
  updateDataSource,
  updateDataUdf,
  updateProjectPlugin,
} from "./p2-service";
import {
  checkLoginRateLimit,
  clearLoginFailures,
  loginRateLimitKey,
  recordLoginFailure,
} from "./_core/login-rate-limit";

const approvalResultSchema = z
  .object({
    decision: z.enum(["approved", "rejected", "abstained"]),
    comment: z.string().trim().max(2000).optional(),
  })
  .catchall(z.unknown());

const projectWorkflowQuery = z.object({
  projectId: z.string().min(8).max(64),
  flowType: z.enum(["state", "control", "data"]).optional(),
  auditStatus: z.enum(["init", "approved", "rejected"]).optional(),
  status: z.enum(["draft", "published"]).optional(),
  keyword: z.string().trim().max(160).optional(),
});

function assertWorkflowRunController(
  user: { id: number },
  run: unknown,
  action: string
) {
  const record = run as {
    triggeredByUserId?: unknown;
    ownerUserId?: unknown;
  } | null;
  if (!isWorkflowRunController(user.id, record)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `仅流程发起人或流程所有者可${action}。`,
    });
  }
}

import { directoryImportRouter } from "./directory-import-router";

export const appRouter = router({
  directoryImport: directoryImportRouter,
  connector: connectorRouter,
  system: systemRouter,
  assistant: assistantRouter,
  auth: router({
    bootstrapStatus: publicProcedure.query(async () => {
      await ensureBootstrapAdmin();
      return {
        configured: Boolean(
          process.env.FLOW_BOOTSTRAP_ADMIN_USERNAME &&
            process.env.FLOW_BOOTSTRAP_ADMIN_PASSWORD
        ),
      };
    }),
    me: publicProcedure.query(async ({ ctx }) => {
      await ensureBootstrapAdmin();
      return publicAuthAccount(ctx.user);
    }),
    login: publicProcedure
      .input(
        z.object({
          username: z.string().trim().min(3).max(64),
          password: z.string().min(12).max(256),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const loginKey = loginRateLimitKey(
          input.username,
          ctx.req.ip ?? "unknown"
        );
        const rateLimit = await checkLoginRateLimit(loginKey);
        if (!rateLimit.allowed) {
          ctx.res.setHeader("retry-after", String(rateLimit.retryAfterSeconds));
          throw new TRPCError({
            code: "TOO_MANY_REQUESTS",
            message: `登录失败次数过多，请 ${rateLimit.retryAfterSeconds} 秒后重试。`,
          });
        }
        const result = await login(
          input.username,
          input.password,
          ctx.req.headers["user-agent"]
        );
        if (!result) {
          const failure = await recordLoginFailure(loginKey);
          if (!failure.allowed)
            ctx.res.setHeader("retry-after", String(failure.retryAfterSeconds));
          throw new TRPCError({
            code: failure.allowed ? "UNAUTHORIZED" : "TOO_MANY_REQUESTS",
            message: failure.allowed
              ? "用户名或密码错误，或账号已停用。"
              : `登录失败次数过多，请 ${failure.retryAfterSeconds} 秒后重试。`,
          });
        }
        await clearLoginFailures(loginKey);
        ctx.res.cookie(FLOW_SESSION_COOKIE, result.token, {
          ...getSessionCookieOptions(ctx.req),
          httpOnly: true,
          sameSite: "lax",
          maxAge: 7 * 24 * 60 * 60 * 1000,
        });
        return publicAuthAccount(result.user);
      }),
    logout: publicProcedure.mutation(async ({ ctx }) => {
      await logout(
        parse(ctx.req.headers.cookie ?? "")[FLOW_SESSION_COOKIE],
        ctx.user?.id
      );
      ctx.res.clearCookie(FLOW_SESSION_COOKIE, {
        ...getSessionCookieOptions(ctx.req),
        maxAge: -1,
      });
      return { success: true } as const;
    }),
  }),
  iam: router({
    users: iamManageProcedure.query(() => listUsers()),
    userDirectory: iamManageProcedure
      .input(
        z.object({
          search: z.string().trim().max(160).default(""),
          offset: z.number().int().min(0).max(1_000_000).default(0),
          limit: z.number().int().min(1).max(100).default(20),
          status: z.enum(["active", "disabled"]).optional(),
          unitId: z.string().uuid().optional(),
          unassigned: z.boolean().optional(),
        })
      )
      .query(({ input }) => listUsersPage(input)),
    roleAssignableUsers: iamManageProcedure
      .input(
        z.object({
          roleId: z.number().int().positive(),
          search: z.string().trim().max(160).default(""),
          offset: z.number().int().min(0).max(1_000_000).default(0),
          limit: z.number().int().min(1).max(100).default(20),
        })
      )
      .query(({ input }) => listAssignableRoleUsersPage(input)),
    previewUserCreation: iamManageProcedure
      .input(
        z.object({
          username: z.string().trim().max(64).optional(),
          name: z.string().trim().min(1).max(160),
          email: z.string().email().optional(),
          role: z.enum(["user", "admin"]).default("user"),
          organizationHint: z.string().trim().max(160).optional(),
          managerHint: z.string().trim().max(160).optional(),
        })
      )
      .mutation(({ input }) => previewUserCreation(input)),
    previewUserBatch: iamManageProcedure
      .input(
        z.object({
          goal: z.string().trim().min(3).max(2000),
          maxUsers: z.number().int().min(1).max(30).default(10),
          defaultRole: z.enum(["user", "admin"]).default("user"),
        })
      )
      .mutation(({ input }) => previewUserBatch(input)),
    createUser: iamManageProcedure
      .input(
        z.object({
          username: z.string().trim().min(3).max(64),
          password: z.string().min(12).max(256),
          name: z.string().trim().min(1).max(160),
          email: z.string().email().optional(),
          role: z.enum(["user", "admin"]).default("user"),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const userId = await createUser(input, { actorUserId: ctx.user.id, actorTokenVersion: ctx.user.tokenVersion });
        return { success: true, userId };
      }),
    createUsersBatch: iamManageProcedure
      .input(
        z.object({
          users: z
            .array(
              z.object({
                username: z.string().trim().min(3).max(64),
                password: z.string().min(12).max(256),
                name: z.string().trim().min(1).max(160),
                email: z.string().email().optional(),
                role: z.enum(["user", "admin"]).default("user"),
              })
            )
            .min(1)
            .max(30),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const results: Array<{
          username: string;
          success: boolean;
          userId?: number;
          error?: string;
        }> = [];
        for (const account of input.users) {
          try {
            const userId = await createUser(account, {
              actorUserId: ctx.user.id,
              actorTokenVersion: ctx.user.tokenVersion,
              details: { source: "ai_batch_preview" },
            });
            results.push({ username: account.username, success: true, userId });
          } catch (error) {
            results.push({
              username: account.username,
              success: false,
              error: error instanceof Error ? error.message : "创建失败",
            });
          }
        }
        return {
          results,
          created: results.filter(result => result.success).length,
          failed: results.filter(result => !result.success).length,
        };
      }),
    updateUserStatus: iamManageProcedure
      .input(
        z.object({
          userId: z.number().int().positive(),
          status: z.enum(["active", "disabled"]),
          expectedStatus: z.enum(["active", "disabled"]).optional(),
          expectedVersion: z.number().int().positive().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        return setUserStatus(input.userId, input.status, {
          actorUserId: ctx.user.id, expectedStatus: input.expectedStatus, expectedVersion: input.expectedVersion,
        });
      }),
    permissionCatalog: iamManageProcedure.query(() => listPermissionCatalog()),
    roles: iamManageProcedure
      .input(
        z
          .object({ scope: z.enum(["system", "workflow"]).optional() })
          .optional()
      )
      .query(async ({ input }) => listRoles(input?.scope)),
    userAuthorizationDetails: iamManageProcedure
      .input(z.object({ userId: z.number().int().positive() }))
      .query(({ input }) => getUserAuthorizationDetails(input.userId)),
    resourceAccess: iamManageProcedure
      .input(z.object({ userId: z.number().int().positive(), workflowId: z.string().min(8).max(64), taskId: z.string().min(8).max(64).optional() }))
      .query(async ({ ctx, input }) => (await import("./resource-access-diagnostics")).diagnoseResourceAccess(ctx.user,input)),
    roleAuthorizationDetails: iamManageProcedure
      .input(z.object({ roleId: z.number().int().positive() }))
      .query(({ input }) => getRoleAuthorizationDetails(input.roleId)),
    roleAuthorizationOverview: iamManageProcedure
      .input(z.object({ roleId: z.number().int().positive() }))
      .query(({ input }) => getRoleAuthorizationOverview(input.roleId)),
    roleMembersPage: iamManageProcedure
      .input(roleMemberPageInput)
      .query(({ input }) => listRoleMembersPage(input)),
    assignSystemRole: iamManageProcedure
      .input(
        z.object({
          userId: z.number().int().positive(),
          roleCode: z.string().min(1).max(64),
          expiresAt: z.date().optional(),
          note: z.string().max(320).optional(),
          expectedConfigToken: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await assignRole({
          userId: input.userId,
          roleCode: input.roleCode,
          scopeType: "system",
          grantedByUserId: ctx.user.id,
          actorTokenVersion: ctx.user.tokenVersion,
          expectedConfigToken: input.expectedConfigToken,
          expiresAt: input.expiresAt,
          note: input.note,
        });
        return { success: true };
      }),
    revokeRoleAssignment: iamManageProcedure
      .input(z.object({ assignmentId: z.string().uuid() }))
      .mutation(async ({ ctx, input }) => {
        await revokeRoleAssignment({
          ...input,
          revokedByUserId: ctx.user.id,
          actorTokenVersion: ctx.user.tokenVersion,
        });
        return { success: true };
      }),
    customRoleConfiguration: iamManageProcedure
      .input(z.object({ code: z.string().min(10).max(64) }))
      .query(({ input }) => getCustomRoleConfiguration(input.code)),
    createCustomRole: iamManageProcedure
      .input(
        z.object({
          code: z.string().min(10).max(64),
          name: z.string().trim().min(1).max(120),
          description: z.string().max(2000).optional(),
          scope: z.enum(["system", "workflow"]),
          permissions: z
            .array(
              z.enum([
                "workflow:create",
                "workflow:view",
                "workflow:edit",
                "workflow:publish",
                "workflow:run",
                "workflow:members:manage",
                "iam:manage",
                "directory:preview",
              ])
            )
            .min(1),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await createCustomRole({ ...input, actorUserId: ctx.user.id, actorTokenVersion: ctx.user.tokenVersion });
        return { success: true };
      }),
    updateCustomRole: iamManageProcedure
      .input(
        z.object({
          code: z.string().min(10).max(64),
          expectedConfigToken: z.string().regex(/^[a-f0-9]{64}$/, "请重新读取角色配置后重试。").optional(),
          name: z.string().trim().min(1).max(120).optional(),
          description: z.string().max(2000).nullable().optional(),
          permissions: z
            .array(
              z.enum([
                "workflow:create",
                "workflow:view",
                "workflow:edit",
                "workflow:publish",
                "workflow:run",
                "workflow:members:manage",
                "iam:manage",
                "directory:preview",
              ])
            )
            .min(1)
            .optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await updateCustomRole({ ...input, actorUserId: ctx.user.id, actorTokenVersion: ctx.user.tokenVersion });
        return { success: true };
      }),
    deleteCustomRole: iamManageProcedure
      .input(z.object({ code: z.string().min(10).max(64), expectedConfigToken: z.string().regex(/^[a-f0-9]{64}$/, "请重新读取角色配置后重试。").optional() }))
      .mutation(async ({ ctx, input }) => {
        await deleteCustomRole({ ...input, actorUserId: ctx.user.id, actorTokenVersion: ctx.user.tokenVersion });
        return { success: true };
      }),
    authorizationAuditPage: iamManageProcedure
      .input(authorizationAuditPageInput)
      .query(({ input }) => listAuthorizationAuditPage(input)),
    authorizationAudit: iamManageProcedure
      .input(
        z
          .object({ limit: z.number().int().min(1).max(200).default(100) })
          .optional()
      )
      .query(({ input }) => listAuthorizationAudit(input?.limit)),
  }),
  project: router({
    previewImport: protectedProcedure
      .input(z.object({ batchId: z.uuid(), expectedRevision: z.number().int().nonnegative(), csv: z.string().max(projectCorrectionByteLimit) }))
      .mutation(({ctx,input}) => previewProjectImport(ctx.user,input)),
    commitImport: protectedProcedure
      .input(z.object({ batchId: z.uuid(), expectedRevision: z.number().int().positive() }))
      .mutation(({ctx,input}) => commitProjectImport(ctx.user,input)),
    importHistory: protectedProcedure.query(({ ctx }) => projectImportHistory(ctx.user)),
    importStatus: protectedProcedure
      .input(z.object({ batchId: z.uuid().optional() }))
      .query(({ctx,input}) => projectImportStatus(ctx.user,input.batchId)),
    get: protectedProcedure
      .input(z.object({ projectId: z.string().min(8).max(64) }))
      .query(({ ctx, input }) => getProject(ctx.user, input.projectId)),
    list: protectedProcedure.query(({ ctx }) => listProjects(ctx.user)),
    page: protectedProcedure.input(projectPageInput).query(({ ctx, input }) => listProjectPage(ctx.user, input)),
    lifecyclePreview: protectedProcedure.input(z.object({ projectId: z.string().min(8).max(64) }))
      .query(({ ctx, input }) => getProjectLifecycleRecord(ctx.user, input.projectId)),
    changeStatus: protectedProcedure.input(projectLifecycleInput)
      .mutation(({ ctx, input }) => changeProjectStatus(ctx.user, input)),
    existingCodes: protectedProcedure.input(z.object({ codes: z.array(z.string().trim().min(2).max(64)).min(1).max(500) }))
      .query(({ ctx, input }) => existingProjectCodes(ctx.user, input.codes)),
    access: protectedProcedure
      .input(z.object({ projectId: z.string().min(8).max(64) }))
      .query(({ ctx, input }) => getProjectAccess(ctx.user, input.projectId)),
    serviceEndpoints: protectedProcedure
      .input(z.object({ projectId: z.string().min(8).max(64) }))
      .query(({ ctx, input }) =>
        listProjectServiceEndpoints(ctx.user, input.projectId)
      ),
    createServiceEndpoint: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          refCode: z.string().trim().min(2).max(64),
          name: z.string().trim().min(1).max(160),
          baseUrl: z.string().trim().url().max(2048),
          targetEnvironment: z.enum([
            "development",
            "test",
            "staging",
            "production",
          ]),
          secretRef: z.string().trim().max(255).nullable().optional(),
          authHeaderName: z.string().trim().max(128).nullable().optional(),
          authScheme: z.string().trim().max(32).nullable().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        id: await createProjectServiceEndpoint(ctx.user, input),
      })),
    setServiceEndpointEnvironment: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          id: z.string().uuid(),
          targetEnvironment: z.enum([
            "development",
            "test",
            "staging",
            "production",
          ]),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await setProjectServiceEndpointEnvironment(ctx.user, input),
      })),
    setServiceEndpointStatus: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          id: z.string().uuid(),
          status: z.enum(["active", "disabled"]),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await setProjectServiceEndpointStatus(ctx.user, input),
      })),
    create: protectedProcedure
      .input(
        z.object({
          code: z.string().trim().min(2).max(64),
          name: z.string().trim().min(1).max(160),
          description: z.string().trim().max(2000).optional(),
          domainId: z.string().uuid().nullable().optional(),
          visibleUserIds: z.array(z.number().int()).optional(),
          visibleUnitIds: z.array(z.string()).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        id: await createProject(ctx.user, input),
      })),
    activeDomains: protectedProcedure.query(async ({ ctx }) => {
      if (!(await hasSystemPermission(ctx.user, "workflow:create")))
        throw new Error("当前账号无权读取可授权工作域。");
      return listActiveWorkDomains();
    }),
    workflowStatistics: protectedProcedure.input(projectWorkflowQuery)
      .query(({ctx,input}) => getProjectWorkflowStatistics(ctx.user,input.projectId,input)),
    workflows: protectedProcedure
      .input(projectWorkflowQuery)
      .query(({ ctx, input }) =>
        listProjectWorkflows(ctx.user, input.projectId, input)
      ),
    createWorkflow: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          requestKey: z.string().regex(resourceRequestKeyPattern).optional(),
          processCode: z.string().trim().min(2).max(64).optional(),
          name: z.string().trim().min(1).max(160),
          description: z.string().trim().max(1200).optional(),
          flowType: z.enum(["state", "control", "data"]),
          creationSource: z.enum(["manual", "warehouse"]).default("manual"),
          dataSourceId: z.string().min(8).max(64).nullable().optional(),
          folderId: z.string().min(8).max(64).nullable().optional(),
          definition: z.unknown().optional(),
        })
      )
      .mutation(({ ctx, input }) => createProjectWorkflow(ctx.user, input)),
    updateWorkflowInfo: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          workflowId: z.string().min(8).max(64),
          expectedConfigToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
          name: z.string().trim().min(1).max(160),
          description: z.string().trim().max(1200).nullable().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await updateProjectWorkflowInfo(ctx.user, input),
      })),
    auditWorkflow: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          workflowId: z.string().min(8).max(64),
          expectedDefinitionVersion: z.number().int().min(1),
          expectedAuditStatus: z.enum(["init", "approved", "rejected"]),
          auditStatus: z.enum(["approved", "rejected"]),
        })
      )
      .mutation(({ ctx, input }) => setProjectWorkflowAudit(ctx.user, input)),
    resetWorkflowAudit: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          workflowId: z.string().min(8).max(64),
          expectedDefinitionVersion: z.number().int().min(1),
          expectedAuditStatus: z.enum(["init", "approved", "rejected"]),
        })
      )
      .mutation(({ ctx, input }) => resetProjectWorkflowAudit(ctx.user, input)),
    workflowAudit: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          workflowId: z.string().min(8).max(64),
        })
      )
      .query(({ ctx, input }) => listProjectWorkflowAudit(ctx.user, input)),
    members: protectedProcedure
      .input(z.object({ projectId: z.string().min(8).max(64) }))
      .query(({ ctx, input }) => listProjectMembers(ctx.user, input.projectId)),
    customRoles: protectedProcedure
      .input(z.object({ workflowId: z.string().min(8).max(64) }))
      .query(({ ctx, input }) =>
        listWorkflowCustomRoles(ctx.user, input.workflowId)
      ),
    customRoleAssignments: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          page: z.number().int().min(0).max(1000000).default(0),
          query: z.string().max(100).optional(),
        })
      )
      .query(({ ctx, input }) => listWorkflowRoleAssignments(ctx.user, input)),
    assignCustomRole: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          userId: z.number().int().positive(),
          roleCode: z.string().min(10).max(68),
          expectedConfigToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
          expiresAt: z.date().nullable().optional(),
        })
      )
      .mutation(({ ctx, input }) => assignWorkflowCustomRole(ctx.user, input)),
    revokeCustomRole: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          assignmentId: z.string().uuid(),
        })
      )
      .mutation(({ ctx, input }) => revokeWorkflowCustomRole(ctx.user, input)),
    grantMember: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          userId: z.number().int().positive(),
          role: z.enum(["owner", "designer", "operator", "viewer"]),
          expiresAt: z.date().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await grantProjectMember(ctx.user, input),
      })),
    revokeMember: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          userId: z.number().int().positive(),
          assignmentId: z.string().min(8).max(64).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await revokeProjectMember(ctx.user, input),
      })),
    units: protectedProcedure
      .input(z.object({ projectId: z.string().min(8).max(64) }))
      .query(({ ctx, input }) => listProjectUnits(ctx.user, input.projectId)),
    grantUnit: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          unitId: z.string().min(8).max(64),
          role: z
            .enum(["owner", "designer", "operator", "viewer"])
            .default("viewer"),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await grantProjectUnit(ctx.user, input),
      })),
    revokeUnit: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          unitId: z.string().min(8).max(64),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await revokeProjectUnit(ctx.user, input),
      })),
    activeUnits: protectedProcedure.query(({ ctx }) =>
      listActiveUnits(ctx.user)
    ),
    searchActiveUnits: protectedProcedure
      .input(
        z.object({
          query: z.string().trim().min(1).max(80),
          projectId: z.string().min(8).max(64).optional(),
        })
      )
      .query(({ ctx, input }) => searchActiveUnits(ctx.user, input)),
    activeUsers: protectedProcedure.query(({ ctx }) =>
      listActiveUsers(ctx.user)
    ),
    searchActiveUsers: protectedProcedure
      .input(
        z.object({
          query: z.string().trim().min(1).max(80),
          projectId: z.string().min(8).max(64).optional(),
        })
      )
      .query(({ ctx, input }) => searchActiveUsers(ctx.user, input)),
    warehouse: protectedProcedure
      .input(z.object({ projectId: z.string().min(8).max(64) }))
      .query(({ ctx, input }) => listWarehouse(ctx.user, input.projectId)),
    previewWorkflowImport: protectedProcedure
      .input(z.object({ projectId: z.string().min(8).max(64), payload: z.unknown(), preserveCodes: z.boolean().default(false) }))
      .mutation(async ({ ctx, input }) => (await import("./warehouse-import")).previewWarehouseImport(ctx.user, input)),
    exportWorkflows: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          workflowIds: z.array(z.string().min(8).max(64)).min(1).max(100),
        })
      )
      .query(({ ctx, input }) => exportProjectWorkflows(ctx.user, input)),
    createFolder: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          name: z.string().trim().min(1).max(160),
          parentId: z.string().min(8).max(64).nullable().optional(),
          description: z.string().trim().max(2000).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        id: await createFolder(ctx.user, input),
      })),
    updateFolder: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          folderId: z.string().min(8).max(64),
          name: z.string().trim().min(1).max(160).optional(),
          description: z.string().trim().max(2000).nullable().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await updateFolder(ctx.user, input),
      })),
    deleteFolder: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          folderId: z.string().min(8).max(64),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await deleteFolder(ctx.user, input),
      })),
    moveWorkflow: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          workflowId: z.string().min(8).max(64),
          folderId: z.string().min(8).max(64).nullable().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await moveProjectWorkflow(ctx.user, input),
      })),
  }),
  data: router({
    runReceipt: protectedProcedure
      .input(z.object({ projectId: z.string().min(8).max(64), workflowId: z.string().min(8).max(64), mode: z.enum(["formal","test"]).optional(), idempotencyKey: z.string().regex(resourceRequestKeyPattern) }))
      .query(({ctx,input}) => dataflowRunReceipt(ctx.user,input)),
    resourceOptions: protectedProcedure
      .input(z.object({ projectId: z.string().min(8).max(64) }))
      .query(({ ctx, input }) =>
        listDataResourceOptions(ctx.user, input.projectId)
      ),
    resources: protectedProcedure
      .input(z.object({ projectId: z.string().min(8).max(64) }))
      .query(({ ctx, input }) => listDataResources(ctx.user, input.projectId)),
    createSource: protectedProcedure
      .input(
        z.object({
          requestKey: z.string().regex(resourceRequestKeyPattern).optional(),
          projectId: z.string().min(8).max(64),
          name: z.string().trim().min(1).max(160),
          sourceType: z.enum(["jdbc", "api", "file", "inline"]),
          connection: z.record(z.string(), z.unknown()),
          credentialRef: z.string().trim().max(255).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        id: await createDataSource(ctx.user, input),
      })),
    updateSource: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          sourceId: z.string().min(8).max(64),
          name: z.string().trim().min(1).max(160).optional(),
          status: z.enum(["draft", "disabled"]).optional(),
          connection: z.record(z.string(), z.unknown()).optional(),
          credentialRef: z.string().trim().max(255).nullable().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await updateDataSource(ctx.user, input),
      })),
    deleteSource: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          sourceId: z.string().min(8).max(64),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await deleteDataSource(
          ctx.user,
          input.projectId,
          input.sourceId
        ),
      })),
    createAsset: protectedProcedure
      .input(
        z.object({
          requestKey: z.string().regex(resourceRequestKeyPattern).optional(),
          projectId: z.string().min(8).max(64),
          sourceId: z.string().min(8).max(64).nullable().optional(),
          name: z.string().trim().min(1).max(160),
          assetType: z.enum(["table", "view", "file", "endpoint", "dataset"]),
          schema: z.array(z.unknown()).max(100),
          sample: z.array(z.unknown()).max(200).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        id: await createDataAsset(ctx.user, input),
      })),
    updateAsset: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          assetId: z.string().min(8).max(64),
          name: z.string().trim().min(1).max(160).optional(),
          schema: z.array(z.unknown()).max(100).optional(),
          sample: z.array(z.unknown()).max(200).optional(),
          status: z.enum(["active", "disabled"]).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await updateDataAsset(ctx.user, input),
      })),
    deleteAsset: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          assetId: z.string().min(8).max(64),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await deleteDataAsset(
          ctx.user,
          input.projectId,
          input.assetId
        ),
      })),
    createUdf: protectedProcedure
      .input(
        z.object({
          requestKey: z.string().regex(resourceRequestKeyPattern).optional(),
          projectId: z.string().min(8).max(64),
          name: z.string().trim().min(1).max(160),
          udfType: z.enum(["sql", "javascript", "python", "jar"]),
          description: z.string().trim().max(2000).optional(),
          params: z.array(z.unknown()).max(40).optional(),
          returnType: z.string().trim().max(160).optional(),
          artifactRef: z.string().trim().max(255).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        id: await createDataUdf(ctx.user, input),
      })),
    updateUdf: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          udfId: z.string().min(8).max(64),
          name: z.string().trim().min(1).max(160).optional(),
          description: z.string().trim().max(2000).nullable().optional(),
          params: z.array(z.unknown()).max(40).optional(),
          returnType: z.string().trim().max(160).nullable().optional(),
          status: z.enum(["draft", "approved", "disabled"]).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await updateDataUdf(ctx.user, input),
      })),
    deleteUdf: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          udfId: z.string().min(8).max(64),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await deleteDataUdf(ctx.user, input.projectId, input.udfId),
      })),
    createTag: protectedProcedure
      .input(
        z.object({
          requestKey: z.string().regex(resourceRequestKeyPattern).optional(),
          projectId: z.string().min(8).max(64),
          name: z.string().trim().min(1).max(80),
          color: z
            .string()
            .regex(/^#[0-9a-fA-F]{6}$/)
            .optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        id: await createDataTag(ctx.user, input),
      })),
    deleteTag: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          tagId: z.string().min(8).max(64),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await deleteDataTag(ctx.user, input.projectId, input.tagId),
      })),
    createPlugin: protectedProcedure
      .input(
        z.object({
          requestKey: z.string().regex(resourceRequestKeyPattern).optional(),
          projectId: z.string().min(8).max(64),
          name: z.string().trim().min(1).max(160),
          pluginType: z.enum(["transform", "connector", "visualization"]),
          version: z.string().trim().min(1).max(64),
          config: z.record(z.string(), z.unknown()).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        id: await createProjectPlugin(ctx.user, input),
      })),
    updatePlugin: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          pluginId: z.string().min(8).max(64),
          status: z.enum(["enabled", "disabled"]).optional(),
          version: z.string().trim().min(1).max(64).optional(),
          config: z.record(z.string(), z.unknown()).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await updateProjectPlugin(ctx.user, input),
      })),
    deletePlugin: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          pluginId: z.string().min(8).max(64),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await deleteProjectPlugin(
          ctx.user,
          input.projectId,
          input.pluginId
        ),
      })),
    flows: protectedProcedure
      .input(z.object({ projectId: z.string().min(8).max(64) }))
      .query(({ ctx, input }) => listDataflows(ctx.user, input.projectId)),
    run: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          workflowId: z.string().min(8).max(64),
          mode: z.enum(["formal", "test"]).optional(),
          data: z.record(z.string(), z.unknown()).optional(),
          idempotencyKey: z.string().regex(resourceRequestKeyPattern).optional(),
          expectedDefinitionVersion: z.number().int().positive().optional(),
          expectedExecutionPlanHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
        })
      )
      .mutation(({ ctx, input }) => runDataflow(ctx.user, input)),
    runs: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          workflowId: z.string().min(8).max(64).optional(),
          limit: z.number().int().min(1).max(200).optional(),
          summaryOnly: z.boolean().optional(),
        })
      )
      .query(({ ctx, input }) => listDataflowRuns(ctx.user, input)),
    runPage: protectedProcedure
      .input(z.object({
        projectId: z.string().min(8).max(64), workflowId: z.string().min(8).max(64).optional(),
        limit: z.number().int().min(1).max(100).default(10), cursor: z.string().max(512).optional(),
        search: z.string().trim().max(100).optional(), trigger: z.string().trim().max(80).optional(),
        status: z.enum(["queued", "running", "success", "failed", "cancelled"]).optional(),
        createdFrom: z.date().optional(), createdBefore: z.date().optional(),
      }))
      .query(({ctx,input}) => pageDataflowRuns(ctx.user,input)),
    runDetail: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          runId: z.string().min(8).max(64),
        })
      )
      .query(({ ctx, input }) => getDataflowRun(ctx.user, input)),
    artifactRows: protectedProcedure.input(z.object({
      projectId: z.string().min(8).max(64), runId: z.string().min(8).max(64), artifactId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
      offset: z.number().int().min(0).max(100000), limit: z.number().int().min(1).max(200),
    })).query(({ ctx, input }) => getDataflowArtifactRows(ctx.user, input)),
    cancelRun: protectedProcedure
      .input(z.object({ projectId: z.string().min(8).max(64), runId: z.string().min(8).max(64), reason: z.string().trim().min(1).max(500) }))
      .mutation(({ ctx, input }) => cancelDataflowRun(ctx.user, input, parse(ctx.req.headers.cookie ?? "")[FLOW_SESSION_COOKIE])),
    runLineage: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          runId: z.string().min(8).max(64),
        })
      )
      .query(({ ctx, input }) => getDataflowRunLineage(ctx.user, input)),
    testSource: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          sourceId: z.string().min(8).max(64),
        })
      )
      .mutation(({ ctx, input }) => testDataSource(ctx.user, input)),
    sourceTests: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          sourceId: z.string().min(8).max(64).optional(),
          limit: z.number().int().min(1).max(100).optional(),
        })
      )
      .query(({ ctx, input }) => listDataSourceTests(ctx.user, input)),
    schedules: protectedProcedure
      .input(z.object({ projectId: z.string().min(8).max(64) }))
      .query(({ ctx, input }) =>
        listDataflowSchedules(ctx.user, input.projectId)
      ),
    saveScheduleDraft: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          workflowId: z.string().min(8).max(64),
          cronExpression: z.string().trim().min(9).max(96),
          expectedRevision: z.number().int().min(0).optional(),
        })
      )
      .mutation(({ ctx, input }) => saveDataflowScheduleDraft(ctx.user, input)),
    activateSchedule: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          workflowId: z.string().min(8).max(64),
          expectedRevision: z.number().int().min(0).optional(),
        })
      )
      .mutation(({ ctx, input }) => activateDataflowSchedule(ctx.user, input)),
    pauseSchedule: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          workflowId: z.string().min(8).max(64),
          expectedRevision: z.number().int().min(0).optional(),
        })
      )
      .mutation(({ ctx, input }) => pauseDataflowSchedule(ctx.user, input)),
    deleteSchedule: protectedProcedure
      .input(
        z.object({
          projectId: z.string().min(8).max(64),
          workflowId: z.string().min(8).max(64),
          expectedRevision: z.number().int().min(0).optional(),
        })
      )
      .mutation(({ ctx, input }) => deleteDataflowSchedule(ctx.user, input)),
  }),
  task: router({
    dashboard: protectedProcedure.query(({ ctx }) =>
      getTaskDashboard(ctx.user)
    ),
    list: protectedProcedure
      .input(
        z.object({
          view: z.enum(["todo", "done", "initiated", "all"]),
          projectId: z.string().min(8).max(64).optional(),
          runId: z.string().min(8).max(64).optional(),
          summaryOnly: z.boolean().optional(),
          status: z
            .enum(["pending", "claimed", "completed", "cancelled"])
            .optional(),
          limit: z.number().int().min(1).max(200).optional(),
        })
      )
      .query(({ ctx, input }) => listWorkflowTasks(ctx.user, input)),
    page: protectedProcedure
      .input(
        z.object({
          view: z.enum(["todo", "done", "initiated", "all"]),
          projectId: z.string().min(8).max(64).optional(),
          runId: z.string().min(8).max(64).optional(),
          status: z.string().trim().min(1).max(120).optional(),
          search: z.string().trim().max(200).optional(),
          createdAtFrom: z.coerce.date().optional(),
          createdAtBefore: z.coerce.date().optional(),
          limit: z.number().int().min(1).max(100).default(50),
          cursor: z.string().max(512).optional(),
        })
      )
      .query(({ ctx, input }) => pageWorkflowTasks(ctx.user, input)),
    instances: protectedProcedure
      .input(
        z.object({
          view: z.enum(["initiated", "all"]),
          limit: z.number().int().min(1).max(200).optional(),
        })
      )
      .query(({ ctx, input }) => listProcessInstances(ctx.user, input)),
    instancePage: protectedProcedure
      .input(
        z.object({
          view: z.enum(["initiated", "all"]),
          status: z.string().trim().min(1).max(120).optional(),
          search: z.string().trim().max(200).optional(),
          businessKey: z.string().trim().min(1).max(workflowBusinessKeyMaxLength).optional(),
          createdAtFrom: z.coerce.date().optional(),
          createdAtBefore: z.coerce.date().optional(),
          limit: z.number().int().min(1).max(100).default(50),
          cursor: z.string().max(512).optional(),
        })
      )
      .query(({ ctx, input }) => pageProcessInstances(ctx.user, input)),
    calendar: protectedProcedure
      .input(
        z
          .object({
            start: z.coerce.date(),
            end: z.coerce.date(),
            limit: z.number().int().min(1).max(200).default(200),
            cursor: z.string().max(512).optional(),
          })
          .refine(range => range.start < range.end, {
            message: "日历查询的起止时间无效。",
          })
      )
      .query(({ ctx, input }) => getTaskCalendar(ctx.user, input)),
    get: protectedProcedure
      .input(z.object({ taskId: z.string().uuid() }))
      .query(async ({ ctx, input }) => {
        const task = await getWorkflowTask(ctx.user, input.taskId);
        if (!task) throw new Error("人工任务不存在或无访问权限。 ");
        return task;
      }),
    signalMessage: protectedProcedure
      .input(
        z.object({
          runId: z.string().min(8).max(64),
          messageName: z.string().trim().min(1).max(128),
          correlationKey: z.string().min(1).max(255),
          payload: z.record(z.string(), z.unknown()).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const run = await getWorkflowRun(input.runId);
        if (
          !run ||
          !(await hasWorkflowPermission(
            ctx.user,
            String(run.workflowId),
            "workflow:run"
          ))
        )
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "无权触发此流程消息。",
          });
        assertWorkflowRunController(ctx.user, run, "触发此流程消息");
        const result = await signalWorkflowMessage(input);
        wakeWorkflowWorker();
        return result;
      }),
    assignees: protectedProcedure
      .input(
        z.object({
          taskId: z.string().uuid(),
          search: z.string().trim().max(100).optional(),
        })
      )
      .query(({ ctx, input }) =>
        listWorkflowTaskAssignees(ctx.user, input.taskId, input.search)
      ),
    claim: protectedProcedure
      .input(z.object({ taskId: z.string().uuid() }))
      .mutation(({ ctx, input }) => claimWorkflowTask(ctx.user, input.taskId)),
    complete: protectedProcedure
      .input(
        z.object({
          taskId: z.string().uuid(),
          result: approvalResultSchema,
        })
      )
      .mutation(({ ctx, input }) =>
        completeWorkflowTask(ctx.user, input.taskId, input.result).catch(throwTaskSubmissionError)
      ),
    execute: protectedProcedure
      .input(
        z.object({
          taskId: z.string().uuid(),
          result: approvalResultSchema,
          expectedOwnerVersion: z.number().int().nonnegative().optional(),
        })
      )
      .mutation(({ ctx, input }) =>
        executeWorkflowTask(ctx.user, input.taskId, input.result, input.expectedOwnerVersion).catch(throwTaskSubmissionError)
      ),
    handover: protectedProcedure
      .input(
        z.object({
          taskId: z.string().uuid(),
          targetUserId: z.number().int().positive(),
        })
      )
      .mutation(({ ctx, input }) => handoverWorkflowTask(ctx.user, input)),
    delegate: protectedProcedure
      .input(
        z.object({
          taskId: z.string().uuid(),
          targetUserId: z.number().int().positive(),
        })
      )
      .mutation(({ ctx, input }) => delegateWorkflowTask(ctx.user, input)),
    reassign: protectedProcedure
      .input(
        z.object({
          taskId: z.string().uuid(),
          targetUserId: z.number().int().positive(),
          ownerVersion: z.number().int().nonnegative(),
          reason: z.string().trim().min(3).max(500),
        })
      )
      .mutation(({ ctx, input }) => reassignWorkflowTask(ctx.user, input)),
    addSigner: protectedProcedure
      .input(
        z.object({
          taskId: z.string().uuid(),
          targetUserId: z.number().int().positive(),
          memberVersion: z.number().int().nonnegative(),
        })
      )
      .mutation(({ ctx, input }) => addWorkflowTaskSigner(ctx.user, input)),
    removeSigner: protectedProcedure
      .input(
        z.object({
          taskId: z.string().uuid(),
          memberTaskId: z.string().uuid(),
          memberVersion: z.number().int().nonnegative(),
        })
      )
      .mutation(({ ctx, input }) => removeWorkflowTaskSigner(ctx.user, input)),
    returnToPending: protectedProcedure
      .input(z.object({ taskId: z.string().uuid() }))
      .mutation(({ ctx, input }) =>
        returnWorkflowTaskToPending(ctx.user, input.taskId)
      ),
    batchClaim: protectedProcedure
      .input(z.object({ taskIds: z.array(z.string().uuid()).min(1).max(20) }))
      .mutation(({ ctx, input }) =>
        batchClaimWorkflowTasks(ctx.user, Array.from(new Set(input.taskIds)))
      ),
    batchComplete: protectedProcedure
      .input(
        z.object({
          taskIds: z.array(z.string().uuid()).min(1).max(20),
          result: approvalResultSchema,
        })
      )
      .mutation(({ ctx, input }) =>
        batchCompleteWorkflowTasks(
          ctx.user,
          Array.from(new Set(input.taskIds)),
          input.result
        )
      ),
  }),
  config: router({
    publicGeneral: publicProcedure.query(() => getPublicGeneralSettings()),
    runtimeInfo: adminProcedure.query(async () => getRuntimeInfo(await getLlmServiceStatus(), await effectiveWorkerStatus())),
    modelService: adminProcedure.query(() => getLlmServiceStatus()),
    checkModelService: adminProcedure.input(z.object({ mode: z.enum(["models", "chat"]), expectedConfigToken: z.string().regex(/^[a-f0-9]{64}$/) })).mutation(({ input }) => checkLlmService(input.mode, input.expectedConfigToken)),
    readiness: adminProcedure.query(() => checkReadiness()),
    settings: adminProcedure.query(() => getP1SystemSettings()),
    updateSetting: adminProcedure
      .input(
        z.object({
          key: z.enum(["general", "approval", "llm"]),
          value: z.record(z.string(), z.unknown()),
          llmCredential: z.discriminatedUnion("action", [z.object({ action: z.literal("replace"), apiKey: z.string().min(1).max(8192) }), z.object({ action: z.literal("clear") })]).optional(),
          expectedConfigToken: z.string().regex(/^[a-f0-9]{64}$/, "请重新读取系统设置后重试。").optional(),
        })
      )
      .mutation(({ ctx, input }) =>
        updateP1SystemSetting(ctx.user, input.key, input.value, input.expectedConfigToken, input.llmCredential)
      ),
    workDomains: adminProcedure.query(() => listWorkDomains()),
    createWorkDomain: adminProcedure
      .input(
        z.object({
          code: z.string().trim().min(2).max(64),
          name: z.string().trim().min(1).max(160),
          description: z.string().trim().max(2000).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        id: await createWorkDomain(ctx.user, input),
      })),
    updateWorkDomain: adminProcedure
      .input(
        z.object({
          id: z.string().uuid(),
          name: z.string().trim().min(1).max(160).optional(),
          description: z.string().trim().max(2000).nullable().optional(),
          status: z.enum(["active", "disabled"]).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await updateWorkDomain(ctx.user, input),
      })),
    organization: iamManageProcedure.query(() => listOrganization()),
    organizationDirectory: iamManageProcedure.query(() =>
      listOrganizationDirectory()
    ),
    organizationMembersPage: iamManageProcedure
      .input(
        z.object({
          unitId: z.string().uuid(),
          includeDescendants: z.boolean().default(false),
          search: z.string().trim().max(128).default(""),
          page: z.number().int().min(1).max(100_000).default(1),
          pageSize: z
            .union([z.literal(10), z.literal(20), z.literal(50)])
            .default(10),
        })
      )
      .query(({ input }) => listOrganizationMembersPage(input)),
    organizationMemberConfiguration: iamManageProcedure.input(z.object({userId:z.number().int().positive()})).query(({input})=>organizationMemberConfiguration(input.userId)),
    createOrganizationUnit: iamManageProcedure
      .input(
        z.object({
          code: z.string().trim().min(2).max(64),
          name: z.string().trim().min(1).max(160),
          parentUnitId: z.string().uuid().nullable().optional(),
          managerUserId: z.number().int().positive().nullable().optional(),
          unitType: z.string().trim().max(64).nullable().optional(),
          unitLevel: z.number().int().min(1).max(99).nullable().optional(),
          standardCode: z.string().trim().max(96).nullable().optional(),
          areaCode: z.string().trim().max(96).nullable().optional(),
          category: z.string().trim().max(96).nullable().optional(),
          sortOrder: z.number().int().min(-999999).max(999999).optional(),
          description: z.string().trim().max(2000).nullable().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        id: await createOrganizationUnit(ctx.user, input),
      })),
    updateOrganizationUnit: iamManageProcedure
      .input(
        z.object({
          expectedConfigToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
          id: z.string().uuid(),
          name: z.string().trim().min(1).max(160).optional(),
          parentUnitId: z.string().uuid().nullable().optional(),
          managerUserId: z.number().int().positive().nullable().optional(),
          unitType: z.string().trim().max(64).nullable().optional(),
          unitLevel: z.number().int().min(1).max(99).nullable().optional(),
          standardCode: z.string().trim().max(96).nullable().optional(),
          areaCode: z.string().trim().max(96).nullable().optional(),
          category: z.string().trim().max(96).nullable().optional(),
          sortOrder: z.number().int().min(-999999).max(999999).optional(),
          description: z.string().trim().max(2000).nullable().optional(),
          status: z.enum(["active", "disabled"]).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await updateOrganizationUnit(ctx.user, input),
      })),
    assignOrganizationMember: iamManageProcedure
      .input(
        z.object({
          onlyIfAbsent: z.boolean().optional(),
          expectedMembershipToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
          unitId: z.string().uuid(),
          userId: z.number().int().positive(),
          title: z.string().trim().max(160).optional(),
          isPrimary: z.boolean().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await assignOrganizationMember(ctx.user, input),
      })),
    removeOrganizationMember: iamManageProcedure
      .input(
        z.object({
          expectedMembershipToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
          unitId: z.string().uuid(),
          userId: z.number().int().positive(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await removeOrganizationMember(ctx.user, input),
      })),
    setPrimaryOrganizationMembership: iamManageProcedure
      .input(
        z.object({
          expectedMembershipToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
          unitId: z.string().uuid(),
          userId: z.number().int().positive(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await setPrimaryOrganizationMembership(ctx.user, input),
      })),
    moveOrganizationMember: iamManageProcedure
      .input(
        z.object({
          expectedMembershipToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
          fromUnitId: z.string().uuid(),
          toUnitId: z.string().uuid(),
          userId: z.number().int().positive(),
          title: z.string().trim().max(160).optional(),
          makePrimary: z.boolean().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await moveOrganizationMember(ctx.user, input),
      })),
    deleteOrganizationUnit: iamManageProcedure
      .input(z.object({
          expectedConfigToken: z.string().regex(/^[a-f0-9]{64}$/).optional(), id: z.string().uuid() }))
      .mutation(async ({ ctx, input }) => ({
        success: await deleteOrganizationUnit(ctx.user, input),
      })),
    bindOrganizationRole: iamManageProcedure
      .input(
        z.object({
          onlyIfAbsent: z.boolean().optional(),
          expectedRoleConfigToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
          unitId: z.string().uuid(),
          roleId: z.number().int().positive(),
          includeDescendants: z.boolean().default(true),
          effectiveFrom: z.date().optional(),
          expiresAt: z.date().nullable().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await bindOrganizationRole(ctx.user, input),
      })),
    unbindOrganizationRole: iamManageProcedure
      .input(
        z.object({
          expectedConfigToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
          unitId: z.string().uuid(),
          roleId: z.number().int().positive(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        success: await unbindOrganizationRole(ctx.user, input),
      })),
  }),
  workflow: router({
    dashboard: protectedProcedure
      .input(workflowDashboardInput)
      .query(({ ctx, input }) => readWorkflowDashboard(ctx.user, input)),
    operationAccess: protectedProcedure.input(z.object({workflowId:z.string().min(8).max(64).optional(),projectId:z.string().min(8).max(64).optional()}).optional()).query(async({ctx,input})=>{
      const workflow=input?.workflowId ? await getWorkflow(input.workflowId,ctx.user) : null;
      if(input?.workflowId && !workflow) return {canView:false,canCreate:false,canCopy:false,canArchive:false,source:null};
      const projectId=workflow?.projectId ?? input?.projectId;
      const projectAccess=projectId ? await getProjectAccess(ctx.user,projectId) : null;
      const canCreate=projectId ? Boolean(projectAccess?.permissions.has("project:workflow:create")) : await hasSystemPermission(ctx.user,"workflow:create");
      const access=workflow ? await getWorkflowAccess(ctx.user,workflow.id) : null;
      return {canView:workflow ? Boolean(access?.permissions.has("workflow:view")) : projectId ? Boolean(projectAccess?.permissions.has("project:view")) : true,canCreate,canCopy:Boolean(workflow && !workflow.archivedAt && canCreate),canArchive:Boolean(workflow && !workflow.archivedAt && access?.permissions.has("workflow:members:manage")),source:workflow ? {id:workflow.id,name:workflow.name,description:workflow.description,flowType:workflow.flowType,projectId:workflow.projectId ?? null,definitionVersion:workflow.definitionVersion,status:workflow.status,archivedAt:workflow.archivedAt,folderId:workflow.folderId ?? null,dataSourceId:workflow.dataSourceId ?? null,configurationToken:workflowConfigurationToken(workflow)} : null};
    }),

    search: protectedProcedure
      .input(z.object({ search: z.string().trim().min(1).max(100) }))
      .query(({ ctx, input }) => searchWorkflowDirectory(ctx.user, input.search)),
    list: protectedProcedure.query(({ ctx }) => listWorkflows(ctx.user)),
    callableTargets: protectedProcedure.input(z.object({ search: z.string().trim().max(100).optional(), cursor: z.number().int().nonnegative().optional(), parentId: z.string().max(64).optional() }))
      .query(({ ctx, input }) => listDurableTargets(ctx.user, input)),
    decideChildFailure: protectedProcedure.input(z.object({ linkId: z.string().uuid(), decision: z.enum(["retry","accept_failure","fail_parent"]) }))
      .mutation(async ({ ctx, input }) => { const result = await resolveDurableChildFailure(ctx.user, input.linkId, input.decision); wakeWorkflowWorker(); return result; }),

    page: protectedProcedure
      .input(
        z.object({
          cursor: z.number().int().min(0).max(1000000).optional(),
          limit: z.number().int().min(1).max(50).default(10),
          search: z.string().trim().max(100).optional(),
          projectId: z.string().min(8).max(64).optional(),
        })
      )
      .query(({ ctx, input }) => listWorkflowPage(ctx.user, input)),
    archived: protectedProcedure
      .input(z.object({ projectId: z.string().min(8).max(64) }))
      .query(({ ctx, input }) =>
        listArchivedWorkflows(ctx.user, input.projectId)
      ),
    get: protectedProcedure
      .input(z.object({ id: z.string().min(8).max(64) }))
      .query(async ({ ctx, input }) => {
        const workflow = await getWorkflow(input.id, ctx.user);
        if (!workflow) throw new TRPCError({ code: "NOT_FOUND", message: "流程不存在或无访问权限。" });
        return workflow;
      }),
    compile: protectedProcedure
      .input(
        z.object({
          id: z.string().min(8).max(64),
          definition: z.unknown().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const result = await compileWorkflowDraft(
          input.id,
          ctx.user,
          input.definition
        );
        if (!result) throw new TRPCError({ code: "FORBIDDEN", message: "流程不存在或无发布权限。" });
        return result;
      }),
    runReadiness: protectedProcedure
      .input(z.object({ workflowId: z.string().min(8).max(64), input: z.record(z.string(), z.unknown()).optional(), mode: z.enum(["formal", "test"]) }))
      .mutation(async ({ ctx, input }) => (await import("./workflow-run-readiness")).inspectWorkflowRunReadiness(ctx.user, input)),
    scenarioList: protectedProcedure
      .input(z.object({ workflowId: z.string().min(8).max(64), definitionVersion: z.number().int().positive().optional() }))
      .query(async ({ ctx, input }) => (await import("./workflow-scenario-service")).listWorkflowScenarios(ctx.user, input.workflowId, input.definitionVersion)),
    scenarioSave: protectedProcedure
      .input(workflowScenarioSaveSchema)
      .mutation(async ({ ctx, input }) => (await import("./workflow-scenario-service")).saveWorkflowScenario(ctx.user, input)),
    scenarioRun: protectedProcedure
      .input(workflowScenarioStartSchema)
      .mutation(async ({ ctx, input }) => (await import("./workflow-scenario-service")).runWorkflowScenario(ctx.user, input)),
    scenarioReport: protectedProcedure
      .input(z.object({ workflowId: z.string().min(8).max(64), scenarioRunId: z.string().uuid() }))
      .query(async ({ ctx, input }) => (await import("./workflow-scenario-service")).getWorkflowScenarioReport(ctx.user, input.workflowId, input.scenarioRunId)),
    previewParticipants: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          config: z.record(z.string(), z.unknown()),
          initiatorUserId: z.number().int().positive().optional(),
          senderUserId: z.number().int().positive().optional(),
          formData: z.record(z.string(), z.unknown()).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        if (
          !(await hasWorkflowPermission(
            ctx.user,
            input.workflowId,
            "workflow:edit"
          ))
        )
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "无权预览该流程的参与人。",
          });
        const initiatorUserId = input.initiatorUserId ?? ctx.user.id;
        return previewOperateApproval({
          workflowId: input.workflowId,
          config: input.config,
          context: {
            input: input.formData ?? {},
            vars: {},
            nodes: {},
            runtime: {
              triggeredByUserId: initiatorUserId,
              lastActorUserId: input.senderUserId ?? initiatorUserId,
              receiverUserIds: [],
            },
          },
        });
      }),
    access: protectedProcedure
      .input(z.object({ id: z.string().min(8).max(64) }))
      .query(({ ctx, input }) => getWorkflowPublicationAccess(ctx.user, input.id)),
    create: protectedProcedure
      .input(
        z.object({
          name: z.string().trim().min(1).max(160),
          requestKey: z.string().regex(resourceRequestKeyPattern).optional(),
          flowType: z.enum(["state","control"]).optional(),
          description: z.string().max(1200).optional(),
        })
      )
      .mutation(async ({ ctx, input }) =>
        createWorkflow(ctx.user, input.name, input.description,{requestKey:input.requestKey,flowType:input.flowType})
      ),
    update: protectedProcedure
      .input(
        z.object({
          id: z.string().min(8).max(64),
          name: z.string().trim().min(1).max(160).optional(),
          definition: z.unknown().optional(),
          expectedDefinitionVersion: z.number().int().positive(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const workflow = await updateWorkflow(input.id, ctx.user, input);
        if (!workflow) throw new TRPCError({ code: "FORBIDDEN", message: "流程不存在或无编辑权限。" });
        return workflow;
      }),
    publish: protectedProcedure
      .input(
        z.object({
          id: z.string().min(8).max(64),
          name: z.string().trim().min(1).max(160).optional(),
          definition: z.unknown().optional(),
          expectedDefinitionVersion: z.number().int().positive(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const workflow = await updateWorkflow(input.id, ctx.user, {
          name: input.name,
          definition: input.definition,
          publish: true,
          expectedDefinitionVersion: input.expectedDefinitionVersion,
        });
        if (!workflow) throw new TRPCError({ code: "FORBIDDEN", message: "流程不存在或无发布权限。" });
        return workflow;
      }),
    unpublish: protectedProcedure
      .input(z.object({ id: z.string().min(8).max(64), expectedDefinitionVersion: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        const workflow = await updateWorkflow(input.id, ctx.user, {
          unpublish: true,
          expectedDefinitionVersion: input.expectedDefinitionVersion,
        });
        if (!workflow) throw new TRPCError({ code: "FORBIDDEN", message: "流程不存在或无取消发布权限。" });
        return workflow;
      }),
    duplicate: protectedProcedure
      .input(
        z.object({
          id: z.string().min(8).max(64),
          requestKey: z.string().regex(resourceRequestKeyPattern).optional(),
          expectedConfigurationToken:z.string().regex(/^[a-f0-9]{64}$/).optional(),
          name: z.string().trim().min(1).max(160).optional(),
          expectedDefinitionVersion: z.number().int().positive().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const workflow = await duplicateWorkflow(
          input.id,
          ctx.user,
          input.name,
          input.expectedDefinitionVersion,
          input.requestKey,
          input.expectedConfigurationToken
        );
        if (!workflow) throw new Error("流程不存在或无查看权限。");
        return workflow;
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.string().min(8).max(64), expectedDefinitionVersion: z.number().int().positive().optional(), expectedConfigurationToken:z.string().regex(/^[a-f0-9]{64}$/).optional() }))
      .mutation(async ({ ctx, input }) => {
        const archived = await archiveWorkflow(input.id, ctx.user, input.expectedDefinitionVersion,input.expectedConfigurationToken);
        if (!archived) throw new Error("流程不存在或无归档权限。");
        return { success: true, archived: true };
      }),
    restore: protectedProcedure
      .input(z.object({ id: z.string().min(8).max(64), expectedDefinitionVersion: z.number().int().positive().optional() }))
      .mutation(async ({ ctx, input }) => {
        const restored = await restoreWorkflow(input.id, ctx.user, input.expectedDefinitionVersion);
        if (!restored) throw new Error("流程不存在、未归档或无恢复权限。");
        return { success: true };
      }),
    versions: protectedProcedure
      .input(z.object({ workflowId: z.string().min(8).max(64) }))
      .query(async ({ ctx, input }) => {
        const versions = await listWorkflowVersions(input.workflowId, ctx.user);
        if (!versions) throw new Error("无权查看流程版本。");
        return versions;
      }),
    versionDiff: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          fromVersion: z.number().int().positive(),
          toVersion: z.number().int().positive(),
        })
      )
      .query(async ({ ctx, input }) => {
        const diff = await diffWorkflowVersions(
          input.workflowId,
          input.fromVersion,
          input.toVersion,
          ctx.user
        );
        if (!diff) throw new Error("流程版本不存在或无查看权限。");
        return diff;
      }),
    rollbackVersion: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          targetVersion: z.number().int().positive(),
          expectedDefinitionVersion: z.number().int().positive().optional(),
          restoreAsDraft: z.boolean().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const workflow = await rollbackWorkflowVersion(
          input.workflowId,
          input.targetVersion,
          ctx.user,
          input.expectedDefinitionVersion,
          input.restoreAsDraft
        );
        if (!workflow) throw new Error("流程版本不存在或无恢复权限。");
        return workflow;
      }),
    members: protectedProcedure
      .input(z.object({ workflowId: z.string().min(8).max(64) }))
      .query(async ({ ctx, input }) => {
        if (
          !(await hasWorkflowPermission(
            ctx.user,
            input.workflowId,
            "workflow:view"
          ))
        )
          throw new Error("无权查看流程成员。");
        return listWorkflowMembers(input.workflowId);
      }),
    participantDirectory: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          kind: z.enum(["user", "department", "role"]),
          query: z.string().max(100),
          selectedIds: z.array(z.string().min(1).max(64)).max(100),
          readOnly: z.boolean().optional(),
        })
      )
      .query(({ ctx, input }) => searchWorkflowParticipants(ctx.user, input)),
    memberCandidates: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          query: z.string().trim().max(100).optional(),
          selectedIds: z.array(z.number().int().positive()).max(1).default([]),
        })
      )
      .query(async ({ ctx, input }) => {
        if (
          !(await hasWorkflowPermission(
            ctx.user,
            input.workflowId,
            "workflow:members:manage"
          ))
        )
          throw new Error("无权管理流程成员。");
        return listActiveUsersForWorkflowAssignment(
          input.query === undefined
            ? undefined
            : { query: input.query, selectedIds: input.selectedIds }
        );
      }),
    customRoles: protectedProcedure
      .input(z.object({ workflowId: z.string().min(8).max(64) }))
      .query(({ ctx, input }) =>
        listWorkflowCustomRoles(ctx.user, input.workflowId)
      ),
    customRoleAssignments: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          page: z.number().int().min(0).max(1000000).default(0),
          query: z.string().max(100).optional(),
        })
      )
      .query(({ ctx, input }) => listWorkflowRoleAssignments(ctx.user, input)),
    assignCustomRole: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          userId: z.number().int().positive(),
          roleCode: z.string().min(10).max(68),
          expectedConfigToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
          expiresAt: z.date().nullable().optional(),
        })
      )
      .mutation(({ ctx, input }) => assignWorkflowCustomRole(ctx.user, input)),
    revokeCustomRole: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          assignmentId: z.string().uuid(),
        })
      )
      .mutation(({ ctx, input }) => revokeWorkflowCustomRole(ctx.user, input)),
    grantMember: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          userId: z.number().int().positive(),
          role: z.enum(["owner", "editor", "operator", "viewer"]),
          expiresAt: z.date().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await grantWorkflowMember({ ...input, grantedByUserId: ctx.user.id, actorTokenVersion: ctx.user.tokenVersion });
        return { success: true };
      }),
    revokeMember: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          userId: z.number().int().positive(),
          role: z.enum(["owner", "editor", "operator", "viewer"]),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await revokeWorkflowMember({ ...input, revokedByUserId: ctx.user.id, actorTokenVersion: ctx.user.tokenVersion });
        return { success: true };
      }),
    runtimeModels: protectedProcedure.query(async () => getRuntimeModels()),
    templates: protectedProcedure.query(({ ctx }) =>
      listNodeTemplates(ctx.user)
    ),
    createTemplate: protectedProcedure
      .input(
        z.object({
          name: z.string().trim().min(1).max(160),
          description: z.string().trim().max(500).optional(),
          nodeType: z.enum(TEMPLATE_NODE_TYPES),
          config: z.record(z.string(), z.unknown()),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        id: await createNodeTemplate(ctx.user, input),
      })),
    updateTemplate: protectedProcedure
      .input(
        z.object({
          id: z.string().min(8).max(64),
          name: z.string().trim().min(1).max(160).optional(),
          description: z.string().trim().max(500).nullable().optional(),
          config: z.record(z.string(), z.unknown()).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        if (!(await updateNodeTemplate(ctx.user, input)))
          throw new Error("节点模板不存在或无编辑权限。");
        return { success: true };
      }),
    deleteTemplate: protectedProcedure
      .input(z.object({ id: z.string().min(8).max(64) }))
      .mutation(async ({ ctx, input }) => {
        if (!(await deleteNodeTemplate(ctx.user, input.id)))
          throw new Error("节点模板不存在或无删除权限。");
        return { success: true };
      }),
    subflows: protectedProcedure.query(({ ctx }) => listSubflows(ctx.user)),
    createSubflow: protectedProcedure
      .input(
        z.object({
          name: z.string().trim().min(1).max(160),
          description: z.string().trim().max(500).optional(),
          flowType: z.enum(["state", "control"]).default("state"),
          definition: z.unknown(),
        })
      )
      .mutation(async ({ ctx, input }) => ({
        id: await createSubflow(ctx.user, input),
      })),
    updateSubflow: protectedProcedure
      .input(
        z.object({
          id: z.string().min(8).max(64),
          name: z.string().trim().min(1).max(160).optional(),
          description: z.string().trim().max(500).nullable().optional(),
          definition: z.unknown().optional(),
          isEnabled: z.boolean().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        if (!(await updateSubflow(ctx.user, input)))
          throw new Error("子流程不存在或无编辑权限。");
        return { success: true };
      }),
    deleteSubflow: protectedProcedure
      .input(z.object({ id: z.string().min(8).max(64) }))
      .mutation(async ({ ctx, input }) => {
        if (!(await deleteSubflow(ctx.user, input.id)))
          throw new Error("子流程不存在或无删除权限。");
        return { success: true };
      }),
    run: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          input: z.record(z.string(), z.unknown()).optional(),
          idempotencyKey: z.string().trim().min(8).max(128).optional(),
          triggerType: z.enum(["manual", "test", "schedule"]).optional(),
          expectedDefinitionVersion: z.number().int().positive().optional(),
          expectedExecutionPlanHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        if (
          !(await hasWorkflowPermission(
            ctx.user,
            input.workflowId,
            "workflow:run"
          ))
        ) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "无权运行此流程。",
          });
        }
        return submitWorkflowRun({
          workflowId: input.workflowId,
          triggeredBy: ctx.user,
          workflowInput: input.input,
          idempotencyKey: input.idempotencyKey,
          requestId: ctx.requestId,
          triggerType: input.triggerType,
          expectedDefinitionVersion: input.expectedDefinitionVersion,
          expectedExecutionPlanHash: input.expectedExecutionPlanHash,
        });
      }),
    cancelRun: protectedProcedure
      .input(z.object({ runId: z.string().min(8).max(64) }))
      .mutation(async ({ ctx, input }) => {
        const run = await getWorkflowRun(input.runId);
        if (
          !run ||
          !(await hasWorkflowPermission(
            ctx.user,
            String(run.workflowId),
            "workflow:run"
          ))
        ) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "无权取消此流程运行。",
          });
        }
        assertWorkflowRunController(ctx.user, run, "取消此流程运行");
        return controlWorkflowRun({ runId: input.runId, action: "cancel" });
      }),
    terminateRun: protectedProcedure
      .input(
        z.object({
          runId: z.string().min(8).max(64),
          reason: z.string().trim().min(1).max(500),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const run = await getWorkflowRun(input.runId);
        if (
          !run ||
          !(await hasWorkflowPermission(
            ctx.user,
            String(run.workflowId),
            "workflow:run"
          ))
        ) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "无权终止此流程运行。",
          });
        }
        assertWorkflowRunController(ctx.user, run, "终止此流程运行");
        return controlWorkflowRun({
          runId: input.runId,
          action: "terminate",
          reason: input.reason,
        });
      }),
    pauseRun: protectedProcedure
      .input(z.object({ runId: z.string().min(8).max(64) }))
      .mutation(async ({ ctx, input }) => {
        const run = await getWorkflowRun(input.runId);
        if (
          !run ||
          !(await hasWorkflowPermission(
            ctx.user,
            String(run.workflowId),
            "workflow:run"
          ))
        ) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "无权暂停此流程运行。",
          });
        }
        assertWorkflowRunController(ctx.user, run, "暂停此流程运行");
        return pauseWorkflowRun(input.runId);
      }),
    resumeRun: protectedProcedure
      .input(z.object({ runId: z.string().min(8).max(64) }))
      .mutation(async ({ ctx, input }) => {
        const run = await getWorkflowRun(input.runId);
        if (
          !run ||
          !(await hasWorkflowPermission(
            ctx.user,
            String(run.workflowId),
            "workflow:run"
          ))
        ) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "无权恢复此流程运行。",
          });
        }
        assertWorkflowRunController(ctx.user, run, "恢复此流程运行");
        return resumeWorkflowRun(input.runId);
      }),
    runs: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          status: z
            .enum([
              "queued",
              "running",
              "waiting",
              "blocked",
              "success",
              "failed",
              "cancelled",
              "terminated",
            ])
            .optional(),
          from: z.coerce.date().optional(),
          to: z.coerce.date().optional(),
          triggeredByUserId: z.number().int().positive().optional(),
          triggeredByQuery: z.string().trim().min(1).max(80).optional(),
          limit: z.number().int().min(1).max(200).optional(),
        })
      )
      .query(async ({ ctx, input }) => {
        if (
          !(await hasWorkflowPermission(
            ctx.user,
            input.workflowId,
            "workflow:view"
          ))
        )
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "无权查看流程运行历史。",
          });
        return listWorkflowRuns(input.workflowId, input);
      }),
    runHistoryPage: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          status: z
            .enum([
              "queued",
              "running",
              "waiting",
              "blocked",
              "success",
              "failed",
              "cancelled",
              "terminated",
            ])
            .optional(),
          from: z.coerce.date().optional(),
          to: z.coerce.date().optional(),
          triggeredByUserId: z.number().int().positive().optional(),
          triggeredByQuery: z.string().trim().min(1).max(80).optional(),
          searchQuery: z.string().trim().min(1).max(100).optional(),
          businessKey: z.string().trim().min(1).max(workflowBusinessKeyMaxLength).optional(),
          cursor: z.string().min(1).max(512).optional(),
          pageSize: z.number().int().min(1).max(50).default(25),
        })
      )
      .query(async ({ ctx, input }) => {
        if (
          !(await hasWorkflowPermission(
            ctx.user,
            input.workflowId,
            "workflow:view"
          ))
        )
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "无权查看流程运行历史。",
          });
        return listWorkflowRunHistoryPage(input.workflowId, input);
      }),
    runMetrics: protectedProcedure
      .input(
        z.object({
          workflowId: z.string().min(8).max(64),
          status: z
            .enum([
              "queued",
              "running",
              "waiting",
              "blocked",
              "success",
              "failed",
              "cancelled",
              "terminated",
            ])
            .optional(),
          from: z.coerce.date().optional(),
          to: z.coerce.date().optional(),
          triggeredByUserId: z.number().int().positive().optional(),
          triggeredByQuery: z.string().trim().min(1).max(80).optional(),
        })
      )
      .query(async ({ ctx, input }) => {
        if (
          !(await hasWorkflowPermission(
            ctx.user,
            input.workflowId,
            "workflow:view"
          ))
        )
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "无权查看流程运行分析。",
          });
        return getWorkflowRunMetrics(input.workflowId, input);
      }),
    alerts: protectedProcedure
      .input(
        z
          .object({
            workflowId: z.string().min(8).max(64).optional(),
            status: z
              .enum([
                "queued",
                "running",
                "waiting",
                "blocked",
                "success",
                "failed",
                "cancelled",
                "terminated",
              ])
              .optional(),
            from: z.coerce.date().optional(),
            to: z.coerce.date().optional(),
            triggeredByUserId: z.number().int().positive().optional(),
            triggeredByQuery: z.string().trim().min(1).max(80).optional(),
          })
          .optional()
      )
      .query(({ ctx, input }) => listRunAlerts(ctx.user, input ?? {})),
    markAlertRead: protectedProcedure
      .input(z.object({ alertId: z.string().uuid() }))
      .mutation(async ({ ctx, input }) => ({
        success: await markRunAlertRead(input.alertId, ctx.user),
      })),
    runDetail: protectedProcedure
      .input(z.object({ runId: z.string().min(8).max(64) }))
      .query(async ({ ctx, input }) => {
        const run = await getWorkflowRun(input.runId, ctx.user.id);
        const access = run ? await getWorkflowAccess(ctx.user, run.workflowId) : null;
        if (!run || !access?.permissions.has("workflow:view"))
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "运行记录不存在或无访问权限。",
          });
        const childLinks = await readDurableRunLinks(input.runId, ctx.user);
        return Object.assign(await redactHiddenChildReferences(run, ctx.user), { childLinks, controlCapabilities: workflowRunControlCapabilities(ctx.user.id, run, access.permissions.has("workflow:run")) });
      }),
  }),
});

export type AppRouter = typeof appRouter;
