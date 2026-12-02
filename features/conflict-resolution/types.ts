import type {
  LocalConflictRecord,
  RestoreMode,
  RestoreOperationRecord,
} from "../local-persistence/types.js";

export type ConflictClassification = LocalConflictRecord["classification"];
export type ConflictResolutionStrategy = NonNullable<
  LocalConflictRecord["resolutionStrategy"]
>;

export interface ConflictResolutionRequest {
  conflictId: string;
  strategy: ConflictResolutionStrategy;
  confirmed: boolean;
  expectedVersion?: number;
  restoreMode?: RestoreMode;
  note?: string;
}

export type ConflictResolutionOutcome =
  | {
      ok: true;
      conflict: LocalConflictRecord;
      idempotentReplay: boolean;
      restoreReport?: RestoreOperationRecord;
    }
  | {
      ok: false;
      code:
        | "CONFIRMATION_REQUIRED"
        | "NOT_FOUND"
        | "CONCURRENCY_CONFLICT"
        | "UNAUTHORIZED"
        | "INVALID_OPERATION";
      message: string;
    };
