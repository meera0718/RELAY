import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  extractBearerToken,
  type AuthenticatePreHandler,
} from "../auth/authentication.js";
import type { UserDatabaseClientFactory } from "../database/client.js";
import { DatabaseError } from "../database/errors.js";
import { createDeviceRepository } from "../database/repositories/device.repository.js";
import { createRecoveryPointRepository } from "../database/repositories/recovery-point.repository.js";
import { createSessionRepository } from "../database/repositories/session.repository.js";
import { createSnapshotRepository } from "../database/repositories/snapshot.repository.js";
import { createSyncActivityRepository } from "../database/repositories/sync-activity.repository.js";
import type {
  Json,
  SnapshotRow,
  SnapshotStatus,
  SnapshotTrigger,
  SyncStatus,
} from "../database/types.js";
import {
  createSnapshotStorageService,
  MAX_SNAPSHOT_STORAGE_PAYLOAD_BYTES,
  prepareDeterministicSnapshotPayload,
  type StoredPreservedTab,
} from "../storage/snapshot-storage.service.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_OFFSET = 100_000;
const DEFAULT_LINEAGE_DEPTH = 32;
const MAX_LINEAGE_DEPTH = 100;
const MAX_SNAPSHOT_BODY_BYTES = 262_144;
const MAX_PRESERVED_TABS = 100;

const NORMALIZED_SENSITIVE_PARAM_KEYS = new Set([
  "password",
  "passwd",
  "pwd",
  "secret",
  "clientsecret",
  "privatekey",
  "token",
  "accesstoken",
  "idtoken",
  "refreshtoken",
  "authtoken",
  "resettoken",
  "csrftoken",
  "magictoken",
  "invitetoken",
  "verificationtoken",
  "sastoken",
  "apikey",
  "auth",
  "authorization",
  "sessionid",
  "sid",
  "jsessionid",
  "phpsessid",
  "cookie",
  "cookies",
  "code",
  "authorizationcode",
  "codeverifier",
  "state",
  "nonce",
  "otp",
  "verificationcode",
  "recoverycode",
  "passcode",
  "sig",
  "signature",
  "hmac",
  "xamzsignature",
  "xamzsecuritytoken",
  "xamzcredential",
  "xgoogsignature",
  "xgoogcredential",
]);

const JWT_LIKE_PATTERN =
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

function normalizeParamKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, "");
}

function findUrlPrivacyIssue(rawUrl: string, depth = 0): string | null {
  if (CONTROL_CHAR_PATTERN.test(rawUrl)) {
    return "Tab url must not contain control characters";
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return "Tab url must be a valid http or https URL";
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "Tab url protocol must be http or https";
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return "Tab url must not include embedded credentials";
  }

  let decodedPath = parsed.pathname;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    // Keep raw pathname if percent-encoding is malformed; still scan for JWTs.
  }

  if (
    JWT_LIKE_PATTERN.test(parsed.pathname) ||
    JWT_LIKE_PATTERN.test(decodedPath)
  ) {
    return "Tab url path must not include JWT or bearer credentials";
  }

  for (const [key, value] of parsed.searchParams.entries()) {
    if (NORMALIZED_SENSITIVE_PARAM_KEYS.has(normalizeParamKey(key))) {
      return "Tab url must not include sensitive credential query parameters";
    }
    if (JWT_LIKE_PATTERN.test(value) || /^bearer\s+\S+/i.test(value.trim())) {
      return "Tab url must not include bearer tokens or JWT values";
    }
    if (depth < 2 && /^https?:\/\//i.test(value.trim())) {
      const nestedIssue = findUrlPrivacyIssue(value.trim(), depth + 1);
      if (nestedIssue !== null) {
        return "Tab url must not embed secret-bearing redirect URLs";
      }
    }
  }

  if (parsed.hash.length > 1) {
    const rawHash = parsed.hash.slice(1);
    const hashQueryStart = rawHash.indexOf("?");
    const hashParamSource =
      hashQueryStart >= 0 ? rawHash.slice(hashQueryStart + 1) : rawHash;

    if (JWT_LIKE_PATTERN.test(rawHash)) {
      return "Tab url fragment must not include JWT values";
    }

    const hashParams = new URLSearchParams(hashParamSource);
    for (const [key, value] of hashParams.entries()) {
      if (NORMALIZED_SENSITIVE_PARAM_KEYS.has(normalizeParamKey(key))) {
        return "Tab url fragment must not include sensitive credential parameters";
      }
      if (JWT_LIKE_PATTERN.test(value) || /^bearer\s+\S+/i.test(value.trim())) {
        return "Tab url fragment must not include bearer tokens or JWT values";
      }
      if (depth < 2 && /^https?:\/\//i.test(value.trim())) {
        const nestedIssue = findUrlPrivacyIssue(value.trim(), depth + 1);
        if (nestedIssue !== null) {
          return "Tab url fragment must not embed secret-bearing redirect URLs";
        }
      }
    }
  }

  return null;
}

