export interface RelayLiveAuthSession {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
  apiBaseUrl: string;
  user: {
    id: string;
    email?: string;
  };
}

export const LOCAL_DEV_API_BASE_URL = "http://localhost:4000";
export const PRODUCTION_API_BASE_URL = "https://relay-backend-onmf.onrender.com";
export const PRODUCTION_DASHBOARD_ORIGIN = "https://relay-zh6r.vercel.app";
export const PRODUCTION_EXTENSION_ID = "dbhepchdaadchcnokaogjalfgfoaknop";

const SESSION_KEY = "relay_live_auth_session_v1";
const EXTENSION_ID_KEY = "relay_chrome_extension_id_v1";
const TOKEN_SKEW_MS = 30_000;

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "[::1]" ||
    normalized === "::1" ||
    normalized.endsWith(".localhost")
  );
}

function isLoopbackApiUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return isLoopbackHost(parsed.hostname);
  } catch {
    return /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(
      rawUrl.trim(),
    );
  }
}

function getEffectiveHostname(options?: { hostname?: string }): string {
  if (typeof options?.hostname === "string") {
    return options.hostname.trim();
  }
  if (typeof window !== "undefined") {
    return window.location?.hostname?.trim() ?? "";
  }
  return "";
}

export function getDefaultApiBaseUrl(options?: { hostname?: string }): string {
  const hostname = getEffectiveHostname(options);
  const isNonLoopbackBrowserHost = Boolean(hostname) && !isLoopbackHost(hostname);
  const configured =
    typeof process !== "undefined"
      ? process.env.NEXT_PUBLIC_RELAY_API_URL?.trim()
      : undefined;
  if (configured) {
    const normalized = configured.replace(/\/+$/, "");
    if (isNonLoopbackBrowserHost && isLoopbackApiUrl(normalized)) {
      return PRODUCTION_API_BASE_URL;
    }
    return normalized;
  }
  if (isNonLoopbackBrowserHost) {
    return PRODUCTION_API_BASE_URL;
  }
  const nodeEnv =
    typeof process !== "undefined" ? process.env.NODE_ENV : undefined;
  if (nodeEnv === "production") {
    return PRODUCTION_API_BASE_URL;
  }
  return LOCAL_DEV_API_BASE_URL;
}

export function resolveFrontendApiBaseUrl(
  rawUrl?: string | null,
  options?: { hostname?: string },
): string {
  const normalized = typeof rawUrl === "string" ? rawUrl.trim().replace(/\/+$/, "") : "";
  if (!normalized) {
    return getDefaultApiBaseUrl(options);
  }
  const hostname = getEffectiveHostname(options);
  const isNonLoopbackBrowserHost = Boolean(hostname) && !isLoopbackHost(hostname);
  if (isNonLoopbackBrowserHost && isLoopbackApiUrl(normalized)) {
    return PRODUCTION_API_BASE_URL;
  }
  return normalized;
}

export function getConfiguredExtensionId(options?: { origin?: string }): string {
  if (typeof window !== "undefined") {
    const saved = window.localStorage.getItem(EXTENSION_ID_KEY)?.trim();
    if (saved) return saved;
  }
  const configured =
    typeof process !== "undefined"
      ? process.env.NEXT_PUBLIC_RELAY_EXTENSION_ID?.trim()
      : undefined;
  if (configured) {
    return configured;
  }
  const currentOrigin =
    options?.origin ??
    (typeof window !== "undefined" ? (window.location?.origin ?? "") : "");
  if (currentOrigin === PRODUCTION_DASHBOARD_ORIGIN) {
    return PRODUCTION_EXTENSION_ID;
  }
  return "";
}

export function setConfiguredExtensionId(id: string): void {
  if (typeof window === "undefined") return;
  const trimmed = id.trim();
  if (!trimmed) {
    window.localStorage.removeItem(EXTENSION_ID_KEY);
  } else {
    window.localStorage.setItem(EXTENSION_ID_KEY, trimmed);
  }
}

export function loadStoredAuthSession(): RelayLiveAuthSession | null {
  if (typeof window === "undefined") {
    return null;
  }
  const rawSession =
    window.sessionStorage.getItem(SESSION_KEY) ??
    window.localStorage.getItem(SESSION_KEY);
  if (!rawSession) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawSession) as Partial<RelayLiveAuthSession>;
    if (
      typeof parsed.accessToken !== "string" ||
      !parsed.accessToken.trim() ||
      typeof parsed.apiBaseUrl !== "string" ||
      !parsed.user?.id
    ) {
      return null;
    }
    return {
      accessToken: parsed.accessToken.trim(),
      refreshToken: parsed.refreshToken ?? null,
      expiresAt: parsed.expiresAt ?? null,
      apiBaseUrl: resolveFrontendApiBaseUrl(parsed.apiBaseUrl),
      user: {
        id: parsed.user.id,
        ...(parsed.user.email ? { email: parsed.user.email } : {}),
      },
    };
  } catch {
    return null;
  }
}

