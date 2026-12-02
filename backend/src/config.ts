import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

const nodeEnvSchema = z.enum(["development", "test", "production"], {
  error: "NODE_ENV must be one of development, test, production",
});

const hostSchema = z
  .string({ error: "HOST must be a non-empty string" })
  .trim()
  .min(1, { error: "HOST must not be empty" });

const canonicalDecimalRegex = /^(0|[1-9]\d*)$/;

const portSchema = z
  .string({
    error: "PORT must be a canonical decimal integer between 1 and 65535",
  })
  .trim()
  .refine((val) => canonicalDecimalRegex.test(val), {
    error: "PORT must be a canonical decimal integer between 1 and 65535",
  })
  .transform((val) => Number(val))
  .refine((num) => Number.isSafeInteger(num) && num >= 1 && num <= 65535, {
    error: "PORT must be between 1 and 65535",
  });

const frontendOriginSchema = z
  .string({ error: "FRONTEND_ORIGIN must be a valid http or https URL" })
  .trim()
  .min(1, { error: "FRONTEND_ORIGIN must not be empty" })
  .refine((val) => val !== "*", {
    error: "FRONTEND_ORIGIN cannot be a wildcard (*)",
  })
  .transform((val, ctx) => {
    try {
      const parsed = new URL(val);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        ctx.addIssue({
          code: "custom",
          message: "FRONTEND_ORIGIN must use http or https protocol",
        });
        return z.NEVER;
      }
      return parsed.origin;
    } catch {
      ctx.addIssue({
        code: "custom",
        message: "FRONTEND_ORIGIN must be a valid URL",
      });
      return z.NEVER;
    }
  });

const logLevelSchema = z.enum(
  ["fatal", "error", "warn", "info", "debug", "trace", "silent"],
  {
    error:
      "LOG_LEVEL must be one of fatal, error, warn, info, debug, trace, silent",
  },
);

const supabaseUrlRawSchema = z
  .string({ error: "SUPABASE_URL must be a valid URL" })
  .trim()
  .min(1, { error: "SUPABASE_URL must not be empty" });

const supabaseAnonKeySchema = z
  .string({ error: "SUPABASE_ANON_KEY must be a non-empty string" })
  .trim()
  .min(1, { error: "SUPABASE_ANON_KEY must not be empty" });

const LOCALHOST_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function validateSupabaseUrl(
  rawUrl: string,
  nodeEnv: NodeEnv,
): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") {
      return parsed.origin;
    }
    if (
      nodeEnv !== "production" &&
      parsed.protocol === "http:" &&
      LOCALHOST_HOSTNAMES.has(parsed.hostname)
    ) {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

const CHROME_EXTENSION_ORIGIN_PATTERN = /^chrome-extension:\/\/[a-p]{32}$/i;

function parseAllowedCorsOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "*") {
    return null;
  }
  if (CHROME_EXTENSION_ORIGIN_PATTERN.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

const corsAllowedOriginsSchema = z
  .string()
  .optional()
  .transform((raw, ctx) => {
    if (!raw || !raw.trim()) {
      return [] as string[];
    }
    const items = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const normalized: string[] = [];
    for (const item of items) {
      const parsed = parseAllowedCorsOrigin(item);
      if (!parsed) {
        ctx.addIssue({
          code: "custom",
          message:
            "CORS_ALLOWED_ORIGINS entries must be valid http/https/chrome-extension origins (never *)",
        });
        return z.NEVER;
      }
      if (!normalized.includes(parsed)) {
        normalized.push(parsed);
      }
    }
    return normalized;
  });

const envSchema = z
  .object({
    NODE_ENV: nodeEnvSchema.default("development"),
    HOST: hostSchema.default("127.0.0.1"),
    PORT: portSchema.optional().transform((val) => val ?? 4000),
    FRONTEND_ORIGIN: frontendOriginSchema.optional(),
    CORS_ALLOWED_ORIGINS: corsAllowedOriginsSchema,
    LOG_LEVEL: logLevelSchema.default("info"),
    SUPABASE_URL: supabaseUrlRawSchema.optional(),
    SUPABASE_ANON_KEY: supabaseAnonKeySchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production" && data.FRONTEND_ORIGIN === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["FRONTEND_ORIGIN"],
        message: "FRONTEND_ORIGIN is required when NODE_ENV is production",
      });
    }

    const hasUrl = data.SUPABASE_URL !== undefined;
    const hasKey = data.SUPABASE_ANON_KEY !== undefined;

    if (data.NODE_ENV === "production") {
      if (!hasUrl) {
        ctx.addIssue({
          code: "custom",
          path: ["SUPABASE_URL"],
          message: "SUPABASE_URL is required when NODE_ENV is production",
        });
      }
      if (!hasKey) {
        ctx.addIssue({
          code: "custom",
          path: ["SUPABASE_ANON_KEY"],
          message: "SUPABASE_ANON_KEY is required when NODE_ENV is production",
        });
      }
    } else if (hasUrl !== hasKey) {
      if (!hasUrl) {
        ctx.addIssue({
          code: "custom",
          path: ["SUPABASE_URL"],
          message:
            "SUPABASE_URL is required when SUPABASE_ANON_KEY is provided",
        });
      }
      if (!hasKey) {
        ctx.addIssue({
          code: "custom",
          path: ["SUPABASE_ANON_KEY"],
          message:
            "SUPABASE_ANON_KEY is required when SUPABASE_URL is provided",
        });
      }
    }

    if (data.SUPABASE_URL !== undefined) {
      const normalized = validateSupabaseUrl(data.SUPABASE_URL, data.NODE_ENV);
      if (!normalized) {
        ctx.addIssue({
          code: "custom",
          path: ["SUPABASE_URL"],
          message:
            data.NODE_ENV === "production"
              ? "SUPABASE_URL must be a valid HTTPS URL in production"
              : "SUPABASE_URL must be a valid HTTPS URL or localhost HTTP URL",
        });
      }
    }
  });

