import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import {
  assertIngestionUploadContentLengthWithinLimit,
  parseIngestionBatchUploadRequest,
} from '@/lib/adminIngestionPayload';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createAdminIngestionService } from '@/src/infrastructure/supabase/adminRepository';

export async function GET(req: NextRequest) {
  try {
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const overview = await createAdminIngestionService(principal.id).getOverview(principal);
    assertSafeStudentPayload(overview);
    return NextResponse.json(overview, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'manage_ingestion');
    assertIngestionUploadContentLengthWithinLimit(req);
    const parsed = await parseIngestionBatchUploadRequest(req);
    const created = await createAdminIngestionService(principal.id).registerPdfUploadBatch(
      principal,
      parsed
    );
    assertSafeStudentPayload(created);
    return NextResponse.json(created, {
      status: 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
