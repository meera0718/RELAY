import { describe, expect, it, vi } from "vitest";
import type { RelaySupabaseClient } from "../database/client.js";
import {
  assertValidSnapshotStorageKey,
  buildSnapshotStorageKey,
  createSnapshotStorageService,
  MAX_SNAPSHOT_STORAGE_PAYLOAD_BYTES,
  prepareDeterministicSnapshotPayload,
  SNAPSHOT_STORAGE_BUCKET,
  SnapshotStorageError,
} from "./snapshot-storage.service.js";

const WORKSPACE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SNAPSHOT_ID = "12121212-1212-4121-8121-121212121212";
const OTHER_SNAPSHOT_ID = "34343434-3434-4343-8343-343434343434";

function createMockStorageClient(overrides?: {
  uploadError?: unknown;
  downloadBlob?: Blob | null;
  downloadError?: unknown;
  removeError?: unknown;
}) {
  const uploads: Array<{
    bucket: string;
    path: string;
    body: Buffer;
    options: unknown;
  }> = [];
  const downloads: Array<{ bucket: string; path: string }> = [];
  const removals: Array<{ bucket: string; paths: string[] }> = [];

  const client = {
    storage: {
      from(bucket: string) {
        return {
          async upload(path: string, body: Buffer, options: unknown) {
            uploads.push({ bucket, path, body, options });
            if (overrides?.uploadError) {
              return { data: null, error: overrides.uploadError };
            }
            return { data: { id: "obj-1", path, fullPath: `${bucket}/${path}` }, error: null };
          },
          async download(path: string) {
            downloads.push({ bucket, path });
            if (overrides?.downloadError) {
              return { data: null, error: overrides.downloadError };
            }
            return { data: overrides?.downloadBlob ?? null, error: null };
          },
          async remove(paths: string[]) {
            removals.push({ bucket, paths });
            if (overrides?.removeError) {
              return { data: null, error: overrides.removeError };
            }
            return { data: [], error: null };
          },
        };
      },
    },
  } as unknown as RelaySupabaseClient;

  return { client, uploads, downloads, removals };
}