export type NodeEnv = z.infer<typeof nodeEnvSchema>;
export type LogLevel = z.infer<typeof logLevelSchema>;

export interface SupabaseConfig {
  url: string;
  anonKey: string;
}

export interface AppConfig {
  nodeEnv: NodeEnv;
  host: string;
  port: number;
  frontendOrigin: string;
  additionalCorsOrigins?: string[];
  logLevel: LogLevel;
  supabase: SupabaseConfig | null;
}

export function parseConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = envSchema.safeParse({
    NODE_ENV: env.NODE_ENV,
    HOST: env.HOST,
    PORT: env.PORT,
    FRONTEND_ORIGIN: env.FRONTEND_ORIGIN,
    CORS_ALLOWED_ORIGINS: env.CORS_ALLOWED_ORIGINS,
    LOG_LEVEL: env.LOG_LEVEL,
    SUPABASE_URL: env.SUPABASE_URL,
    SUPABASE_ANON_KEY: env.SUPABASE_ANON_KEY,
  });

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid backend environment configuration: ${details}`);
  }

  let supabase: SupabaseConfig | null = null;
  if (
    result.data.SUPABASE_URL !== undefined &&
    result.data.SUPABASE_ANON_KEY !== undefined
  ) {
    const normalizedUrl = validateSupabaseUrl(
      result.data.SUPABASE_URL,
      result.data.NODE_ENV,
    );
    if (!normalizedUrl) {
      throw new Error(
        "Invalid backend environment configuration: SUPABASE_URL: invalid URL",
      );
    }
    supabase = {
      url: normalizedUrl,
      anonKey: result.data.SUPABASE_ANON_KEY,
    };
  }

  const resolvedFrontendOrigin =
    result.data.FRONTEND_ORIGIN ?? "http://localhost:3000";
  const additionalCorsOrigins = result.data.CORS_ALLOWED_ORIGINS.filter(
    (origin) => origin !== resolvedFrontendOrigin,
  );

  return {
    nodeEnv: result.data.NODE_ENV,
    host: result.data.HOST,
    port: result.data.PORT,
    frontendOrigin: resolvedFrontendOrigin,
    ...(additionalCorsOrigins.length > 0 ? { additionalCorsOrigins } : {}),
    logLevel: result.data.LOG_LEVEL,
    supabase,
  };
}

export const INSTALLED_DEV_EXTENSION_ORIGIN =
  "chrome-extension://dbhepchdaadchcnokaogjalfgfoaknop";

export function resolveAllowedCorsOrigins(
  config: Pick<
    AppConfig,
    "nodeEnv" | "frontendOrigin" | "additionalCorsOrigins"
  >,
): string[] {
  const candidates: string[] = [config.frontendOrigin];

  if (config.nodeEnv === "development") {
    candidates.push(INSTALLED_DEV_EXTENSION_ORIGIN);
  }

  for (const rawOrigin of config.additionalCorsOrigins ?? []) {
    const parsed = parseAllowedCorsOrigin(rawOrigin);
    if (parsed) {
      candidates.push(parsed);
    }
  }

  return Array.from(new Set(candidates));
}

export function loadConfig(): AppConfig {
  const cwdEnvPath = path.resolve(process.cwd(), ".env");
  const packageEnvPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../.env",
  );
  dotenv.config({
    path: existsSync(cwdEnvPath) ? cwdEnvPath : packageEnvPath,
  });
  return parseConfig(process.env);
}
