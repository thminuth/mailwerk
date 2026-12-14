/**
 * Central error classification for the AI analysis pipeline.
 *
 * Different failures need different recovery strategies:
 * - llm_unavailable / network : the Ollama server or network is down → retry soon, many attempts
 * - llm_timeout              : the model took too long → retry later
 * - invalid_response         : malformed/incomplete JSON from the model → retry with a cap
 * - incomplete_response      : valid JSON but missing required parts (e.g. translation)
 * - database                 : local SQLite problem → retry shortly
 * - internal                 : unexpected error → retry with a small cap
 */

export type AnalysisErrorCode =
  | "llm_unavailable"
  | "llm_timeout"
  | "network"
  | "invalid_response"
  | "incomplete_response"
  | "database"
  | "internal";

export interface AnalysisErrorInfo {
  code: AnalysisErrorCode;
  message: string;
  retryable: boolean;
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export class AnalysisError extends Error {
  public readonly code: AnalysisErrorCode;
  public readonly retryable: boolean;

  constructor(code: AnalysisErrorCode, message: string, retryable = true) {
    super(message);
    this.name = "AnalysisError";
    this.code = code;
    this.retryable = retryable;
  }
}

interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  retryable: boolean;
}

/**
 * Attempt caps and exponential backoff parameters per error class.
 * Delays: base * 2^(attempt-1), capped at maxDelayMs.
 */
const RETRY_POLICIES: Record<AnalysisErrorCode, RetryPolicy> = {
  // Ollama down / unreachable: wait for the service to come back.
  llm_unavailable: { maxAttempts: 6, baseDelayMs: 30_000, maxDelayMs: 30 * 60_000, retryable: true },
  // Model exceeded the request timeout: retry with growing distance.
  llm_timeout: { maxAttempts: 5, baseDelayMs: 60_000, maxDelayMs: 30 * 60_000, retryable: true },
  // TCP/DNS/socket problems between backend and LLM: same treatment as unavailable.
  network: { maxAttempts: 6, baseDelayMs: 30_000, maxDelayMs: 30 * 60_000, retryable: true },
  // Model produced malformed JSON (truncated, wrong format): retry a few times.
  invalid_response: { maxAttempts: 3, baseDelayMs: 30_000, maxDelayMs: 10 * 60_000, retryable: true },
  // Valid JSON but required content (e.g. translation) is missing.
  incomplete_response: { maxAttempts: 3, baseDelayMs: 60_000, maxDelayMs: 10 * 60_000, retryable: true },
  // Local SQLite issue (busy/locked): retry soon.
  database: { maxAttempts: 5, baseDelayMs: 10_000, maxDelayMs: 5 * 60_000, retryable: true },
  // Unknown/unexpected: small cap so a poison mail cannot loop forever.
  internal: { maxAttempts: 3, baseDelayMs: 60_000, maxDelayMs: 10 * 60_000, retryable: true },
};

const ERROR_PATTERNS: Array<{ code: AnalysisErrorCode; pattern: RegExp }> = [
  // Timeouts first: timeout errors often also contain words like "fetch".
  { code: "llm_timeout", pattern: /timed?\s*out|ETIMEDOUT|ESOCKETTIMEDOUT|AbortError|operation was aborted|timeout of \d+ms exceeded/i },
  { code: "llm_unavailable", pattern: /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|EHOSTUNREACH|ENETUNREACH|socket hang up|fetch failed|Failed to fetch|Connection refused|other side closed|UND_ERR_/i },
  { code: "invalid_response", pattern: /Unexpected token|Unexpected end of JSON|Unterminated string|Empty JSON input|at position \d+|is not valid JSON|SyntaxError/i },
  { code: "database", pattern: /SQLITE_|database is locked|no such table|constraint failed/i },
  { code: "network", pattern: /ENETDOWN|EPIPE|ECONNABORTED|network error/i },
];

/**
 * Builds a searchable description of an error including its `cause`
 * (Node fetch/undici errors carry the real code in `error.cause`).
 */
function describeError(error: unknown): string {
  if (error instanceof AnalysisError) {
    return `${error.name}: ${error.message}`;
  }
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: unknown }).cause;
    let causeText = "";
    if (cause) {
      if (cause instanceof Error) {
        const causeCode = (cause as Error & { code?: string }).code;
        causeText = `${causeCode || ""} ${cause.message}`.trim();
      } else {
        causeText = String(cause);
      }
    }
    return `${error.name}: ${error.message}${causeText ? ` | cause: ${causeText}` : ""}`.trim();
  }
  return String(error ?? "Unknown error");
}

/**
 * Classifies any error thrown during the analysis pipeline.
 */
export function classifyAnalysisError(error: unknown): AnalysisErrorInfo {
  const message = describeError(error);
  let code: AnalysisErrorCode = "internal";

  if (error instanceof AnalysisError) {
    code = error.code;
  } else {
    for (const entry of ERROR_PATTERNS) {
      if (entry.pattern.test(message)) {
        code = entry.code;
        break;
      }
    }
  }

  const policy = RETRY_POLICIES[code];
  const retryable = error instanceof AnalysisError ? error.retryable && policy.retryable : policy.retryable;

  return {
    code,
    message: message.length > 500 ? message.slice(0, 497) + "..." : message,
    retryable,
    maxAttempts: policy.maxAttempts,
    baseDelayMs: policy.baseDelayMs,
    maxDelayMs: policy.maxDelayMs,
  };
}

/**
 * Exponential backoff for the given attempt (1-based).
 */
export function retryDelayMs(info: AnalysisErrorInfo, attempt: number): number {
  const exponent = Math.max(0, attempt - 1);
  return Math.min(info.baseDelayMs * Math.pow(2, exponent), info.maxDelayMs);
}
