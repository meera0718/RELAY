export type DatabaseErrorCode =
  | "DATABASE_UNAVAILABLE"
  | "PERMISSION_DENIED"
  | "NOT_FOUND"
  | "CONSTRAINT_VIOLATION"
  | "INVALID_OPERATION"
  | "UNEXPECTED_ERROR";

export interface DatabaseErrorOptions {
  code: DatabaseErrorCode;
  message: string;
  statusCode: number;
  pgCode?: string;
}

export class DatabaseError extends Error {
  readonly code: DatabaseErrorCode;
  readonly statusCode: number;
  readonly pgCode?: string;

  constructor(options: DatabaseErrorOptions) {
    super(options.message);
    this.name = "DatabaseError";
    this.code = options.code;
    this.statusCode = options.statusCode;
    if (options.pgCode !== undefined) {
      this.pgCode = options.pgCode;
    }
  }
}

interface RawPostgrestLikeError {
  code?: unknown;
  status?: unknown;
  message?: unknown;
}

function asRawError(err: unknown): RawPostgrestLikeError {
  if (typeof err === "object" && err !== null) {
    return err as RawPostgrestLikeError;
  }
  return {};
}

const CONSTRAINT_ERROR_CODES = new Set([
  "23000",
  "23001",
  "23502",
  "23503",
  "23505",
  "23514",
  "23P01",
]);

const PERMISSION_ERROR_CODES = new Set([
  "42501",
  "PGRST301",
  "PGRST302",
  "PGRST303",
]);

const INVALID_INPUT_CODES = new Set([
  "22P02",
  "22001",
  "22003",
  "22007",
  "22023",
  "PGRST100",
  "PGRST102",
  "PGRST103",
  "PGRST105",
  "PGRST106",
  "PGRST107",
  "PGRST108",
  "PGRST112",
  "PGRST117",
  "PGRST118",
  "PGRST120",
  "PGRST200",
  "PGRST201",
  "PGRST202",
  "PGRST203",
  "PGRST204",
]);

const UNAVAILABLE_PG_CODES = new Set([
  "08000",
  "08001",
  "08003",
  "08004",
  "08006",
  "53300",
  "57P01",
  "57P02",
  "57P03",
  "PGRST000",
  "PGRST001",
  "PGRST002",
  "PGRST003",
]);

export function mapSupabaseDatabaseError(
  err: unknown,
  context: string,
): DatabaseError {
  if (err instanceof DatabaseError) {
    return err;
  }

  const raw = asRawError(err);
  const pgCode =
    typeof raw.code === "string" && raw.code.trim().length > 0
      ? raw.code.trim()
      : undefined;
  const httpStatus = typeof raw.status === "number" ? raw.status : undefined;
  const rawMessage =
    typeof raw.message === "string" ? raw.message.toLowerCase() : "";

  if (
    pgCode === "PGRST116" ||
    httpStatus === 404
  ) {
    return new DatabaseError({
      code: "NOT_FOUND",
      message: `Requested record not found during ${context}`,
      statusCode: 404,
      pgCode,
    });
  }

  if (
    (pgCode !== undefined && PERMISSION_ERROR_CODES.has(pgCode)) ||
    httpStatus === 401 ||
    httpStatus === 403 ||
    rawMessage.includes("row-level security") ||
    rawMessage.includes("permission denied")
  ) {
    return new DatabaseError({
      code: "PERMISSION_DENIED",
      message: `Access denied during ${context}`,
      statusCode: httpStatus === 401 ? 401 : 403,
      pgCode,
    });
  }

  if (pgCode !== undefined && CONSTRAINT_ERROR_CODES.has(pgCode)) {
    return new DatabaseError({
      code: "CONSTRAINT_VIOLATION",
      message: `Database constraint prevented ${context}`,
      statusCode: pgCode === "23505" ? 409 : 400,
      pgCode,
    });
  }

  if (
    (pgCode !== undefined && INVALID_INPUT_CODES.has(pgCode)) ||
    httpStatus === 400
  ) {
    return new DatabaseError({
      code: "INVALID_OPERATION",
      message: `Invalid database operation during ${context}`,
      statusCode: 400,
      pgCode,
    });
  }

  if (
    (pgCode !== undefined && UNAVAILABLE_PG_CODES.has(pgCode)) ||
    (httpStatus !== undefined && (httpStatus === 0 || httpStatus >= 502)) ||
    rawMessage.includes("fetch failed") ||
    rawMessage.includes("econnrefused") ||
    rawMessage.includes("timeout")
  ) {
    return new DatabaseError({
      code: "DATABASE_UNAVAILABLE",
      message: `Database service unavailable during ${context}`,
      statusCode: 503,
      pgCode,
    });
  }

  return new DatabaseError({
    code: "UNEXPECTED_ERROR",
    message: `Unexpected database error during ${context}`,
    statusCode: 500,
    pgCode,
  });
}
