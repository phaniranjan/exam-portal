import 'server-only';
import { createPrivilegedServiceRoleClient } from '@/lib/supabaseServer';
import type { IngestionStoragePort } from '@/src/application/services/adminIngestionService';

export class SupabaseIngestionStorageAdapter implements IngestionStoragePort {
  constructor(private readonly actorUserId: string) {
    if (!actorUserId?.trim()) {
      throw new Error('Authenticated actorUserId is required for private ingestion storage.');
    }
  }

  private getClient(reason: string) {
    return createPrivilegedServiceRoleClient({
      authorizedBy: 'rbac_admin',
      reason,
      actorId: this.actorUserId,
    });
  }

  async uploadPrivatePdf(input: {
    readonly bucket: string;
    readonly objectPath: string;
    readonly bytes: Uint8Array;
  }): Promise<void> {
    const client = this.getClient('Upload private source PDF binary to private Supabase storage bucket');
    const { error } = await client.storage.from(input.bucket).upload(input.objectPath, input.bytes, {
      contentType: 'application/pdf',
      upsert: false,
    });
    if (error) {
      throw new Error(`Failed to upload PDF binary to private storage: ${error.message}`);
    }
  }

  async createSignedReadUrl(
    bucket: string,
    objectPath: string,
    expiresSeconds = 300
  ): Promise<string | null> {
    const cleanPath = objectPath?.trim() ?? '';
    if (!cleanPath) return null;
    const client = this.getClient('Generate short-lived signed read URL for private ingestion review artifact');
    const { data, error } = await client.storage
      .from(bucket)
      .createSignedUrl(cleanPath, expiresSeconds);
    if (error || !data?.signedUrl) {
      return null;
    }
    return data.signedUrl;
  }
}
