export {
  DEFAULT_MAX_SERIALIZED_BYTES,
  mapTriggerToBackendTrigger,
  serializeBackendPayloadDeterministically,
  serializeCapturedState,
} from "./serializer.js";
export type {
  BackendPreservedTabPayload,
  BackendSnapshotCreatePayload,
  BackendSnapshotTrigger,
  CanonicalSerializedSnapshot,
  CanonicalTabRecord,
  CanonicalTrigger,
  CanonicalWindowRecord,
  SerializationErrorCode,
  SerializationOutcome,
  SerializedSnapshotArtifact,
  SnapshotSummaryMetadata,
} from "./types.js";
