import crypto from 'node:crypto';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { z } from 'zod';
import {
  OAuthProviderError,
  createSafeJwksFetcher,
  type OAuthHttpClient,
} from '../oauth-http-client.js';

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  allowedAudiences?: string[];
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  jwksUri?: string;
  issuers?: string[];
}

export interface OAuthExchangeInput {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  expectedNonceHash: string | null;
}

export interface OAuthVerifiedProfile {
  provider: 'google';
  providerAccountId: string;
  email: string;
  name: string;
}

const DEFAULT_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const DEFAULT_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DEFAULT_JWKS_URI = 'https://www.googleapis.com/oauth2/v3/certs';
const DEFAULT_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

const GoogleTokenResponseSchema = z.object({
  id_token: z.string().min(1),
  token_type: z.string().optional(),
});

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeEqualHex(expectedHex: string, actualHex: string): boolean {
  if (expectedHex.length !== actualHex.length) return false;
  const a = Buffer.from(expectedHex, 'utf8');
  const b = Buffer.from(actualHex, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function normalizeAudienceClaim(rawAud: unknown): string[] {
  if (typeof rawAud === 'string') {
    const trimmed = rawAud.trim();
    if (!trimmed) {
      throw new OAuthProviderError('invalid_token', 'ID token audience claim is empty');
    }
    return [trimmed];
  }
  if (Array.isArray(rawAud)) {
    if (rawAud.length === 0) {
      throw new OAuthProviderError('invalid_token', 'ID token audience claim array is empty');
    }
    const audiences: string[] = [];
    for (const item of rawAud) {
      if (typeof item !== 'string' || !item.trim()) {
        throw new OAuthProviderError('invalid_token', 'Malformed ID token audience claim entry');
      }
      audiences.push(item.trim());
    }
    return audiences;
  }
  throw new OAuthProviderError('invalid_token', 'Missing or invalid ID token audience claim');
}

export class GoogleOAuthAdapter {
  readonly provider = 'google' as const;
  readonly requiresNonce = true;

  private readonly authEndpoint: string;
  private readonly tokenEndpoint: string;
  private readonly issuers: string[];
  private readonly allowedAudienceSet: Set<string>;
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(
    private readonly config: GoogleOAuthConfig,
    private readonly httpClient: OAuthHttpClient
  ) {
    const isTest = process.env.NODE_ENV === 'test';
    this.authEndpoint =
      isTest && config.authorizationEndpoint ? config.authorizationEndpoint : DEFAULT_AUTH_URL;
    this.tokenEndpoint = isTest && config.tokenEndpoint ? config.tokenEndpoint : DEFAULT_TOKEN_URL;
    const jwksUri = isTest && config.jwksUri ? config.jwksUri : DEFAULT_JWKS_URI;
    this.issuers = isTest && config.issuers?.length ? config.issuers : DEFAULT_ISSUERS;
    this.allowedAudienceSet = new Set([config.clientId, ...(config.allowedAudiences ?? [])]);
    this.jwks = createRemoteJWKSet(new URL(jwksUri), {
      [customFetch]: createSafeJwksFetcher(this.httpClient),
    });
  }

  buildAuthorizationUrl(params: {
    state: string;
    codeChallenge: string;
    nonce: string | null;
    redirectUri: string;
  }): string {
    if (!params.nonce) {
      throw new Error('Google OIDC authorization requires a nonce');
    }
    const url = new URL(this.authEndpoint);
    url.searchParams.set('client_id', this.config.clientId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'openid email profile');
    url.searchParams.set('state', params.state);
    url.searchParams.set('nonce', params.nonce);
    url.searchParams.set('code_challenge', params.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  async exchangeAndVerify(input: OAuthExchangeInput): Promise<OAuthVerifiedProfile> {
    if (!input.expectedNonceHash) {
      throw new OAuthProviderError('invalid_token', 'Missing expected OIDC nonce binding');
    }

    const body = new URLSearchParams({
      code: input.code,
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      redirect_uri: input.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: input.codeVerifier,
    });

    const tokenRes = await this.httpClient.request(this.tokenEndpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: body.toString(),
    });

    if (!tokenRes.ok) {
      throw new OAuthProviderError(
        tokenRes.status >= 400 && tokenRes.status < 500 ? 'invalid_grant' : 'provider_unavailable',
        'Google token exchange failed'
      );
    }

    const tokenPayloadUnknown: unknown = await tokenRes.json().catch(() => null);
    const parsedToken = GoogleTokenResponseSchema.safeParse(tokenPayloadUnknown);
    if (!parsedToken.success) {
      throw new OAuthProviderError('invalid_token', 'Malformed Google token response');
    }

    let verifiedPayload: Record<string, unknown>;
    try {
      const result = await jwtVerify(parsedToken.data.id_token, this.jwks, {
        issuer: this.issuers,
        algorithms: ['RS256'],
      });
      verifiedPayload = result.payload as Record<string, unknown>;
    } catch {
      throw new OAuthProviderError('invalid_token', 'Google ID token verification failed');
    }

    const audiences = normalizeAudienceClaim(verifiedPayload.aud);
    if (!audiences.includes(this.config.clientId)) {
      throw new OAuthProviderError('invalid_token', 'Google ID token audience mismatch');
    }
    for (const aud of audiences) {
      if (!this.allowedAudienceSet.has(aud)) {
        throw new OAuthProviderError(
          'invalid_token',
          'Google ID token contains untrusted audience'
        );
      }
    }

    const azp = verifiedPayload.azp;
    if (audiences.length > 1 || azp !== undefined) {
      if (typeof azp !== 'string' || azp !== this.config.clientId) {
        throw new OAuthProviderError('invalid_token', 'Google ID token authorized party mismatch');
      }
    }

    const nonce = verifiedPayload.nonce;
    if (
      typeof nonce !== 'string' ||
      !nonce ||
      !timingSafeEqualHex(input.expectedNonceHash, sha256Hex(nonce))
    ) {
      throw new OAuthProviderError('invalid_token', 'Google ID token nonce mismatch');
    }

    const sub = verifiedPayload.sub;
    if (typeof sub !== 'string' || !sub.trim()) {
      throw new OAuthProviderError('invalid_token', 'Google ID token missing subject claim');
    }

    if (verifiedPayload.email_verified !== true) {
      throw new OAuthProviderError('unverified_email', 'Google account email is not verified');
    }

    const email = verifiedPayload.email;
    if (typeof email !== 'string' || !email.trim() || !email.includes('@')) {
      throw new OAuthProviderError('invalid_token', 'Google ID token missing valid email');
    }

    const normalizedEmail = email.trim().toLowerCase();
    const rawName = verifiedPayload.name;
    const displayName =
      typeof rawName === 'string' && rawName.trim().length > 0
        ? rawName.trim().slice(0, 120)
        : normalizedEmail.split('@')[0] || 'User';

    return {
      provider: 'google',
      providerAccountId: String(sub),
      email: normalizedEmail,
      name: displayName,
    };
  }
}
