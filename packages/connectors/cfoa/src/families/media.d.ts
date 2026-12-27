import type { CloudflareApiClient } from "../api-client.js";
export interface CloudflareR2ListingOptions {
  cursor?: string;
  perPage?: number;
  prefix?: string;
  delimiter?: string;
  jurisdiction?: string;
}
export interface CloudflareR2ObjectMetadata {
  key: string;
  size: number;
  etag: string | null;
  http_metadata: Record<string, unknown> | null;
  uploaded: string | null;
  storage_class: string | null;
}
export interface CloudflareR2ObjectPage {
  bucket: string;
  prefix: string;
  delimiter: string;
  objects: CloudflareR2ObjectMetadata[];
  prefixes: string[];
  cursor: string | null;
  truncated: boolean;
}
export function listCloudflareR2Objects(client: CloudflareApiClient, bucketName: string, opts?: CloudflareR2ListingOptions): Promise<CloudflareR2ObjectPage>;
export function getCloudflareR2Object(client: CloudflareApiClient, bucketName: string, objectKey: string, opts?: {jurisdiction?: string; range?: string}): Promise<{ok: true; http_status: number; headers: Record<string, string>; body: ReadableStream<Uint8Array> | null}>;
