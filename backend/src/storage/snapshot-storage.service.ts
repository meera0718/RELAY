import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { RelaySupabaseClient } from "../database/client.js";
import type { SnapshotTrigger } from "../database/types.js";

export const SNAPSHOT_STORAGE_BUCKET = "relay-snapshots";
export const MAX_SNAPSHOT_STORAGE_PAYLOAD_BYTES = 131_072;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const storedPreservedTabSchema = z.strictObject({
  url: z.string().min(1).max(2048),
  title: z.string().min(1).max(300),
  active: z.boolean(),
  pinned: z.boolean(),
  windowId: z.string().min(1).max(64).optional(),
  groupLabel: z.string().min(1).max(80).optional(),
  scrollY: z.number().int().min(0).max(1_000_000).optional(),
});

const storedSnapshotPayloadSchema = z.strictObject({
  schemaVersion: z.literal(1),
  workspaceId: z.uuid(),
  sessionId: z.uuid(),
  parentSnapshotId: z.uuid().nullable(),
  name: z.string().min(1).max(160),
  description: z.string().max(500),
  trigger: z.enum(["auto", "manual", "pre-crash"]),
  tabCount: z.number().int().min(0).max(100),
  formDraftCount: z.number().int().min(0).max(1000),
  scrollPositionSaved: z.boolean(),
  preservedTabs: z.array(storedPreservedTabSchema).max(100),
});

export type StoredPreservedTab = z.infer<typeof storedPreservedTabSchema>;
export type StoredSnapshotPayload = z.infer<typeof storedSnapshotPayloadSchema>;

export type SnapshotStorageErrorCode =
  | "STORAGE_UNAVAILABLE"
  | "PERMISSION_DENIED"
  | "NOT_FOUND"
  | "PAYLOAD_TOO_LARGE"
  | "CONSTRAINT_VIOLATION"
  | "SNAPSHOT_INTEGRITY_ERROR"
  | "INVALID_OPERATION";

export class SnapshotStorageError extends Error {
  readonly code: SnapshotStorageErrorCode;
  readonly statusCode: number;
  readonly upstreamStatus?: string;
  readonly upstreamCode?: string;
  readonly upstreamDetail?: string;

  constructor(options: {
    code: SnapshotStorageErrorCode;
    message: string;
    statusCode: number;
    upstreamStatus?: string;
    upstreamCode?: string;
    upstreamDetail?: string;
  }) {
    super(options.message);
    this.name = "SnapshotStorageError";
    this.code = options.code;
    this.statusCode = options.statusCode;
    if (options.upstreamStatus !== undefined) {
      this.upstreamStatus = options.upstreamStatus;
    }
    if (options.upstreamCode !== undefined) {
      this.upstreamCode = options.upstreamCode;
    }
    if (options.upstreamDetail !== undefined) {
      this.upstreamDetail = options.upstreamDetail;
    }
  }
}

export interface SnapshotStorageKeyParts {
  workspaceId: string;
  sessionId: string;
  snapshotId: string;
}

export function buildSnapshotStorageKey(parts: SnapshotStorageKeyParts): string {
  const workspaceId = parts.workspaceId.trim().toLowerCase();
  const sessionId = parts.sessionId.trim().toLowerCase();
  const snapshotId = parts.snapshotId.trim().toLowerCase();

  if (
    !UUID_PATTERN.test(workspaceId) ||
    !UUID_PATTERN.test(sessionId) ||
    !UUID_PATTERN.test(snapshotId)
  ) {
    throw new SnapshotStorageError({
      code: "INVALID_OPERATION",
      message: "Snapshot storage path segments must be valid UUIDs",
      statusCode: 400,
    });
  }

  return `${workspaceId}/${sessionId}/${snapshotId}/payload.json`;
}