const limitQuerySchema = z
  .string({ error: "limit must be an integer between 1 and 100" })
  .regex(/^[1-9]\d*$/, "limit must be an integer between 1 and 100")
  .transform((raw) => Number.parseInt(raw, 10))
  .pipe(
    z
      .number()
      .int()
      .min(1, "limit must be an integer between 1 and 100")
      .max(MAX_LIMIT, "limit must be an integer between 1 and 100"),
  );

const offsetQuerySchema = z
  .string({ error: "offset must be a non-negative integer" })
  .regex(/^(0|[1-9]\d*)$/, "offset must be a non-negative integer")
  .transform((raw) => Number.parseInt(raw, 10))
  .pipe(
    z
      .number()
      .int()
      .min(0, "offset must be a non-negative integer")
      .max(MAX_OFFSET, "offset exceeds maximum allowed range"),
  );

const maxDepthQuerySchema = z
  .string({ error: "maxDepth must be an integer between 1 and 100" })
  .regex(/^[1-9]\d*$/, "maxDepth must be an integer between 1 and 100")
  .transform((raw) => Number.parseInt(raw, 10))
  .pipe(
    z
      .number()
      .int()
      .min(1, "maxDepth must be an integer between 1 and 100")
      .max(MAX_LINEAGE_DEPTH, "maxDepth must be an integer between 1 and 100"),
  );

const snapshotListQuerySchema = z.strictObject({
  limit: limitQuerySchema.optional().default(DEFAULT_LIMIT),
  offset: offsetQuerySchema.optional().default(0),
});

const lineageQuerySchema = z.strictObject({
  maxDepth: maxDepthQuerySchema.optional().default(DEFAULT_LINEAGE_DEPTH),
});

const sessionParamsSchema = z.strictObject({
  sessionId: z.uuid({ message: "sessionId must be a valid UUID" }),
});

const snapshotParamsSchema = z.strictObject({
  snapshotId: z.uuid({ message: "snapshotId must be a valid UUID" }),
});

const emptyQuerySchema = z.strictObject({});

const idempotencyHeaderSchema = z
  .string({ error: "Idempotency-Key header is required" })
  .trim()
  .regex(
    /^[A-Za-z0-9._:-]{8,128}$/,
    "Idempotency-Key must be 8-128 characters of [A-Za-z0-9._:-]",
  );

const safeTabUrlSchema = z
  .string()
  .trim()
  .min(1, "Tab url must not be empty")
  .max(2048, "Tab url exceeds maximum length of 2048 characters")
  .superRefine((rawUrl, ctx) => {
    const issue = findUrlPrivacyIssue(rawUrl);
    if (issue !== null) {
      ctx.addIssue({
        code: "custom",
        message: issue,
      });
    }
  });

const preservedTabSchema = z.strictObject({
  url: safeTabUrlSchema,
  title: z
    .string()
    .trim()
    .min(1, "Tab title must not be empty")
    .max(300, "Tab title exceeds maximum length of 300 characters")
    .refine(
      (v) => !CONTROL_CHAR_PATTERN.test(v),
      "Tab title contains invalid control characters",
    ),
  active: z.boolean().optional().default(false),
  pinned: z.boolean().optional().default(false),
  windowId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine(
      (v) => !CONTROL_CHAR_PATTERN.test(v),
      "windowId contains invalid control characters",
    )
    .optional(),
  groupLabel: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine(
      (v) => !CONTROL_CHAR_PATTERN.test(v),
      "groupLabel contains invalid control characters",
    )
    .optional(),
  scrollY: z.number().int().min(0).max(1_000_000).optional(),
});

const createSnapshotBodySchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1, "Snapshot name is required")
    .max(160, "Snapshot name exceeds maximum length of 160 characters")
    .refine(
      (v) => !CONTROL_CHAR_PATTERN.test(v),
      "Snapshot name contains invalid control characters",
    ),
  description: z
    .string()
    .trim()
    .max(500, "Snapshot description exceeds maximum length of 500 characters")
    .refine(
      (v) => !CONTROL_CHAR_PATTERN.test(v),
      "Snapshot description contains invalid control characters",
    )
    .optional()
    .default(""),
  trigger: z.enum(["auto", "manual", "pre-crash"]).optional().default("manual"),
  parentSnapshotId: z
    .uuid({ message: "parentSnapshotId must be a valid UUID" })
    .nullable()
    .optional()
    .default(null),
  preservedTabs: z
    .array(preservedTabSchema)
    .max(
      MAX_PRESERVED_TABS,
      `preservedTabs cannot contain more than ${MAX_PRESERVED_TABS} tabs`,
    ),
  formDraftCount: z.number().int().min(0).max(1000).optional().default(0),
  scrollPositionSaved: z.boolean().optional().default(false),
});

export interface SnapshotDto {
  id: string;
  workspaceId: string;
  sessionId: string;
  userId: string;
  deviceId: string;
  parentSnapshotId: string | null;
  name: string;
  description: string;
  status: SnapshotStatus;
  syncStatus: SyncStatus;
  trigger: SnapshotTrigger;
  tabCount: number;
  preservedTabs: Json[];
  formDraftCount: number;
  scrollPositionSaved: boolean;
  sizeBytes: number;
  checksumSha256: string;
  createdAt: string;
}

export interface SnapshotPayloadDto {
  snapshotId: string;
  workspaceId: string;
  sessionId: string;
  parentSnapshotId: string | null;
  name: string;
  description: string;
  trigger: SnapshotTrigger;
  tabCount: number;
  formDraftCount: number;
  scrollPositionSaved: boolean;
  sizeBytes: number;
  checksumSha256: string;
  capturedAt: string;
  preservedTabs: StoredPreservedTab[];
}

export interface SnapshotListResponse {
  data: SnapshotDto[];
  pagination: {
    limit: number;
    offset: number;
  };
}

export interface SnapshotDetailResponse {
  data: SnapshotDto;
}

export interface SnapshotPayloadResponse {
  data: SnapshotPayloadDto;
}

export interface SnapshotLineageResponse {
  data: SnapshotDto[];
}

export interface SnapshotRoutesOptions {
  authenticate: AuthenticatePreHandler;
  databaseClientFactory: UserDatabaseClientFactory;
}

function normalizeStoredTab(
  tab: z.infer<typeof preservedTabSchema>,
): StoredPreservedTab {
  return {
    url: tab.url,
    title: tab.title,
    active: tab.active,
    pinned: tab.pinned,
    ...(tab.windowId !== undefined ? { windowId: tab.windowId } : {}),
    ...(tab.groupLabel !== undefined ? { groupLabel: tab.groupLabel } : {}),
    ...(tab.scrollY !== undefined ? { scrollY: tab.scrollY } : {}),
  };
}

function toSnapshotDto(row: SnapshotRow): SnapshotDto {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    sessionId: row.session_id,
    userId: row.user_id,
    deviceId: row.device_id,
    parentSnapshotId: row.parent_snapshot_id,
    name: row.name,
    description: row.description,
    status: row.status,
    syncStatus: row.sync_status,
    trigger: row.trigger,
    tabCount: row.tab_count,
    preservedTabs: row.preserved_tabs,
    formDraftCount: row.form_draft_count,
    scrollPositionSaved: row.scroll_position_saved,
    sizeBytes: row.size_bytes,
    checksumSha256: row.checksum_sha256,
    createdAt: row.created_at,
  };
}

