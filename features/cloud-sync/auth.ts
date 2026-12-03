import type { PreservationStorageLike } from "../automatic-preservation/scheduler.js";
import type { LocalPersistenceStore } from "../local-persistence/repository.js";
import type { CloudAuthSession, CloudAuthStateSummary } from "./types.js";

export const CLOUD_AUTH_STORAGE_KEY = "relayCloudAuthSession";
const AUTH_META_KEY = "auth_session";
const TOKEN_EXPIRY_SKEW_MS = 30_000;
export const LOCAL_API_BASE_URL = "http://localhost:4000";
export const PRODUCTION_API_BASE_URL = "https://relay-backend-onmf.onrender.com";
const DEFAULT_API_BASE_URL = LOCAL_API_BASE_URL;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

interface StoredAuthWrapper {
  session: CloudAuthSession | null;
  needsReauth: boolean;
}

const DEFINITIVE_INVALID_REFRESH_CODES = new Set([
  "UNAUTHORIZED",
  "INVALID_TOKEN",
  "INVALID_REFRESH_TOKEN",
  "INVALID_GRANT",
  "REFRESH_TOKEN_NOT_FOUND",
  "REFRESH_TOKEN_ALREADY_USED",
]);

function isTransientRefreshStatus(status: number): boolean {
  return status === 429 || status === 408 || status >= 500;
}

function isConfirmedInvalidRefreshPayload(body: unknown): boolean {
  if (!body || typeof body !== "object") {
    return false;
  }
  const obj = body as {
    error?: { code?: unknown; message?: unknown };
    code?: unknown;
    error_description?: unknown;
  };
  const rawCode =
    typeof obj.error?.code === "string"
      ? obj.error.code
      : typeof obj.code === "string"
        ? obj.code
        : "";
  if (DEFINITIVE_INVALID_REFRESH_CODES.has(rawCode.trim().toUpperCase())) {
    return true;
  }
  const rawMessage =
    typeof obj.error?.message === "string"
      ? obj.error.message
      : typeof obj.error_description === "string"
        ? obj.error_description
        : "";
  const lowerMessage = rawMessage.toLowerCase();
  return (
    lowerMessage.includes("refresh token") &&
    (lowerMessage.includes("invalid") ||
      lowerMessage.includes("expired") ||
      lowerMessage.includes("revoked") ||
      lowerMessage.includes("not found"))
  );
}

function normalizeBaseUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol === "https:") {
    return parsed.origin;
  }
  if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname)) {
    return parsed.origin;
  }
  throw new Error(
    "API base URL must use HTTPS (or HTTP only for localhost/loopback)",
  );
}

function tryNormalizeBaseUrl(
  rawUrl: string,
): { ok: true; url: string } | { ok: false; message: string } {
  try {
    return { ok: true, url: normalizeBaseUrl(rawUrl) };
  } catch (err) {
    return {
      ok: false,
      message:
        err instanceof Error ? err.message : "API base URL must be a valid URL",
    };
  }
}

