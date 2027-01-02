import { getLeadPage } from '@/app/actions/lead-query'
import { getSessionCookie } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import AccessSheetClient, { type AccessWebinarStat } from '@/components/AccessSheetClient'
import { redirect } from 'next/navigation'

export default async function TechnicalAccessPage() {
  const sessionCookie = await getSessionCookie()

  if (!sessionCookie) redirect('/login')

  const user = sessionCookie.user

  if (user.department !== 'ALL' && user.department !== 'TECHNICAL') {
    redirect('/')
  }

  const [initialPage, accessLeads, webinars] = await Promise.all([
    getLeadPage({ sheet: 'TECHNICAL', tab: 'access' }),
    prisma.lead.findMany({
      where: {
        OR: [
          { manualAccessType: { not: null } },
          { upsells: { some: { paymentFor: 'COURSE', manualAccessType: { not: null } } } }
        ]
      },
      select: {
        webinarId: true,
        webinarName: true,
        accessStatus: true,
        accessType: true,
        manualAccessType: true,
        upsells: {
          where: { paymentFor: 'COURSE', manualAccessType: { not: null } },
          select: { accessType: true }
        }
      },
      orderBy: { createdAt: 'desc' }
    }),
    prisma.webinarMaster.findMany({ orderBy: { date: 'desc' } })
  ])

  const statsMap = new Map<string, AccessWebinarStat>()
  for (const lead of accessLeads) {
    const key = lead.webinarId || lead.webinarName || 'Unassigned'
    const entry = statsMap.get(key) || { webinar: key, total: 0, pending: 0, done: 0, halfDone: 0, fullDone: 0 }
    entry.total += 1
    const isDone = (lead.accessStatus || '').toLowerCase() === 'done'
    if (isDone) {
      entry.done += 1
      if (lead.manualAccessType) {
        const t = (lead.accessType || '').toLowerCase()
        if (t === 'full') entry.fullDone += 1
        else if (t === 'half') entry.halfDone += 1
      }
      for (const u of lead.upsells) {
        const t = (u.accessType || '').toLowerCase()
        if (t === 'full') entry.fullDone += 1
        else if (t === 'half') entry.halfDone += 1
      }
    } else {
      entry.pending += 1
    }
    statsMap.set(key, entry)
  }

  return (
    <AccessSheetClient
      initialPage={initialPage}
      webinarStats={Array.from(statsMap.values())}
      webinars={webinars}
    />
  )
}