describe("Stage 16: Snapshot Storage Service", () => {
  it("builds and validates strict workspace/session/snapshot storage keys", () => {
    const key = buildSnapshotStorageKey({
      workspaceId: WORKSPACE_ID.toUpperCase(),
      sessionId: SESSION_ID,
      snapshotId: SNAPSHOT_ID,
    });
    expect(key).toBe(`${WORKSPACE_ID}/${SESSION_ID}/${SNAPSHOT_ID}/payload.json`);

    expect(
      assertValidSnapshotStorageKey(key, {
        workspaceId: WORKSPACE_ID,
        sessionId: SESSION_ID,
        snapshotId: SNAPSHOT_ID,
      }),
    ).toBe(key);

    expect(() =>
      buildSnapshotStorageKey({
        workspaceId: "../evil",
        sessionId: SESSION_ID,
        snapshotId: SNAPSHOT_ID,
      }),
    ).toThrowError(SnapshotStorageError);

    expect(() =>
      assertValidSnapshotStorageKey(
        `${WORKSPACE_ID}/${SESSION_ID}/../${SNAPSHOT_ID}/payload.json`,
        { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, snapshotId: SNAPSHOT_ID },
      ),
    ).toThrowError(SnapshotStorageError);

    expect(() =>
      assertValidSnapshotStorageKey(
        `${WORKSPACE_ID}/${SESSION_ID}/${OTHER_SNAPSHOT_ID}/payload.json`,
        { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, snapshotId: SNAPSHOT_ID },
      ),
    ).toThrowError(SnapshotStorageError);
  });

  it("produces deterministic UTF-8 payload bytes and matching SHA-256 checksums", () => {
    const baseInput = {
      workspaceId: WORKSPACE_ID,
      sessionId: SESSION_ID,
      snapshotId: SNAPSHOT_ID,
      parentSnapshotId: null,
      name: "Checkpoint",
      description: "Release notes",
      trigger: "manual" as const,
      formDraftCount: 1,
      scrollPositionSaved: true,
      preservedTabs: [
        {
          url: "https://relay.dev/docs",
          title: "Relay Docs",
          active: true,
          pinned: false,
        },
      ],
    };

    const first = prepareDeterministicSnapshotPayload(baseInput);
    const second = prepareDeterministicSnapshotPayload(baseInput);

    expect(first.checksumSha256).toBe(second.checksumSha256);
    expect(first.checksumSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(first.sizeBytes).toBe(first.payloadBuffer.byteLength);
  });

  it("uploads, downloads, and verifies snapshot payload integrity", async () => {
    const prepared = prepareDeterministicSnapshotPayload({
      workspaceId: WORKSPACE_ID,
      sessionId: SESSION_ID,
      snapshotId: SNAPSHOT_ID,
      parentSnapshotId: null,
      name: "Checkpoint",
      description: "",
      trigger: "manual",
      formDraftCount: 0,
      scrollPositionSaved: false,
      preservedTabs: [
        {
          url: "https://github.com/relay",
          title: "GitHub",
          active: true,
          pinned: true,
        },
      ],
    });

    const uploadMock = createMockStorageClient();
    const uploadService = createSnapshotStorageService(uploadMock.client);
    const uploadResult = await uploadService.uploadPayload({
      workspaceId: WORKSPACE_ID,
      sessionId: SESSION_ID,
      snapshotId: SNAPSHOT_ID,
      payloadBuffer: prepared.payloadBuffer,
      storageObjectKey: prepared.storageObjectKey,
    });

    expect(uploadResult.storageObjectKey).toBe(prepared.storageObjectKey);
    expect(uploadMock.uploads[0]).toMatchObject({
      bucket: SNAPSHOT_STORAGE_BUCKET,
      path: prepared.storageObjectKey,
      options: { contentType: "application/json", upsert: false },
    });

    const downloadMock = createMockStorageClient({
      downloadBlob: new Blob([new Uint8Array(prepared.payloadBuffer)], {
        type: "application/json",
      }),
    });
    const downloadService = createSnapshotStorageService(downloadMock.client);
    const verified = await downloadService.downloadAndVerifyPayload({
      storageObjectKey: prepared.storageObjectKey,
      expectedWorkspaceId: WORKSPACE_ID,
      expectedSessionId: SESSION_ID,
      expectedSnapshotId: SNAPSHOT_ID,
      expectedChecksumSha256: prepared.checksumSha256,
    });

    expect(verified.sizeBytes).toBe(prepared.sizeBytes);
    expect(verified.payload.preservedTabs).toHaveLength(1);
    expect(verified.payload.name).toBe("Checkpoint");
  });

  it("rejects tampered bytes (checksum mismatch) and malformed stored JSON payloads", async () => {
    const prepared = prepareDeterministicSnapshotPayload({
      workspaceId: WORKSPACE_ID,
      sessionId: SESSION_ID,
      snapshotId: SNAPSHOT_ID,
      parentSnapshotId: null,
      name: "Checkpoint",
      description: "",
      trigger: "manual",
      formDraftCount: 0,
      scrollPositionSaved: false,
      preservedTabs: [],
    });

    const tamperedMock = createMockStorageClient({
      downloadBlob: new Blob([prepared.payloadBuffer.toString("utf8") + " "]),
    });
    const tamperedService = createSnapshotStorageService(tamperedMock.client);
    await expect(
      tamperedService.downloadAndVerifyPayload({
        storageObjectKey: prepared.storageObjectKey,
        expectedWorkspaceId: WORKSPACE_ID,
        expectedSessionId: SESSION_ID,
        expectedSnapshotId: SNAPSHOT_ID,
        expectedChecksumSha256: prepared.checksumSha256,
      }),
    ).rejects.toMatchObject({
      code: "SNAPSHOT_INTEGRITY_ERROR",
      statusCode: 500,
    });

    const badSchemaBytes = Buffer.from(JSON.stringify({ arbitrary: "dom" }), "utf8");
    const badSchemaChecksum = await import("node:crypto").then(({ createHash }) =>
      createHash("sha256").update(badSchemaBytes).digest("hex"),
    );
    const malformedMock = createMockStorageClient({
      downloadBlob: new Blob([new Uint8Array(badSchemaBytes)]),
    });
    const malformedService = createSnapshotStorageService(malformedMock.client);
    await expect(
      malformedService.downloadAndVerifyPayload({
        storageObjectKey: prepared.storageObjectKey,
        expectedWorkspaceId: WORKSPACE_ID,
        expectedSessionId: SESSION_ID,
        expectedSnapshotId: SNAPSHOT_ID,
        expectedChecksumSha256: badSchemaChecksum,
      }),
    ).rejects.toMatchObject({
      code: "SNAPSHOT_INTEGRITY_ERROR",
      statusCode: 500,
    });
  });

  it("maps missing objects, RLS denial, outages, oversized payloads, and guards orphan deletion", async () => {
    const key = buildSnapshotStorageKey({
      workspaceId: WORKSPACE_ID,
      sessionId: SESSION_ID,
      snapshotId: SNAPSHOT_ID,
    });

    const missingService = createSnapshotStorageService(
      createMockStorageClient({
        downloadError: { statusCode: "404", message: "Object not found" },
      }).client,
    );
    await expect(
      missingService.downloadAndVerifyPayload({
        storageObjectKey: key,
        expectedWorkspaceId: WORKSPACE_ID,
        expectedSessionId: SESSION_ID,
        expectedSnapshotId: SNAPSHOT_ID,
        expectedChecksumSha256: "a".repeat(64),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", statusCode: 404 });

    const rlsService = createSnapshotStorageService(
      createMockStorageClient({
        uploadError: { statusCode: "403", message: "new row violates row-level security policy" },
      }).client,
    );
    await expect(
      rlsService.uploadPayload({
        workspaceId: WORKSPACE_ID,
        sessionId: SESSION_ID,
        snapshotId: SNAPSHOT_ID,
        payloadBuffer: Buffer.from("{}"),
        storageObjectKey: key,
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED", statusCode: 403 });

    const outageService = createSnapshotStorageService(
      createMockStorageClient({
        uploadError: { statusCode: "503", message: "https://secret-internal-bucket/up timeout" },
      }).client,
    );
    await expect(
      outageService.uploadPayload({
        workspaceId: WORKSPACE_ID,
        sessionId: SESSION_ID,
        snapshotId: SNAPSHOT_ID,
        payloadBuffer: Buffer.from("{}"),
        storageObjectKey: key,
      }),
    ).rejects.toMatchObject({
      code: "STORAGE_UNAVAILABLE",
      statusCode: 503,
      upstreamStatus: "503",
      upstreamDetail: "[redacted-url] timeout",
    });

    const castErrService = createSnapshotStorageService(
      createMockStorageClient({
        uploadError: {
          statusCode: "400",
          error: "22P02",
          message: 'invalid input syntax for type uuid: ""',
        },
      }).client,
    );
    await expect(
      castErrService.uploadPayload({
        workspaceId: WORKSPACE_ID,
        sessionId: SESSION_ID,
        snapshotId: SNAPSHOT_ID,
        payloadBuffer: Buffer.from("{}"),
        storageObjectKey: key,
      }),
    ).rejects.toMatchObject({
      code: "STORAGE_UNAVAILABLE",
      statusCode: 503,
      upstreamStatus: "400",
      upstreamCode: "22p02",
      upstreamDetail: 'invalid input syntax for type uuid: ""',
    });

    const oversizedBuffer = Buffer.alloc(MAX_SNAPSHOT_STORAGE_PAYLOAD_BYTES + 1, 97);
    await expect(
      createSnapshotStorageService(createMockStorageClient().client).uploadPayload({
        workspaceId: WORKSPACE_ID,
        sessionId: SESSION_ID,
        snapshotId: SNAPSHOT_ID,
        payloadBuffer: oversizedBuffer,
        storageObjectKey: key,
      }),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE", statusCode: 413 });

    // Orphan delete refuses deleting another snapshot's key
    const cleanupMock = createMockStorageClient();
    const cleanupService = createSnapshotStorageService(cleanupMock.client);
    await expect(
      cleanupService.deleteOrphanPayload({
        storageObjectKey: `${WORKSPACE_ID}/${SESSION_ID}/${OTHER_SNAPSHOT_ID}/payload.json`,
        expectedSnapshotId: SNAPSHOT_ID,
      }),
    ).resolves.toBe(false);
    expect(cleanupMock.removals).toHaveLength(0);

    await expect(
      cleanupService.deleteOrphanPayload({
        storageObjectKey: key,
        expectedSnapshotId: SNAPSHOT_ID,
      }),
    ).resolves.toBe(true);
    expect(cleanupMock.removals).toEqual([
      { bucket: SNAPSHOT_STORAGE_BUCKET, paths: [key] },
    ]);
  });

  it("never leaks storage bucket URLs or raw errors", async () => {
    const spy = vi.fn(async () => ({
      data: null,
      error: { statusCode: "500", message: "https://internal-storage.supabase.co/raw-secret-url" },
    }));
    const client = {
      storage: {
        from: () => ({ upload: spy, download: spy, remove: spy }),
      },
    } as unknown as RelaySupabaseClient;

    const service = createSnapshotStorageService(client);
    const key = buildSnapshotStorageKey({
      workspaceId: WORKSPACE_ID,
      sessionId: SESSION_ID,
      snapshotId: SNAPSHOT_ID,
    });

    try {
      await service.uploadPayload({
        workspaceId: WORKSPACE_ID,
        sessionId: SESSION_ID,
        snapshotId: SNAPSHOT_ID,
        payloadBuffer: Buffer.from("{}"),
        storageObjectKey: key,
      });
      expect.unreachable("Expected uploadPayload to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(SnapshotStorageError);
      expect((err as SnapshotStorageError).message).not.toContain("raw-secret-url");
    }
  });
});