export function assertValidSnapshotStorageKey(
  storageObjectKey: string,
  expected: SnapshotStorageKeyParts,
): string {
  const trimmed = storageObjectKey.trim();
  if (!trimmed || trimmed.includes("..") || trimmed.includes("\\")) {
    throw new SnapshotStorageError({
      code: "SNAPSHOT_INTEGRITY_ERROR",
      message: "Invalid snapshot storage object key",
      statusCode: 500,
    });
  }

  const expectedKey = buildSnapshotStorageKey(expected);
  if (trimmed.toLowerCase() !== expectedKey) {
    throw new SnapshotStorageError({
      code: "SNAPSHOT_INTEGRITY_ERROR",
      message: "Snapshot storage object key does not match verified scope",
      statusCode: 500,
    });
  }

  return expectedKey;
}

export interface DeterministicPayloadResult {
  storageObjectKey: string;
  payloadBuffer: Buffer;
  sizeBytes: number;
  checksumSha256: string;
}

export function prepareDeterministicSnapshotPayload(input: {
  workspaceId: string;
  sessionId: string;
  snapshotId: string;
  parentSnapshotId: string | null;
  name: string;
  description: string;
  trigger: SnapshotTrigger;
  formDraftCount: number;
  scrollPositionSaved: boolean;
  preservedTabs: StoredPreservedTab[];
}): DeterministicPayloadResult {
  const storageObjectKey = buildSnapshotStorageKey({
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    snapshotId: input.snapshotId,
  });

  const payloadObject: StoredSnapshotPayload = {
    schemaVersion: 1,
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    parentSnapshotId: input.parentSnapshotId,
    name: input.name,
    description: input.description,
    trigger: input.trigger,
    tabCount: input.preservedTabs.length,
    formDraftCount: input.formDraftCount,
    scrollPositionSaved: input.scrollPositionSaved,
    preservedTabs: input.preservedTabs,
  };

  const serialized = JSON.stringify(payloadObject);
  const payloadBuffer = Buffer.from(serialized, "utf8");
  const sizeBytes = payloadBuffer.byteLength;

  if (sizeBytes > MAX_SNAPSHOT_STORAGE_PAYLOAD_BYTES) {
    throw new SnapshotStorageError({
      code: "PAYLOAD_TOO_LARGE",
      message: `Serialized snapshot payload exceeds maximum size of ${MAX_SNAPSHOT_STORAGE_PAYLOAD_BYTES} bytes`,
      statusCode: 413,
    });
  }

  const checksumSha256 = createHash("sha256")
    .update(payloadBuffer)
    .digest("hex");

  return {
    storageObjectKey,
    payloadBuffer,
    sizeBytes,
    checksumSha256,
  };
}

function sha256Matches(actualHex: string, expectedHex: string): boolean {
  const normalizedActual = actualHex.replace(/^sha256:/i, "").toLowerCase();
  const normalizedExpected = expectedHex.replace(/^sha256:/i, "").toLowerCase();

  if (
    !/^[a-f0-9]{64}$/.test(normalizedActual) ||
    !/^[a-f0-9]{64}$/.test(normalizedExpected)
  ) {
    return false;
  }

  return timingSafeEqual(
    Buffer.from(normalizedActual, "hex"),
    Buffer.from(normalizedExpected, "hex"),
  );
}

interface RawStorageErrorLike {
  message?: unknown;
  statusCode?: unknown;
  status?: unknown;
  error?: unknown;
}

function sanitizeUpstreamDetail(rawMessage: unknown): string | undefined {
  if (typeof rawMessage !== "string") {
    return undefined;
  }
  const scrubbed = rawMessage
    .replace(/https?:\/\/\S+/gi, "[redacted-url]")
    .replace(/bearer\s+\S+/gi, "Bearer [redacted]")
    .trim();
  if (!scrubbed) {
    return undefined;
  }
  return scrubbed.length > 180 ? `${scrubbed.slice(0, 177)}...` : scrubbed;
}