export function saveStoredAuthSession(
  session: RelayLiveAuthSession,
  rememberAcrossRestarts: boolean,
): void {
  if (typeof window === "undefined") return;
  const serialized = JSON.stringify(session);
  window.sessionStorage.setItem(SESSION_KEY, serialized);
  if (rememberAcrossRestarts) {
    window.localStorage.setItem(SESSION_KEY, serialized);
  } else {
    window.localStorage.removeItem(SESSION_KEY);
  }
}

export function clearStoredAuthSession(): void {
  if (typeof window === "undefined") return;
  window.sessionStorage.removeItem(SESSION_KEY);
  window.localStorage.removeItem(SESSION_KEY);
}

export function isAuthSessionExpired(
  session: RelayLiveAuthSession,
  nowMs = Date.now(),
): boolean {
  if (!session.expiresAt) return false;
  const expMs = Date.parse(session.expiresAt);
  if (!Number.isFinite(expMs)) return false;
  return expMs - TOKEN_SKEW_MS <= nowMs;
}

export async function signInWithRelayBackend(input: {
  apiBaseUrl?: string;
  email: string;
  password: string;
  rememberSession: boolean;
  fetchFn?: typeof fetch;
}): Promise<
  | { ok: true; session: RelayLiveAuthSession }
  | { ok: false; message: string; status: number }
> {
  const fetcher = input.fetchFn ?? globalThis.fetch;
  const apiBaseUrl = resolveFrontendApiBaseUrl(input.apiBaseUrl);

  try {
    const res = await fetcher(`${apiBaseUrl}/api/v1/auth/sign-in`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: input.email.trim(),
        password: input.password,
      }),
    });

    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      return {
        ok: false,
        status: res.status,
        message: body.error?.message ?? `Authentication failed (${res.status})`,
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
        status: 500,
        message: "Backend sign-in response omitted session token or user ID.",
      };
    }

    const session: RelayLiveAuthSession = {
      accessToken: body.accessToken,
      refreshToken: body.refreshToken ?? null,
      expiresAt: body.expiresAt ?? null,
      apiBaseUrl,
      user: {
        id: body.user.id,
        ...(body.user.email ? { email: body.user.email } : {}),
      },
    };
    saveStoredAuthSession(session, input.rememberSession);
    return { ok: true, session };
  } catch {
    return {
      ok: false,
      status: 0,
      message: `Unable to reach RELAY backend at ${apiBaseUrl}. Verify backend is running or enter Demo Simulation Mode.`,
    };
  }
}

let inFlightRefresh: Promise<RelayLiveAuthSession | null> | null = null;

export class RelayAuthTransientError extends Error {
  constructor(message = "Network unavailable or timeout refreshing RELAY session.") {
    super(message);
    this.name = "RelayAuthTransientError";
  }
}

