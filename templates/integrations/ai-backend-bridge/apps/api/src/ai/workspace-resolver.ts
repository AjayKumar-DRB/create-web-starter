import { AI_PERMISSIONS, type WorkspaceRole } from '{{PROJECT_SCOPE}}/ai-contracts';
import { ForbiddenError } from '{{PROJECT_SCOPE}}/core';

export interface AuthenticatedAppUser {
  id: string;
  role: 'USER' | 'ADMIN';
}

export interface WorkspaceContext {
  workspaceId: string;
  workspaceRole: WorkspaceRole;
  permissions: readonly string[];
}

/**
 * Extension point allowing future DB-backed Workspace / WorkspaceMembership
 * tables to replace PersonalWorkspaceResolver without changing AI-service APIs
 * or the cws-s2s-v1 protocol.
 */
export interface WorkspaceContextResolver {
  resolve(user: AuthenticatedAppUser, requestedWorkspaceId?: string): Promise<WorkspaceContext>;
}

export function personalWorkspaceId(userId: string): string {
  return `ws_user_${userId}`;
}

/**
 * Initial personal-workspace implementation (Rev. 5.3 Section E.4).
 *
 * Security invariants:
 * - User owns exclusively `ws_user_<authUser.id>`.
 * - Global `ADMIN` NEVER bypasses workspace ownership or membership checks.
 * - Grants distinct `ai.credentials.manage` and `ai.data.delete` permissions.
 */
export class PersonalWorkspaceResolver implements WorkspaceContextResolver {
  async resolve(
    user: AuthenticatedAppUser,
    requestedWorkspaceId?: string
  ): Promise<WorkspaceContext> {
    if (!user.id || user.id.trim().length === 0) {
      throw new ForbiddenError('Authenticated user identifier is required.');
    }

    const ownWorkspaceId = personalWorkspaceId(user.id);
    if (requestedWorkspaceId !== undefined && requestedWorkspaceId !== ownWorkspaceId) {
      // Explicitly NO global ADMIN bypass.
      throw new ForbiddenError('Access denied: workspace ownership mismatch.');
    }

    return {
      workspaceId: ownWorkspaceId,
      workspaceRole: 'WORKSPACE_ADMIN',
      permissions: [AI_PERMISSIONS.CREDENTIALS_MANAGE, AI_PERMISSIONS.DATA_DELETE],
    };
  }
}

export function assertBridgePermission(
  ctx: WorkspaceContext,
  requiredPermission: string
): void {
  if (!ctx.permissions.includes(requiredPermission)) {
    throw new ForbiddenError(`Missing required workspace permission: ${requiredPermission}`);
  }
}

export function assertBridgeWorkspaceRole(
  ctx: WorkspaceContext,
  requiredRole: WorkspaceRole
): void {
  if (ctx.workspaceRole !== requiredRole) {
    throw new ForbiddenError(`Requires workspace role: ${requiredRole}`);
  }
}