function mapStorageError(
  err: unknown,
  context: string,
): SnapshotStorageError {
  if (err instanceof SnapshotStorageError) {
    return err;
  }

  const raw =
    typeof err === "object" && err !== null
      ? (err as RawStorageErrorLike)
      : {};
  const msg = typeof raw.message === "string" ? raw.message.toLowerCase() : "";
  const statusStr =
    typeof raw.statusCode === "string" || typeof raw.statusCode === "number"
      ? String(raw.statusCode)
      : typeof raw.status === "number"
        ? String(raw.status)
        : "";
  const errCode = typeof raw.error === "string" ? raw.error.toLowerCase() : "";
  const upstreamDiagnostics = {
    ...(statusStr ? { upstreamStatus: statusStr } : {}),
    ...(errCode ? { upstreamCode: errCode.slice(0, 64) } : {}),
    ...(sanitizeUpstreamDetail(raw.message) !== undefined
      ? { upstreamDetail: sanitizeUpstreamDetail(raw.message) }
      : {}),
  };

  if (
    statusStr === "404" ||
    errCode === "not_found" ||
    msg.includes("not found") ||
    msg.includes("object not found")
  ) {
    return new SnapshotStorageError({
      code: "NOT_FOUND",
      message: `Snapshot payload object not found during ${context}`,
      statusCode: 404,
      ...upstreamDiagnostics,
    });
  }

  if (
    statusStr === "401" ||
    statusStr === "403" ||
    msg.includes("row-level security") ||
    msg.includes("unauthorized") ||
    msg.includes("permission denied") ||
    msg.includes("forbidden")
  ) {
    return new SnapshotStorageError({
      code: "PERMISSION_DENIED",
      message: `Storage access denied during ${context}`,
      statusCode: statusStr === "401" ? 401 : 403,
      ...upstreamDiagnostics,
    });
  }

  if (statusStr === "413" || msg.includes("payload too large")) {
    return new SnapshotStorageError({
      code: "PAYLOAD_TOO_LARGE",
      message: "Snapshot payload exceeds storage object size limit",
      statusCode: 413,
      ...upstreamDiagnostics,
    });
  }

  if (
    statusStr === "409" ||
    errCode === "duplicate" ||
    msg.includes("already exists")
  ) {
    return new SnapshotStorageError({
      code: "CONSTRAINT_VIOLATION",
      message: "Snapshot storage object already exists",
      statusCode: 409,
      ...upstreamDiagnostics,
    });
  }

  if (
    statusStr === "0" ||
    statusStr.startsWith("5") ||
    msg.includes("fetch failed") ||
    msg.includes("timeout") ||
    msg.includes("econnrefused")
  ) {
    return new SnapshotStorageError({
      code: "STORAGE_UNAVAILABLE",
      message: `Snapshot storage service unavailable during ${context}`,
      statusCode: 503,
      ...upstreamDiagnostics,
    });
  }

  return new SnapshotStorageError({
    code: "STORAGE_UNAVAILABLE",
    message: `Snapshot storage operation failed during ${context}`,
    statusCode: 503,
    ...upstreamDiagnostics,
  });
}

export interface SnapshotStorageService {
  uploadPayload(input: {
    workspaceId: string;
    sessionId: string;
    snapshotId: string;
    payloadBuffer: Buffer;
    storageObjectKey: string;
  }): Promise<{ storageObjectKey: string }>;

  downloadAndVerifyPayload(input: {
    storageObjectKey: string;
    expectedWorkspaceId: string;
    expectedSessionId: string;
    expectedSnapshotId: string;
    expectedChecksumSha256: string;
  }): Promise<{
    payload: StoredSnapshotPayload;
    sizeBytes: number;
  }>;

  deleteOrphanPayload(input: {
    storageObjectKey: string;
    expectedSnapshotId: string;
  }): Promise<boolean>;
}