export function createExtensionAuthManager(deps: {
  storage: PreservationStorageLike;
  localStore?: LocalPersistenceStore;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
}) {
  const fetcher = deps.fetchFn ?? globalThis.fetch;
  const getNowMs = deps.nowMs ?? (() => Date.now());
  let activeRefreshPromise: Promise<string | null> | null = null;

  async function readWrapper(): Promise<StoredAuthWrapper> {
    try {
      const raw = await deps.storage.get(CLOUD_AUTH_STORAGE_KEY);
      const val = raw[CLOUD_AUTH_STORAGE_KEY] as Partial<StoredAuthWrapper> | undefined;
      if (val && typeof val === "object" && "session" in val) {
        return {
          session: val.session ?? null,
          needsReauth: Boolean(val.needsReauth),
        };
      }
    } catch {
      // Fall back to IDB sync_meta if storage unavailable.
    }

    if (deps.localStore) {
      try {
        const meta = await deps.localStore.getSyncMeta<{
          key: string;
          session?: CloudAuthSession | null;
          needsReauth?: boolean;
        }>(AUTH_META_KEY);
        if (meta) {
          return {
            session: meta.session ?? null,
            needsReauth: Boolean(meta.needsReauth),
          };
        }
      } catch {
        // Ignore IDB unavailable.
      }
    }

    return { session: null, needsReauth: false };
  }

  async function writeWrapper(wrapper: StoredAuthWrapper): Promise<void> {
    await deps.storage.set({ [CLOUD_AUTH_STORAGE_KEY]: wrapper });
    if (deps.localStore) {
      try {
        await deps.localStore.setSyncMeta({
          key: AUTH_META_KEY,
          session: wrapper.session,
          needsReauth: wrapper.needsReauth,
        });
      } catch {
        // Do not block if IDB is unavailable.
      }
    }
  }

  function isTokenExpired(session: CloudAuthSession): boolean {
    if (!session.expiresAt) {
      return false;
    }
    const expiresMs = Date.parse(session.expiresAt);
    if (!Number.isFinite(expiresMs)) {
      return false;
    }
    return expiresMs - TOKEN_EXPIRY_SKEW_MS <= getNowMs();
  }

  async function resumePausedOutboxOnAuth(): Promise<void> {
    if (!deps.localStore) {
      return;
    }
    try {
      await deps.localStore.retryRecoverableQueueItems(
        undefined,
        new Date(getNowMs()).toISOString(),
      );
    } catch {
      // Ignore IDB errors safely.
    }
  }

  async function refreshAccessTokenSingleFlight(): Promise<string | null> {
    if (activeRefreshPromise !== null) {
      return activeRefreshPromise;
    }

    const promise = (async (): Promise<string | null> => {
      const current = await readWrapper();
      const session = current.session;
      const currentRefreshToken = session?.refreshToken?.trim() ?? "";
      if (!session || !currentRefreshToken) {
        await writeWrapper({
          session: session ? { ...session, accessToken: "", refreshToken: null } : null,
          needsReauth: true,
        });
        return null;
      }

      try {
        const res = await fetcher(`${session.apiBaseUrl}/api/v1/auth/refresh`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refreshToken: currentRefreshToken }),
        });

        if (!res.ok) {
          if (isTransientRefreshStatus(res.status)) {
            // Preserve refreshToken and avoid marking needsReauth on temporary 429/408/5xx responses.
            return null;
          }

          if (res.status === 401) {
            await writeWrapper({
              session: { ...session, accessToken: "", refreshToken: null },
              needsReauth: true,
            });
            return null;
          }

          if (res.status === 400 || res.status === 403) {
            const errBody = await res.json().catch(() => null);
            if (isConfirmedInvalidRefreshPayload(errBody)) {
              await writeWrapper({
                session: { ...session, accessToken: "", refreshToken: null },
                needsReauth: true,
              });
            }
            return null;
          }

          // Unexpected HTTP statuses do not prove the refresh token is invalid.
          return null;
        }

        const body = (await res.json().catch(() => null)) as {
          accessToken?: unknown;
          refreshToken?: unknown;
          expiresAt?: unknown;
          user?: { id?: unknown; email?: unknown };
        } | null;

        if (
          !body ||
          typeof body !== "object" ||
          typeof body.accessToken !== "string" ||
          body.accessToken.trim().length === 0
        ) {
          // Malformed or unexpected 200 payload is not proof that the refresh token is invalid.
          return null;
        }

        const rotatedRefreshToken =
          typeof body.refreshToken === "string" &&
          body.refreshToken.trim().length > 0
            ? body.refreshToken.trim()
            : currentRefreshToken;

        const nextSession: CloudAuthSession = {
          userId:
            typeof body.user?.id === "string" && body.user.id.trim().length > 0
              ? body.user.id
              : session.userId,
          email:
            typeof body.user?.email === "string"
              ? body.user.email
              : session.email,
          accessToken: body.accessToken.trim(),
          refreshToken: rotatedRefreshToken,
          expiresAt:
            body.expiresAt === null || typeof body.expiresAt === "string"
              ? body.expiresAt
              : session.expiresAt,
          apiBaseUrl: session.apiBaseUrl,
          authenticatedAt: new Date(getNowMs()).toISOString(),
        };
        await writeWrapper({ session: nextSession, needsReauth: false });
        await resumePausedOutboxOnAuth();
        return nextSession.accessToken;
      } catch {
        // Network issue during refresh preserves refreshToken without treating token as valid.
        return null;
      }
    })();

    activeRefreshPromise = promise;
    try {
      return await promise;
    } finally {
      activeRefreshPromise = null;
    }
  }

  return {
    async getStatus(): Promise<CloudAuthStateSummary> {
      const { session, needsReauth } = await readWrapper();
      if (!session || !session.accessToken.trim()) {
        return {
          authenticated: false,
          userId: session?.userId ?? null,
          email: session?.email ?? null,
          apiBaseUrl: session?.apiBaseUrl ?? DEFAULT_API_BASE_URL,
          expiresAt: session?.expiresAt ?? null,
          tokenExpired: Boolean(session && !session.accessToken.trim()),
          needsReauth,
        };
      }

      const expired = isTokenExpired(session);
      return {
        authenticated: !expired || Boolean(session.refreshToken),
        userId: session.userId,
        email: session.email,
        apiBaseUrl: session.apiBaseUrl,
        expiresAt: session.expiresAt,
        tokenExpired: expired,
        needsReauth,
      };
    },

    async getApiBaseUrl(): Promise<string> {
      const { session } = await readWrapper();
      return session?.apiBaseUrl ?? DEFAULT_API_BASE_URL;
    },

    async getValidAccessToken(): Promise<string | null> {
      const { session, needsReauth } = await readWrapper();
      if (!session) {
        return null;
      }
      const trimmedAccess = session.accessToken.trim();
      const hasRefreshToken = Boolean(session.refreshToken?.trim());
      if (!trimmedAccess) {
        if (hasRefreshToken && !needsReauth) {
          return refreshAccessTokenSingleFlight();
        }
        return null;
      }
      if (isTokenExpired(session)) {
        if (hasRefreshToken && !needsReauth) {
          return refreshAccessTokenSingleFlight();
        }
        return null;
      }
      return trimmedAccess;
    },

    refreshAccessToken: refreshAccessTokenSingleFlight,

    async connectWithCredentials(input: {
      apiBaseUrl: string;
      email: string;
      password: string;
    }): Promise<
      | { ok: true; status: CloudAuthStateSummary }
      | { ok: false; message: string }
    > {
      const normalized = tryNormalizeBaseUrl(input.apiBaseUrl);
      if (!normalized.ok) {
        return normalized;
      }
      const baseUrl = normalized.url;
      const res = await fetcher(`${baseUrl}/api/v1/auth/sign-in`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: input.email.trim(),
          password: input.password,
        }),
      });

      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        return {
          ok: false,
          message: errBody.error?.message ?? `Sign-in failed (${res.status})`,
        };
      }

      const body = (await res.json()) as {
        accessToken?: string;
        refreshToken?: string;
        expiresAt?: string | null;
        user?: { id?: string; email?: string };
      };

      if (!body.accessToken || !body.user?.id) {
        return {
          ok: false,
          message: "Backend sign-in did not return an access token",
        };
      }

      const session: CloudAuthSession = {
        userId: body.user.id,
        email: body.user.email ?? input.email.trim(),
        accessToken: body.accessToken,
        refreshToken: body.refreshToken ?? null,
        expiresAt: body.expiresAt ?? null,
        apiBaseUrl: baseUrl,
        authenticatedAt: new Date(getNowMs()).toISOString(),
      };
      await writeWrapper({ session, needsReauth: false });
      await resumePausedOutboxOnAuth();
      return { ok: true, status: await this.getStatus() };
    },

    async connectWithToken(input: {
      apiBaseUrl: string;
      accessToken: string;
      refreshToken?: string | null;
      expiresAt?: string | null;
    }): Promise<
      | { ok: true; status: CloudAuthStateSummary }
      | { ok: false; message: string }
    > {
      const normalized = tryNormalizeBaseUrl(input.apiBaseUrl);
      if (!normalized.ok) {
        return normalized;
      }
      const baseUrl = normalized.url;
      const token = input.accessToken.trim();
      if (!token) {
        return { ok: false, message: "Access token cannot be empty" };
      }

      // Always verify bearer token with backend /auth/me before treating user as authenticated.
      const verifyRes = await fetcher(`${baseUrl}/api/v1/auth/me`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!verifyRes.ok) {
        return {
          ok: false,
          message: `Token verification failed (${verifyRes.status})`,
        };
      }

      const userBody = (await verifyRes.json()) as {
        id?: string;
        email?: string;
        authenticated?: boolean;
      };
      if (!userBody.authenticated || !userBody.id) {
        return { ok: false, message: "Backend rejected authentication token" };
      }

      const session: CloudAuthSession = {
        userId: userBody.id,
        email: userBody.email ?? null,
        accessToken: token,
        refreshToken: input.refreshToken ?? null,
        expiresAt: input.expiresAt ?? null,
        apiBaseUrl: baseUrl,
        authenticatedAt: new Date(getNowMs()).toISOString(),
      };
      await writeWrapper({ session, needsReauth: false });
      await resumePausedOutboxOnAuth();
      return { ok: true, status: await this.getStatus() };
    },

    async disconnect(): Promise<CloudAuthStateSummary> {
      const { session } = await readWrapper();
      await writeWrapper({
        session: session
          ? {
              userId: session.userId,
              email: null,
              accessToken: "",
              refreshToken: null,
              expiresAt: null,
              apiBaseUrl: session.apiBaseUrl,
              authenticatedAt: session.authenticatedAt,
            }
          : null,
        needsReauth: false,
      });
      return this.getStatus();
    },
  };
}

export type ExtensionAuthManager = ReturnType<typeof createExtensionAuthManager>;