export async function refreshStoredAuthSession(
  current: RelayLiveAuthSession,
  fetchFn: typeof fetch = globalThis.fetch,
  timeoutMs = 10_000,
): Promise<RelayLiveAuthSession | null> {
  if (!current.refreshToken) {
    clearStoredAuthSession();
    return null;
  }
  if (inFlightRefresh !== null) {
    return inFlightRefresh;
  }

  const run = (async (): Promise<RelayLiveAuthSession | null> => {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const baseUrl = resolveFrontendApiBaseUrl(current.apiBaseUrl);
      const res = await fetchFn(`${baseUrl}/api/v1/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: current.refreshToken }),
        signal: controller.signal,
      });
      if (res.status === 429 || res.status === 408 || res.status >= 500) {
        throw new RelayAuthTransientError(
          res.status === 429
            ? "Backend auth refresh rate-limited (429); retry shortly."
            : `Backend auth refresh temporarily unavailable (${res.status}).`,
        );
      }
      if (!res.ok) {
        clearStoredAuthSession();
        return null;
      }
      const body = (await res.json()) as {
        accessToken?: string;
        refreshToken?: string;
        expiresAt?: string | null;
        user?: { id?: string; email?: string };
      };
      if (!body.accessToken) {
        clearStoredAuthSession();
        return null;
      }
      const remember =
        typeof window !== "undefined" &&
        window.localStorage.getItem(SESSION_KEY) !== null;
      const next: RelayLiveAuthSession = {
        accessToken: body.accessToken,
        refreshToken: body.refreshToken ?? current.refreshToken,
        expiresAt: body.expiresAt ?? current.expiresAt,
        apiBaseUrl: baseUrl,
        user: {
          id: body.user?.id ?? current.user.id,
          ...(body.user?.email ?? current.user.email
            ? { email: body.user?.email ?? current.user.email }
            : {}),
        },
      };
      saveStoredAuthSession(next, remember);
      return next;
    } catch (err) {
      if (err instanceof RelayAuthTransientError) {
        throw err;
      }
      throw new RelayAuthTransientError();
    } finally {
      globalThis.clearTimeout(timer);
    }
  })();

  inFlightRefresh = run;
  try {
    return await run;
  } finally {
    inFlightRefresh = null;
  }
}

export function getSupabasePublicConfig(): { url: string; anonKey: string } | null {
  if (typeof process === "undefined") {
    return null;
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";
  if (!url || !anonKey) {
    return null;
  }
  return { url: url.replace(/\/+$/, ""), anonKey };
}

export async function signUpWithRelayBackend(input: {
  apiBaseUrl?: string;
  email: string;
  password: string;
  rememberSession: boolean;
  fetchFn?: typeof fetch;
}): Promise<
  | {
      ok: true;
      requiresEmailConfirmation: boolean;
      session: RelayLiveAuthSession | null;
      message: string;
    }
  | { ok: false; message: string; status: number }
> {
  const fetcher = input.fetchFn ?? globalThis.fetch;
  const apiBaseUrl = resolveFrontendApiBaseUrl(input.apiBaseUrl);

  try {
    const res = await fetcher(`${apiBaseUrl}/api/v1/auth/sign-up`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: input.email.trim(),
        password: input.password,
      }),
    });

    const body = (await res.json().catch(() => ({}))) as {
      requiresEmailConfirmation?: boolean;
      accessToken?: string | null;
      refreshToken?: string | null;
      expiresAt?: string | null;
      user?: { id?: string; email?: string };
      message?: string;
      error?: { message?: string };
    };

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        message: body.error?.message ?? `Registration failed (${res.status})`,
      };
    }

    if (body.requiresEmailConfirmation || !body.accessToken || !body.user?.id) {
      return {
        ok: true,
        requiresEmailConfirmation: true,
        session: null,
        message:
          body.message ??
          "Check your email to confirm your account, then sign in.",
      };
    }

    const session: RelayLiveAuthSession = {
      accessToken: body.accessToken,
      refreshToken: body.refreshToken ?? null,
      expiresAt: body.expiresAt ?? null,
      apiBaseUrl,
      user: {
        id: body.user.id,
        ...(body.user.email ? { email: body.user.email } : {}),
      },
    };
    saveStoredAuthSession(session, input.rememberSession);
    return {
      ok: true,
      requiresEmailConfirmation: false,
      session,
      message: body.message ?? "Account created and signed in.",
    };
  } catch {
    return {
      ok: false,
      status: 0,
      message: `Unable to reach RELAY backend at ${apiBaseUrl}. Verify backend is running.`,
    };
  }
}

export async function resetPasswordWithRelayBackend(input: {
  apiBaseUrl?: string;
  email: string;
  fetchFn?: typeof fetch;
}): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const fetcher = input.fetchFn ?? globalThis.fetch;
  const apiBaseUrl = resolveFrontendApiBaseUrl(input.apiBaseUrl);

  try {
    const res = await fetcher(`${apiBaseUrl}/api/v1/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: input.email.trim() }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      message?: string;
      error?: { message?: string };
    };
    if (!res.ok) {
      return {
        ok: false,
        message: body.error?.message ?? `Password reset failed (${res.status})`,
      };
    }
    return {
      ok: true,
      message:
        body.message ??
        "If an account exists for that email, a password reset link has been sent.",
    };
  } catch {
    return {
      ok: false,
      message: `Unable to reach RELAY backend at ${apiBaseUrl}.`,
    };
  }
}

export async function signOutWithRelayBackend(
  current: RelayLiveAuthSession | null,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<void> {
  clearStoredAuthSession();
  if (!current) return;
  try {
    const baseUrl = resolveFrontendApiBaseUrl(current.apiBaseUrl);
    await fetchFn(`${baseUrl}/api/v1/auth/sign-out`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
  } catch {
    // Local token clearing already guarantees signed-out state cleanly.
  }
}
