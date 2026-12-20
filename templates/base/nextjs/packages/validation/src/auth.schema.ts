import { z } from 'zod';

export const RoleSchema = z.enum(['USER', 'ADMIN']);
export type UserRole = z.infer<typeof RoleSchema>;

export const RegisterSchema = z
  .object({
    email: z.string().trim().email('Valid email required').toLowerCase(),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .max(128, 'Password must be 128 characters or fewer'),
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  })
  .strict();

export type RegisterInput = z.infer<typeof RegisterSchema>;

export const LoginSchema = z
  .object({
    email: z.string().trim().email('Valid email required').toLowerCase(),
    password: z.string().min(1, 'Password is required').max(128),
  })
  .strict();

export type LoginInput = z.infer<typeof LoginSchema>;

export interface UserDto {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt: string;{{#if HAS_OAUTH}}
  hasPassword?: boolean;{{/if}}
}{{#if HAS_OAUTH}}

export const OAuthProviderSchema = z.enum(['google', 'github']);
export type OAuthProvider = z.infer<typeof OAuthProviderSchema>;

export interface OAuthAccountDto {
  provider: OAuthProvider;
  email: string;
  createdAt: string;
}

export interface OAuthAccountsResponseDto {
  hasPassword: boolean;
  accounts: OAuthAccountDto[];
  enabledProviders: OAuthProvider[];
}

export interface OAuthLinkResponseDto {
  authorizationUrl: string;
}{{/if}}

export interface ApiSuccessResponse<T> {
  success: true;
  message: string;
  data: T;
}

export interface ApiErrorResponse {
  success: false;
  message: string;
  error: {
    code: string;
    details?: unknown;
  };
}

export type ApiResponse<T> = ApiSuccessResponse<T> | ApiErrorResponse;
