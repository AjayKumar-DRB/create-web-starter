import { AI_PERMISSIONS, type WorkspaceRole } from '{{PROJECT_SCOPE}}/ai-contracts';
import type { AiClientResponse, AiS2sClient } from './ai-client.js';
import {
  type AuthenticatedAppUser,
  type WorkspaceContextResolver,
  assertBridgePermission,
  assertBridgeWorkspaceRole,
} from './workspace-resolver.js';

export interface BridgeForwardInput {
  user: AuthenticatedAppUser;
  method: string;
  /** Exact raw path segment(s) after /api/v1/ai — NOT URL-decoded. */
  rawSubPath: string;
  /** Exact raw query string without leading '?', or empty string. */
  rawQuery?: string;
  rawBody?: Buffer;
  contentType?: string;
  incomingHeaders?: Record<string, string | string[] | undefined>;
  requestedWorkspaceId?: string;
  requiredRole?: WorkspaceRole;
  requiredPermission?: string;
}

/**
 * Extracts exact origin-form `/api/v1/ai<subPath>?<query>` into `/v1<subPath>?<query>`
 * verbatim without passing through WHATWG URL parsing or decoding.
 */
export function extractAiRawTarget(originalUrl: string): {
  rawSubPath: string;
  rawQuery: string;
  rawRequestTarget: string;
} {
  const prefix = '/api/v1/ai';
  const qIdx = originalUrl.indexOf('?');
  const pathPart = qIdx === -1 ? originalUrl : originalUrl.slice(0, qIdx);
  const rawQuery = qIdx === -1 ? '' : originalUrl.slice(qIdx + 1);
  const rawSubPath = pathPart.startsWith(prefix) ? pathPart.slice(prefix.length) : pathPart;
  const rawRequestTarget = rawQuery ? `/v1${rawSubPath}?${rawQuery}` : `/v1${rawSubPath}`;
  return { rawSubPath, rawQuery, rawRequestTarget };
}

export const AI_BRIDGE_PERMISSIONS = {
  CREDENTIALS_LIST: AI_PERMISSIONS.CREDENTIALS_MANAGE,
  CREDENTIALS_MUTATE: AI_PERMISSIONS.CREDENTIALS_MANAGE,
  WORKSPACE_DATA_PURGE: AI_PERMISSIONS.DATA_DELETE,
} as const;

export async function forwardThroughAiBridge(
  aiClient: AiS2sClient,
  workspaceResolver: WorkspaceContextResolver,
  input: BridgeForwardInput
): Promise<AiClientResponse> {
  const workspace = await workspaceResolver.resolve(input.user, input.requestedWorkspaceId);
  if (input.requiredRole) {
    assertBridgeWorkspaceRole(workspace, input.requiredRole);
  }
  if (input.requiredPermission) {
    assertBridgePermission(workspace, input.requiredPermission);
  }

  const rawRequestTarget = input.rawQuery
    ? `/v1${input.rawSubPath}?${input.rawQuery}`
    : `/v1${input.rawSubPath}`;

  return aiClient.send({
    method: input.method,
    rawRequestTarget,
    rawBody: input.rawBody,
    contentType: input.contentType,
    userId: input.user.id,
    workspace,
    incomingHeaders: input.incomingHeaders,
  });
}
