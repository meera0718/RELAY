import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { AppConfig } from "../config.js";
import { DatabaseError } from "./errors.js";
import type { Database } from "./types.js";

export type RelaySupabaseClient = SupabaseClient<Database>;

export type UserDatabaseClientFactory = (
  accessToken: string,
) => RelaySupabaseClient;

/**
 * Creates a fresh, stateless, user-scoped Supabase client that forwards the
 * verified Bearer token so PostgreSQL RLS enforces user & workspace isolation.
 * Never uses a service-role key and performs no network requests on construction.
 */
export function createUserSupabaseClient(
  config: AppConfig,
  accessToken: string,
): RelaySupabaseClient {
  if (!config.supabase) {
    throw new DatabaseError({
      code: "DATABASE_UNAVAILABLE",
      message: "Supabase database configuration is unavailable",
      statusCode: 503,
    });
  }

  const trimmedToken = accessToken.trim();
  if (!trimmedToken || /\s/.test(trimmedToken)) {
    throw new DatabaseError({
      code: "PERMISSION_DENIED",
      message: "Valid authenticated access token is required",
      statusCode: 401,
    });
  }

  return createClient<Database>(config.supabase.url, config.supabase.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${trimmedToken}`,
      },
    },
  });
}

export function createUserDatabaseClientFactory(
  config: AppConfig,
): UserDatabaseClientFactory {
  return (accessToken: string) =>
    createUserSupabaseClient(config, accessToken);
}
