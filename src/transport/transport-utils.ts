import type { SessionMetadata } from "../session/metadata";
import type { IngestEventChunk, ReplayEvent } from "../types";

export interface TransportOptions {
  projectKey: string;
  sessionId: string;
  getSessionId?: () => string;
  visitorId?: string;
  getPageSeq?: () => number;
  sdkVersion?: string;
  nextBatchSeq?: () => number;
  pseudonymousUserId?: string;
  apiBaseUrl: string;
  batchSize: number;
  flushIntervalMs: number;
  maxRetries: number;
  maxPayloadBytes: number;
  maxQueueBytes?: number;
  persistUnsentBatches?: boolean;
  sessionMetadata?: SessionMetadata;
  onSessionMetadataSent?: () => void;
  managePageExit?: boolean;
  onError: (error: Error) => void;
}

export type QueuedItem =
  | { kind: "event"; event: ReplayEvent; estimatedBytes: number; attempts: number }
  | { kind: "chunk"; chunk: IngestEventChunk; estimatedBytes: number; attempts: number };

export interface TransportStats {
  queuedItems: number;
  queuedBytes: number;
  failedBatches: number;
  droppedItems: number;
}

export const SDK_VERSION = "1.0.0";

export const TRANSPORT_DEFAULTS = {
  batchSize: 30,
  flushIntervalMs: 5_000,
  flushBytes: 65_536,
  maxRetries: 3,
  maxPayloadBytes: 900_000,
  maxQueueBytes: 8_000_000,
} as const;

export const TRANSPORT_BOUNDS = {
  batchSize: { min: 1, max: 100 },
  flushIntervalMs: { min: 250, max: 60_000 },
  maxRetries: { min: 0, max: 5 },
  maxPayloadBytes: { min: 1_024, max: 950_000 },
  maxQueueBytes: { min: 1_024, max: 50_000_000 },
} as const;

// Conservative headroom under the 65,536-byte browser Fetch/Beacon keepalive cap.
export const SAFE_KEEPALIVE_BYTES = 56_000;
// CORS-safelisted MIME type so cross-origin sendBeacon avoids OPTIONS preflight on exit.
export const BEACON_CONTENT_TYPE = "text/plain;charset=UTF-8";
// Documented exponential retry backoff: 1s, 2s, 4s (capped at 4s).
export const RETRY_BASE_DELAY_MS = 1_000;
export const RETRY_MAX_DELAY_MS = 4_000;
export const JSON_CONTENT_TYPE = "application/json";
export const GZIP_CONTENT_ENCODING = "gzip";
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_ERROR_MIN = 500;
const HTTP_SERVER_ERROR_MAX = 599;
const MAX_SINGLE_EVENT_CAP = 40_000;
const MIN_SINGLE_EVENT_CAP = 4_000;
const PAYLOAD_OVERHEAD_RESERVE = 2_048;
const CHUNK_FILL_RATIO = 0.85;
const MIN_CHUNK_BYTES = 2_000;

export function getRetryDelayMs(attempt: number): number {
  return Math.min(RETRY_BASE_DELAY_MS * 2 ** attempt, RETRY_MAX_DELAY_MS);
}

export function isRetryableStatus(status: number): boolean {
  return (
    status === HTTP_TOO_MANY_REQUESTS ||
    (status >= HTTP_SERVER_ERROR_MIN && status <= HTTP_SERVER_ERROR_MAX)
  );
}

export function assertIntegerRange(
  name: string,
  value: number,
  bounds: { min: number; max: number },
): void {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < bounds.min || value > bounds.max) {
    throw new Error(`${name} must be an integer between ${bounds.min} and ${bounds.max}.`);
  }
}

export function resolveIngestionEndpoint(apiBaseUrl: string): string {
  const trimmed = apiBaseUrl.trim().replace(/\/+$/, "");
  const parsed = new URL(trimmed);
  const path = parsed.pathname.replace(/\/+$/, "");
  if (path.endsWith("/ingest/events")) return `${parsed.origin}${path}`;
  if (path === "" || path === "/") return `${parsed.origin}/api/v1/ingest/events`;
  return `${parsed.origin}${path}/ingest/events`;
}

export function utf8ByteLength(value: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(value).byteLength;
  }
  return value.length;
}

export function computeSingleEventLimit(maxPayloadBytes: number): number {
  return Math.min(
    MAX_SINGLE_EVENT_CAP,
    Math.max(MIN_SINGLE_EVENT_CAP, maxPayloadBytes - PAYLOAD_OVERHEAD_RESERVE),
  );
}

export function computeChunkByteLimit(maxSingleEventChars: number): number {
  return Math.max(MIN_CHUNK_BYTES, Math.floor(maxSingleEventChars * CHUNK_FILL_RATIO));
}

export function normalizeEventTimestamp(rawTimestamp: number | undefined, lastTimestamp: number): number {
  if (typeof rawTimestamp === "number" && Number.isFinite(rawTimestamp) && rawTimestamp > 0) {
    return Math.round(rawTimestamp);
  }
  return Math.max(Date.now(), lastTimestamp);
}

function alignOffSurrogatePair(value: string, start: number, end: number): number {
  if (end < value.length && end > start) {
    const prev = value.charCodeAt(end - 1);
    const next = value.charCodeAt(end);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      return end - 1 > start ? end - 1 : end + 1;
    }
  }
  return end;
}

export function nextSafeChunkEnd(value: string, start: number, maxBytes: number): number {
  const end = alignOffSurrogatePair(value, start, Math.min(value.length, start + maxBytes));
  if (utf8ByteLength(value.slice(start, end)) <= maxBytes) return end;
  let low = start + 1;
  let high = end;
  let best = start;
  while (low <= high) {
    const rawMid = Math.floor((low + high) / 2);
    const candidate = alignOffSurrogatePair(value, start, rawMid);
    if (candidate > start && utf8ByteLength(value.slice(start, candidate)) <= maxBytes) {
      best = candidate;
      low = rawMid + 1;
    } else {
      high = rawMid - 1;
    }
  }
  if (best > start) return alignOffSurrogatePair(value, start, best);
  return alignOffSurrogatePair(value, start, Math.min(value.length, start + 1));
}
