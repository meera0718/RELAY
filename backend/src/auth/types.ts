export interface AuthenticatedUser {
  id: string;
  email?: string;
}

export type AuthVerificationResult =
  | { ok: true; user: AuthenticatedUser }
  | {
      ok: false;
      reason: "invalid_token" | "provider_unavailable" | "rate_limited";
    };

export type AuthSessionExchangeResult =
  | {
      ok: true;
      accessToken: string;
      refreshToken: string;
      expiresAt: string | null;
      expiresInSec: number | null;
      user: AuthenticatedUser;
    }
  | {
      ok: false;
      reason:
        | "invalid_credentials"
        | "invalid_token"
        | "provider_unavailable"
        | "rate_limited";
      message: string;
    };

export type AuthSignUpResult =
  | {
      ok: true;
      requiresEmailConfirmation: boolean;
      accessToken: string | null;
      refreshToken: string | null;
      expiresAt: string | null;
      expiresInSec: number | null;
      user: AuthenticatedUser;
      message: string;
    }
  | {
      ok: false;
      reason: "validation_error" | "provider_unavailable";
      message: string;
    };

export type AuthPasswordResetResult =
  | { ok: true; message: string }
  | { ok: false; reason: "provider_unavailable"; message: string };

export interface AuthTokenVerifier {
  verifyAccessToken(accessToken: string): Promise<AuthVerificationResult>;
  signInWithPassword?(
    email: string,
    password: string,
  ): Promise<AuthSessionExchangeResult>;
  signUpWithPassword?(
    email: string,
    password: string,
    emailRedirectTo?: string,
  ): Promise<AuthSignUpResult>;
  resetPasswordForEmail?(
    email: string,
    redirectTo?: string,
  ): Promise<AuthPasswordResetResult>;
  refreshSession?(refreshToken: string): Promise<AuthSessionExchangeResult>;
}

declare module "fastify" {
  interface FastifyRequest {
    authUser: AuthenticatedUser | null;
  }
}
