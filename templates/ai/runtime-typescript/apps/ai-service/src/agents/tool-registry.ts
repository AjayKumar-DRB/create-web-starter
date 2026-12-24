import { z } from 'zod';
import { AiServiceError } from '../security/errors.js';

export interface GuardedToolContext {
  workspaceId: string;
  userId: string;
  requestId: string;
  signal: AbortSignal;
}

export interface GuardedToolDefinition<TInput, TOutput> {
  name: string;
  description: string;
  timeoutMs: number;
  schema: z.ZodType<TInput>;
  execute: (input: TInput, ctx: GuardedToolContext) => Promise<TOutput>;
}

/**
 * Opt-in typed tool registry enforcing schema validation, timeouts, and workspace scoping.
 * Ships empty by default (no shell, eval, or arbitrary SSRF HTTP tools).
 */
export class GuardedToolRegistry {
  private readonly tools = new Map<string, GuardedToolDefinition<unknown, unknown>>();

  register<TInput, TOutput>(tool: GuardedToolDefinition<TInput, TOutput>): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`Duplicate tool registration: ${tool.name}`);
    }
    this.tools.set(tool.name, tool as GuardedToolDefinition<unknown, unknown>);
  }

  list(): Array<{ name: string; description: string }> {
    return Array.from(this.tools.values()).map((t) => ({
      name: t.name,
      description: t.description,
    }));
  }

  async invoke(
    name: string,
    rawInput: unknown,
    ctx: Omit<GuardedToolContext, 'signal'>
  ): Promise<unknown> {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new AiServiceError(404, 'NOT_FOUND', `Unknown tool: ${name}`);
    }
    const parsed = tool.schema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', `Invalid input for tool "${name}".`);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), tool.timeoutMs);
    try {
      return await tool.execute(parsed.data, { ...ctx, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }
}
