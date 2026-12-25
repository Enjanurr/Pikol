import type { RuntimeConfig } from './env.js';
import { BookingError } from '../modules/bookings/types.js';

export const MAX_PROOF_BYTES = 5 * 1024 * 1024; // 5 MB

export type DetectedImageType =
  | { mime: 'image/jpeg'; ext: 'jpg' }
  | { mime: 'image/png'; ext: 'png' }
  | { mime: 'image/webp'; ext: 'webp' };

export function detectImageType(buffer: Buffer): DetectedImageType | null {
  if (buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }

  // WebP: RIFF <4-byte size> WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }

  return null;
}

export interface ProofStreamResult {
  contentType: string;
  body: ReadableStream<Uint8Array>;
}

export interface ProofStorage {
  uploadProof(input: { key: string; contentType: string; data: Buffer }): Promise<void>;
  deleteProof(key: string): Promise<void>;
  getProofStream(key: string): Promise<ProofStreamResult>;
}

function encodeObjectPath(key: string): string {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function createSupabaseProofStorage(options: {
  supabaseUrl: string;
  serviceRoleKey: string;
  bucket: string;
}): ProofStorage {
  const baseUrl = options.supabaseUrl.replace(/\/+$/, '');
  const encodedBucket = encodeURIComponent(options.bucket);

  const authHeaders = {
    Authorization: `Bearer ${options.serviceRoleKey}`,
    apikey: options.serviceRoleKey,
  };

  return {
    async uploadProof({ key, contentType, data }) {
      const url = `${baseUrl}/storage/v1/object/${encodedBucket}/${encodeObjectPath(key)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': contentType,
          'x-upsert': 'false',
        },
        body: new Uint8Array(data),
      });
      if (!res.ok) {
        throw new Error(`Private storage upload failed with status ${res.status}.`);
      }
    },

    async deleteProof(key) {
      const url = `${baseUrl}/storage/v1/object/${encodedBucket}/${encodeObjectPath(key)}`;
      await fetch(url, {
        method: 'DELETE',
        headers: authHeaders,
      });
    },

    async getProofStream(key) {
      const url = `${baseUrl}/storage/v1/object/authenticated/${encodedBucket}/${encodeObjectPath(key)}`;
      const res = await fetch(url, {
        method: 'GET',
        headers: authHeaders,
      });
      if (res.status === 404) {
        throw new BookingError(404, 'Payment proof file not found.');
      }
      if (res.status === 400) {
        const bodyText = (await res.text().catch(() => '')).toLowerCase();
        if (bodyText.includes('not_found') || bodyText.includes('object not found')) {
          throw new BookingError(404, 'Payment proof file not found.');
        }
        throw new Error(`Private storage read failed with status ${res.status}.`);
      }
      if (!res.ok || !res.body) {
        throw new Error(`Private storage read failed with status ${res.status}.`);
      }
      return {
        contentType: res.headers.get('content-type') ?? 'application/octet-stream',
        body: res.body,
      };
    },
  };
}

export function createUnconfiguredProofStorage(): ProofStorage {
  const fail = async (): Promise<never> => {
    throw new BookingError(503, 'Payment proof storage is not configured on the server.');
  };
  return {
    uploadProof: fail,
    deleteProof: async () => undefined,
    getProofStream: fail,
  };
}

export function getMissingProofStorageEnvVars(
  config: Pick<RuntimeConfig, 'supabaseUrl' | 'supabaseServiceRoleKey' | 'supabaseStorageBucket'>,
): string[] {
  const missing: string[] = [];
  if (!config.supabaseUrl?.trim()) missing.push('SUPABASE_URL');
  if (!config.supabaseServiceRoleKey?.trim()) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  if (!config.supabaseStorageBucket?.trim()) missing.push('SUPABASE_STORAGE_BUCKET');
  return missing;
}

export function createProofStorageFromConfig(config: RuntimeConfig): ProofStorage {
  if (config.supabaseUrl && config.supabaseServiceRoleKey) {
    return createSupabaseProofStorage({
      supabaseUrl: config.supabaseUrl,
      serviceRoleKey: config.supabaseServiceRoleKey,
      bucket: config.supabaseStorageBucket,
    });
  }
  return createUnconfiguredProofStorage();
}