export async function registerSnapshotRoutes(
  app: FastifyInstance,
  options: SnapshotRoutesOptions,
): Promise<void> {
  app.post(
    "/api/v1/sessions/:sessionId/snapshots",
    {
      preHandler: options.authenticate,
      bodyLimit: MAX_SNAPSHOT_BODY_BYTES,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok) {
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Authentication required",
          },
        });
      }

      emptyQuerySchema.parse(request.query);
      const { sessionId } = sessionParamsSchema.parse(request.params);
      const idempotencyKey = idempotencyHeaderSchema.parse(
        request.headers["idempotency-key"],
      );
      const body = createSnapshotBodySchema.parse(request.body);

      const normalizedTabs: StoredPreservedTab[] =
        body.preservedTabs.map(normalizeStoredTab);
      const eagerTabBytes = Buffer.byteLength(
        JSON.stringify(normalizedTabs),
        "utf8",
      );
      if (eagerTabBytes > MAX_SNAPSHOT_STORAGE_PAYLOAD_BYTES) {
        return reply.status(413).send({
          error: {
            code: "PAYLOAD_TOO_LARGE",
            message: `Serialized snapshot payload exceeds maximum size of ${MAX_SNAPSHOT_STORAGE_PAYLOAD_BYTES} bytes`,
          },
        });
      }

      const client = options.databaseClientFactory(extracted.token);
      const sessionRepo = createSessionRepository(client);
      const session = await sessionRepo.getSessionById(sessionId, authUser.id);
      if (!session) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Session not found",
          },
        });
      }

      const deviceRepo = createDeviceRepository(client);
      const sessionDevice = await deviceRepo
        .getDeviceById(session.device_id, authUser.id)
        .catch(() => null);
      if (sessionDevice?.status === "revoked") {
        return reply.status(403).send({
          error: {
            code: "DEVICE_REVOKED",
            message:
              "Device access has been revoked; snapshots cannot be uploaded from this installation",
          },
        });
      }

      const snapshotRepo = createSnapshotRepository(client);
      if (body.parentSnapshotId !== null) {
        const parent = await snapshotRepo.getSnapshotById(
          body.parentSnapshotId,
          authUser.id,
        );
        if (!parent) {
          return reply.status(404).send({
            error: {
              code: "NOT_FOUND",
              message: "Parent snapshot not found",
            },
          });
        }
        if (
          parent.workspace_id !== session.workspace_id ||
          parent.session_id !== session.id
        ) {
          return reply.status(400).send({
            error: {
              code: "VALIDATION_ERROR",
              message:
                "Parent snapshot must belong to the same workspace and session",
            },
          });
        }
      }

      const snapshotId = randomUUID();
      const deterministicPayload = prepareDeterministicSnapshotPayload({
        workspaceId: session.workspace_id,
        sessionId: session.id,
        snapshotId,
        parentSnapshotId: body.parentSnapshotId,
        name: body.name,
        description: body.description,
        trigger: body.trigger,
        formDraftCount: body.formDraftCount,
        scrollPositionSaved: body.scrollPositionSaved,
        preservedTabs: normalizedTabs,
      });

      // Pre-check idempotency before uploading to Storage so duplicate retries
      // avoid orphan blob creation and never touch committed objects.
      const existingByKey = await snapshotRepo.findSnapshotByIdempotencyKey(
        session.workspace_id,
        idempotencyKey,
      );
      if (existingByKey) {
        if (
          existingByKey.session_id !== session.id ||
          existingByKey.user_id !== authUser.id ||
          existingByKey.checksum_sha256 !== deterministicPayload.checksumSha256
        ) {
          throw new DatabaseError({
            code: "CONSTRAINT_VIOLATION",
            message:
              "Idempotency key conflicts with an existing snapshot or belongs to another session",
            statusCode: 409,
            pgCode: "23505",
          });
        }

        const replayPayload: SnapshotDetailResponse = {
          data: toSnapshotDto(existingByKey),
        };
        return reply.status(200).send(replayPayload);
      }

      const storageService = createSnapshotStorageService(client);
      await storageService.uploadPayload({
        workspaceId: session.workspace_id,
        sessionId: session.id,
        snapshotId,
        payloadBuffer: deterministicPayload.payloadBuffer,
        storageObjectKey: deterministicPayload.storageObjectKey,
      });

      try {
        const result = await snapshotRepo.createSnapshot({
          id: snapshotId,
          workspaceId: session.workspace_id,
          sessionId: session.id,
          userId: authUser.id,
          deviceId: session.device_id,
          parentSnapshotId: body.parentSnapshotId,
          name: body.name,
          description: body.description,
          trigger: body.trigger,
          preservedTabs: [],
          tabCount: normalizedTabs.length,
          formDraftCount: body.formDraftCount,
          scrollPositionSaved: body.scrollPositionSaved,
          sizeBytes: deterministicPayload.sizeBytes,
          checksumSha256: deterministicPayload.checksumSha256,
          storageObjectKey: deterministicPayload.storageObjectKey,
          syncStatus: "synced",
          idempotencyKey,
        });

        if (result.deduplicated) {
          // Concurrent duplicate won the DB race: clean up only our newly uploaded blob.
          const cleaned = await storageService.deleteOrphanPayload({
            storageObjectKey: deterministicPayload.storageObjectKey,
            expectedSnapshotId: snapshotId,
          });
          if (!cleaned) {
            request.log.warn(
              {
                workspaceId: session.workspace_id,
                sessionId: session.id,
                snapshotId,
              },
              "Concurrent duplicate orphan storage cleanup failed; reconciliation required",
            );
          }
        } else {
          // Best-effort relational continuity synchronization so sessions, recovery_points,
          // and sync_activities stay consistent in live Supabase deployments.
          try {
            const nowIso = new Date().toISOString();
            const firstHost = normalizedTabs[0]?.url
              ? new URL(normalizedTabs[0].url).hostname
              : session.domain_label;

            await client
              .from("sessions")
              .update({
                latest_snapshot_id: result.snapshot.id,
                captured_at: result.snapshot.created_at,
                last_activity_at: nowIso,
                heartbeat_at: nowIso,
                tab_count: normalizedTabs.length,
                form_draft_count: body.formDraftCount,
                scroll_restorable: body.scrollPositionSaved,
                is_recoverable: true,
                domain_label: firstHost || session.domain_label,
              })
              .eq("id", session.id)
              .eq("user_id", authUser.id);

            await client
              .from("devices")
              .update({
                sync_status: "synced",
                last_seen_at: nowIso,
                last_sync_at: nowIso,
              })
              .eq("id", session.device_id)
              .eq("user_id", authUser.id);

            const activityRepo = createSyncActivityRepository(client);
            await activityRepo.createSyncActivity({
              workspaceId: session.workspace_id,
              actorUserId: authUser.id,
              sessionId: session.id,
              snapshotId: result.snapshot.id,
              category: "capture",
              title: `Snapshot "${body.name}" preserved`,
              description: `${normalizedTabs.length} tabs synced (${body.trigger})`,
              status: "synced",
              payloadBytes: deterministicPayload.sizeBytes,
              idempotencyKey: `act-${idempotencyKey}`.slice(0, 128),
            });

            if (body.trigger === "manual" || body.trigger === "pre-crash") {
              const rpRepo = createRecoveryPointRepository(client);
              await rpRepo.createRecoveryPoint({
                workspaceId: session.workspace_id,
                sessionId: session.id,
                snapshotId: result.snapshot.id,
                title: `Restore ${body.name}`,
                description: `${normalizedTabs.length} tabs verified (${deterministicPayload.sizeBytes} bytes)`,
                priority: body.trigger === "pre-crash" ? "critical" : "healthy",
                readinessPercent: 100,
                isRecommended: true,
              });
            }
          } catch (continuityErr) {
            // Preserve primary snapshot success cleanly if optional continuity updates or mocked telemetry tables fail.
            request.log.warn(
              {
                operation: "snapshot_continuity_activity_insert",
                workspaceId: session.workspace_id,
                sessionId: session.id,
                snapshotId: result.snapshot.id,
                err:
                  continuityErr instanceof Error
                    ? { name: continuityErr.name, message: continuityErr.message }
                    : String(continuityErr),
              },
              "Optional snapshot continuity/activity update failed after snapshot commit",
            );
          }
        }

        const responsePayload: SnapshotDetailResponse = {
          data: toSnapshotDto(result.snapshot),
        };

        return reply
          .status(result.deduplicated ? 200 : 201)
          .send(responsePayload);
      } catch (dbErr) {
        const cleaned = await storageService.deleteOrphanPayload({
          storageObjectKey: deterministicPayload.storageObjectKey,
          expectedSnapshotId: snapshotId,
        });
        if (!cleaned) {
          request.log.warn(
            {
              workspaceId: session.workspace_id,
              sessionId: session.id,
              snapshotId,
            },
            "Compensating storage cleanup failed after database error; reconciliation required",
          );
        }
        throw dbErr;
      }
    },
  );

  app.get(
    "/api/v1/sessions/:sessionId/snapshots",
    {
      preHandler: options.authenticate,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok) {
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Authentication required",
          },
        });
      }

      const { sessionId } = sessionParamsSchema.parse(request.params);
      const { limit, offset } = snapshotListQuerySchema.parse(request.query);

      const client = options.databaseClientFactory(extracted.token);
      const sessionRepo = createSessionRepository(client);
      const session = await sessionRepo.getSessionById(sessionId, authUser.id);
      if (!session) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Session not found",
          },
        });
      }

      const snapshotRepo = createSnapshotRepository(client);
      const rows = await snapshotRepo.listSnapshotsBySession(sessionId, {
        limit,
        offset,
        userId: authUser.id,
      });

      const payload: SnapshotListResponse = {
        data: rows.map(toSnapshotDto),
        pagination: {
          limit,
          offset,
        },
      };

      return reply.status(200).send(payload);
    },
  );

  app.get(
    "/api/v1/snapshots/:snapshotId",
    {
      preHandler: options.authenticate,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok) {
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Authentication required",
          },
        });
      }

      emptyQuerySchema.parse(request.query);
      const { snapshotId } = snapshotParamsSchema.parse(request.params);

      const client = options.databaseClientFactory(extracted.token);
      const snapshotRepo = createSnapshotRepository(client);
      const snapshot = await snapshotRepo.getSnapshotById(
        snapshotId,
        authUser.id,
      );

      if (!snapshot) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Snapshot not found",
          },
        });
      }

      const payload: SnapshotDetailResponse = {
        data: toSnapshotDto(snapshot),
      };

      return reply.status(200).send(payload);
    },
  );

  app.get(
    "/api/v1/snapshots/:snapshotId/payload",
    {
      preHandler: options.authenticate,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok) {
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Authentication required",
          },
        });
      }

      emptyQuerySchema.parse(request.query);
      const { snapshotId } = snapshotParamsSchema.parse(request.params);

      const client = options.databaseClientFactory(extracted.token);
      const snapshotRepo = createSnapshotRepository(client);
      const snapshot = await snapshotRepo.getSnapshotById(
        snapshotId,
        authUser.id,
      );

      if (!snapshot) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Snapshot not found",
          },
        });
      }

      if (!snapshot.storage_object_key) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Snapshot payload is not available in storage",
          },
        });
      }

      const storageService = createSnapshotStorageService(client);
      const { payload: verifiedPayload, sizeBytes } =
        await storageService.downloadAndVerifyPayload({
          storageObjectKey: snapshot.storage_object_key,
          expectedWorkspaceId: snapshot.workspace_id,
          expectedSessionId: snapshot.session_id,
          expectedSnapshotId: snapshot.id,
          expectedChecksumSha256: snapshot.checksum_sha256,
        });

      const responsePayload: SnapshotPayloadResponse = {
        data: {
          snapshotId: snapshot.id,
          workspaceId: snapshot.workspace_id,
          sessionId: snapshot.session_id,
          parentSnapshotId: verifiedPayload.parentSnapshotId,
          name: verifiedPayload.name,
          description: verifiedPayload.description,
          trigger: verifiedPayload.trigger,
          tabCount: verifiedPayload.tabCount,
          formDraftCount: verifiedPayload.formDraftCount,
          scrollPositionSaved: verifiedPayload.scrollPositionSaved,
          sizeBytes,
          checksumSha256: snapshot.checksum_sha256,
          capturedAt: snapshot.created_at,
          preservedTabs: verifiedPayload.preservedTabs,
        },
      };

      return reply.status(200).send(responsePayload);
    },
  );

  app.get(
    "/api/v1/snapshots/:snapshotId/lineage",
    {
      preHandler: options.authenticate,
    },
    async (request, reply) => {
      const authUser = request.authUser;
      const extracted = extractBearerToken(request.headers.authorization);
      if (!authUser || !extracted.ok) {
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Authentication required",
          },
        });
      }

      const { snapshotId } = snapshotParamsSchema.parse(request.params);
      const { maxDepth } = lineageQuerySchema.parse(request.query);

      const client = options.databaseClientFactory(extracted.token);
      const snapshotRepo = createSnapshotRepository(client);
      const lineage = await snapshotRepo.getSnapshotLineage(
        snapshotId,
        maxDepth,
        authUser.id,
      );

      if (lineage.length === 0) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Snapshot not found",
          },
        });
      }

      const payload: SnapshotLineageResponse = {
        data: lineage.map(toSnapshotDto),
      };

      return reply.status(200).send(payload);
    },
  );
}
