import { z } from 'zod';
import { OAuthProviderError, type OAuthHttpClient } from '../oauth-http-client.js';

export interface GitHubOAuthConfig {
  clientId: string;
  clientSecret: string;
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  userEndpoint?: string;
  emailsEndpoint?: string;
}

export interface GitHubExchangeInput {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  expectedNonceHash: string | null;
}

export interface GitHubVerifiedProfile {
  provider: 'github';
  providerAccountId: string;
  email: string;
  name: string;
}

const DEFAULT_AUTH_URL = 'https://github.com/login/oauth/authorize';
const DEFAULT_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const DEFAULT_USER_URL = 'https://api.github.com/user';
const DEFAULT_EMAILS_URL = 'https://api.github.com/user/emails';

const GitHubTokenSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
});

const GitHubUserSchema = z.object({
  id: z.number().int().positive(),
  login: z.string().min(1),
  name: z.string().nullable().optional(),
});

const GitHubEmailsSchema = z.array(
  z.object({
    email: z.string().email(),
    primary: z.boolean(),
    verified: z.boolean(),
  })
);

export class GitHubOAuthAdapter {
  readonly provider = 'github' as const;
  readonly requiresNonce = false;

  private readonly authEndpoint: string;
  private readonly tokenEndpoint: string;
  private readonly userEndpoint: string;
  private readonly emailsEndpoint: string;

  constructor(
    private readonly config: GitHubOAuthConfig,
    private readonly httpClient: OAuthHttpClient
  ) {
    const isTest = process.env.NODE_ENV === 'test';
    this.authEndpoint =
      isTest && config.authorizationEndpoint ? config.authorizationEndpoint : DEFAULT_AUTH_URL;
    this.tokenEndpoint = isTest && config.tokenEndpoint ? config.tokenEndpoint : DEFAULT_TOKEN_URL;
    this.userEndpoint = isTest && config.userEndpoint ? config.userEndpoint : DEFAULT_USER_URL;
    this.emailsEndpoint =
      isTest && config.emailsEndpoint ? config.emailsEndpoint : DEFAULT_EMAILS_URL;
  }

  buildAuthorizationUrl(params: {
    state: string;
    codeChallenge: string;
    nonce: string | null;
    redirectUri: string;
  }): string {
    const url = new URL(this.authEndpoint);
    url.searchParams.set('client_id', this.config.clientId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('scope', 'read:user user:email');
    url.searchParams.set('state', params.state);
    url.searchParams.set('code_challenge', params.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  async exchangeAndVerify(input: GitHubExchangeInput): Promise<GitHubVerifiedProfile> {
    const tokenRes = await this.httpClient.request(this.tokenEndpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        code: input.code,
        redirect_uri: input.redirectUri,
        code_verifier: input.codeVerifier,
      }),
    });

    if (!tokenRes.ok) {
      throw new OAuthProviderError(
        tokenRes.status >= 400 && tokenRes.status < 500 ? 'invalid_grant' : 'provider_unavailable',
        'GitHub token exchange failed'
      );
    }

    const tokenUnknown: unknown = await tokenRes.json().catch(() => null);
    const parsedToken = GitHubTokenSchema.safeParse(tokenUnknown);
    if (!parsedToken.success) {
      throw new OAuthProviderError('invalid_grant', 'Malformed GitHub token response');
    }

    const apiHeaders = {
      authorization: `Bearer ${parsedToken.data.access_token}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'create-web-starter-oauth',
    };

    const [userRes, emailsRes] = await Promise.all([
      this.httpClient.request(this.userEndpoint, { method: 'GET', headers: apiHeaders }),
      this.httpClient.request(this.emailsEndpoint, { method: 'GET', headers: apiHeaders }),
    ]);

    if (!userRes.ok || !emailsRes.ok) {
      throw new OAuthProviderError('provider_unavailable', 'Failed to fetch GitHub profile');
    }

    const userUnknown: unknown = await userRes.json().catch(() => null);
    const parsedUser = GitHubUserSchema.safeParse(userUnknown);
    if (!parsedUser.success) {
      throw new OAuthProviderError('invalid_token', 'Malformed GitHub user profile');
    }

    const emailsUnknown: unknown = await emailsRes.json().catch(() => null);
    const parsedEmails = GitHubEmailsSchema.safeParse(emailsUnknown);
    if (!parsedEmails.success) {
      throw new OAuthProviderError('invalid_token', 'Malformed GitHub email list');
    }

    const primaryVerified = parsedEmails.data.find((entry) => entry.primary && entry.verified);
    if (!primaryVerified) {
      throw new OAuthProviderError(
        'unverified_email',
        'GitHub account must have a primary verified email address'
      );
    }

    const displayName = (parsedUser.data.name?.trim() || parsedUser.data.login).slice(0, 120);

    return {
      provider: 'github',
      providerAccountId: String(parsedUser.data.id),
      email: primaryVerified.email.trim().toLowerCase(),
      name: displayName,
    };
  }
}