export function createSnapshotStorageService(
  client: RelaySupabaseClient,
): SnapshotStorageService {
  return {
    async uploadPayload(input): Promise<{ storageObjectKey: string }> {
      const verifiedKey = assertValidSnapshotStorageKey(
        input.storageObjectKey,
        {
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          snapshotId: input.snapshotId,
        },
      );

      if (input.payloadBuffer.byteLength > MAX_SNAPSHOT_STORAGE_PAYLOAD_BYTES) {
        throw new SnapshotStorageError({
          code: "PAYLOAD_TOO_LARGE",
          message: `Serialized snapshot payload exceeds maximum size of ${MAX_SNAPSHOT_STORAGE_PAYLOAD_BYTES} bytes`,
          statusCode: 413,
        });
      }

      try {
        const { error } = await client.storage
          .from(SNAPSHOT_STORAGE_BUCKET)
          .upload(verifiedKey, input.payloadBuffer, {
            contentType: "application/json",
            upsert: false,
          });

        if (error) {
          throw mapStorageError(error, "uploading snapshot payload");
        }

        return { storageObjectKey: verifiedKey };
      } catch (err) {
        throw mapStorageError(err, "uploading snapshot payload");
      }
    },

    async downloadAndVerifyPayload(input): Promise<{
      payload: StoredSnapshotPayload;
      sizeBytes: number;
    }> {
      const verifiedKey = assertValidSnapshotStorageKey(
        input.storageObjectKey,
        {
          workspaceId: input.expectedWorkspaceId,
          sessionId: input.expectedSessionId,
          snapshotId: input.expectedSnapshotId,
        },
      );

      let blob: Blob;
      try {
        const { data, error } = await client.storage
          .from(SNAPSHOT_STORAGE_BUCKET)
          .download(verifiedKey);

        if (error) {
          throw mapStorageError(error, "downloading snapshot payload");
        }
        if (!data) {
          throw new SnapshotStorageError({
            code: "NOT_FOUND",
            message: "Snapshot payload object not found in storage",
            statusCode: 404,
          });
        }
        blob = data;
      } catch (err) {
        throw mapStorageError(err, "downloading snapshot payload");
      }

      const rawBuffer = Buffer.from(await blob.arrayBuffer());
      if (rawBuffer.byteLength > MAX_SNAPSHOT_STORAGE_PAYLOAD_BYTES) {
        throw new SnapshotStorageError({
          code: "SNAPSHOT_INTEGRITY_ERROR",
          message: "Stored snapshot payload exceeds maximum permitted size",
          statusCode: 500,
        });
      }

      const actualChecksum = createHash("sha256")
        .update(rawBuffer)
        .digest("hex");
      if (!sha256Matches(actualChecksum, input.expectedChecksumSha256)) {
        throw new SnapshotStorageError({
          code: "SNAPSHOT_INTEGRITY_ERROR",
          message: "Snapshot payload checksum verification failed",
          statusCode: 500,
        });
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawBuffer.toString("utf8"));
      } catch {
        throw new SnapshotStorageError({
          code: "SNAPSHOT_INTEGRITY_ERROR",
          message: "Stored snapshot payload is invalid JSON",
          statusCode: 500,
        });
      }

      const validated = storedSnapshotPayloadSchema.safeParse(parsedJson);
      if (!validated.success) {
        throw new SnapshotStorageError({
          code: "SNAPSHOT_INTEGRITY_ERROR",
          message: "Stored snapshot payload failed schema verification",
          statusCode: 500,
        });
      }

      if (
        validated.data.workspaceId !== input.expectedWorkspaceId ||
        validated.data.sessionId !== input.expectedSessionId ||
        validated.data.tabCount !== validated.data.preservedTabs.length
      ) {
        throw new SnapshotStorageError({
          code: "SNAPSHOT_INTEGRITY_ERROR",
          message: "Stored snapshot payload metadata mismatch",
          statusCode: 500,
        });
      }

      return {
        payload: validated.data,
        sizeBytes: rawBuffer.byteLength,
      };
    },

    async deleteOrphanPayload(input): Promise<boolean> {
      const snapshotId = input.expectedSnapshotId.trim().toLowerCase();
      if (
        !UUID_PATTERN.test(snapshotId) ||
        !input.storageObjectKey.toLowerCase().endsWith(`/${snapshotId}/payload.json`)
      ) {
        return false;
      }

      try {
        const { error } = await client.storage
          .from(SNAPSHOT_STORAGE_BUCKET)
          .remove([input.storageObjectKey]);
        return !error;
      } catch {
        return false;
      }
    },
  };
}
