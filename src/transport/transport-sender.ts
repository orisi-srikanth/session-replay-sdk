import { compressPayload } from "../worker/compression";
import type { CompressionWorkerClient } from "../worker/compression-worker";
import {
  BEACON_CONTENT_TYPE,
  GZIP_CONTENT_ENCODING,
  JSON_CONTENT_TYPE,
  SAFE_KEEPALIVE_BYTES,
} from "./transport-utils";

export interface PreparedFetchPayload {
  headers: Record<string, string>;
  body: BodyInit;
  payloadBytes: number;
  keepalive: boolean;
}

export function trySendBeaconPayload(
  endpoint: string,
  body: string,
  byteLength: number,
  discarded: boolean,
): boolean {
  if (
    discarded ||
    typeof body !== "string" ||
    byteLength === 0 ||
    byteLength > SAFE_KEEPALIVE_BYTES ||
    typeof navigator.sendBeacon !== "function"
  ) {
    return false;
  }
  try {
    const beaconBody = new Blob([body], { type: BEACON_CONTENT_TYPE });
    if (beaconBody.size === 0 || beaconBody.size > SAFE_KEEPALIVE_BYTES) return false;
    return navigator.sendBeacon(endpoint, beaconBody);
  } catch {
    return false;
  }
}

export function buildJsonFetchPayload(body: string, byteLength: number, keepalive: boolean): PreparedFetchPayload {
  return {
    headers: { "Content-Type": JSON_CONTENT_TYPE },
    body,
    payloadBytes: byteLength,
    keepalive,
  };
}

export async function compressFetchPayload(
  body: string,
  byteLength: number,
  workerClient: CompressionWorkerClient,
): Promise<PreparedFetchPayload> {
  const compression = await compressPayload(body, {
    workerCompress: workerClient.isAvailable()
      ? (bytes) => workerClient.compress(bytes)
      : undefined,
  });
  if (compression.compressed && compression.body instanceof Uint8Array) {
    return {
      headers: {
        "Content-Type": JSON_CONTENT_TYPE,
        "Content-Encoding": GZIP_CONTENT_ENCODING,
      },
      body: compression.body as unknown as BodyInit,
      payloadBytes: compression.byteLength,
      keepalive: false,
    };
  }
  return buildJsonFetchPayload(body, byteLength, false);
}
