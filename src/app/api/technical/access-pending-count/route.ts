import { getSessionCookie } from '@/lib/auth';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export async function GET(req: NextRequest) {
  try {
    const sessionCookie = await getSessionCookie();
    if (!sessionCookie?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const sinceParam = req.nextUrl.searchParams.get('since');
    const sinceDate = sinceParam ? new Date(sinceParam) : null;
    const hasValidSince = Boolean(sinceDate && Number.isFinite(sinceDate.getTime()));

    const count = await prisma.lead.count({
      where: {
        OR: [
          { manualAccessType: { not: null } },
          { upsells: { some: { paymentFor: 'COURSE', manualAccessType: { not: null } } } }
        ],
        ...(hasValidSince
          ? { manualAccessSentAt: { gt: sinceDate! } }
          : { accessStatus: { equals: 'Pending', mode: 'insensitive' } })
      }
    });

    return NextResponse.json({ count });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
