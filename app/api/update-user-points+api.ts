import { createClerkClient, verifyToken } from '@clerk/backend';

/**
 * Legacy Expo Router API route kept authenticated and aligned with `server.mjs`.
 * Authoritative wallet and points mutations live on the Express API (`server.mjs`).
 */
export async function POST(request: Request) {
  try {
    const authHeader = request.headers.get('authorization') || '';
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    const secretKey = process.env.CLERK_SECRET_KEY || '';
    if (!match || !secretKey) {
      return Response.json({ error: 'Authentication required' }, { status: 401 });
    }

    const claims = await verifyToken(match[1].trim(), { secretKey });
    const clerkClient = createClerkClient({ secretKey });
    const caller = await clerkClient.users.getUser(claims.sub);
    const callerCanonicalId = caller.externalId || caller.id;
    // Never trust Clerk metadata for privileges. This legacy route is
    // read-only (HTTP 410); all wallet mutations use /api/wallet/* on the
    // authoritative server, which checks Sanity isAdmin server-side.
    const body = await request.json();
    const { userId, pointsToAdd, senderId } = body || {};
    if (!userId || typeof pointsToAdd !== 'number' || !Number.isFinite(pointsToAdd)) {
      return Response.json({ error: 'Invalid request data' }, { status: 400 });
    }

    if (senderId !== callerCanonicalId && userId !== callerCanonicalId) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    return Response.json(
      { error: 'Use /api/wallet/* endpoints on EXPO_PUBLIC_SERVER_URL' },
      { status: 410 },
    );
  } catch (error: any) {
    return Response.json(
      { error: 'Authentication failed', details: error?.message },
      { status: 401 },
    );
  }
}
