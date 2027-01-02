'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { LeadPage } from '@/lib/lead-query'
import TechnicalTable from '@/components/TechnicalTable'
import { Presentation, List, X, ArrowRight } from 'lucide-react'

export type AccessWebinarStat = {
  webinar: string
  total: number
  pending: number
  done: number
  halfDone: number
  fullDone: number
}

export default function AccessSheetClient({
  initialPage,
  webinarStats,
  webinars = [],
  sheet = 'TECHNICAL',
  readOnly = false,
}: {
  initialPage: LeadPage
  webinarStats: AccessWebinarStat[]
  webinars?: import('@prisma/client').WebinarMaster[]
  sheet?: 'TECHNICAL' | 'SALES' | 'RECOVERY'
  readOnly?: boolean
}) {
  const router = useRouter()
  const [activeTab, setActiveTab] = useState<'webinars' | 'table'>('webinars')
  const [activeWebinarFilter, setActiveWebinarFilter] = useState<string | null>(null)

  return (
    <div className="glass-panel" style={{ height: 'calc(100vh - 48px)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexShrink: 0, flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '1.35rem', fontWeight: 700 }}>Access Sheet</h2>
          <p style={{ margin: '4px 0 0', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
            Manual course access requests sent by Sales and Recovery teams
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px', background: 'var(--card-bg)', padding: '4px', borderRadius: '8px', border: '1px solid var(--card-border)' }}>
          <button
            onClick={() => { setActiveTab('webinars'); router.refresh() }}
            style={{
              display: 'flex', alignItems: 'center', gap: '8px',
              padding: '8px 16px', borderRadius: '6px', fontSize: '0.875rem', fontWeight: 500,
              background: activeTab === 'webinars' ? 'rgba(59, 130, 246, 0.2)' : 'transparent',
              color: activeTab === 'webinars' ? '#60a5fa' : 'var(--text-muted)',
              border: 'none', cursor: 'pointer', transition: 'all 0.2s'
            }}
          >
            <Presentation size={16} />
            Webinars
          </button>
          <button
            onClick={() => { setActiveTab('table'); setActiveWebinarFilter(null) }}
            style={{
              display: 'flex', alignItems: 'center', gap: '8px',
              padding: '8px 16px', borderRadius: '6px', fontSize: '0.875rem', fontWeight: 500,
              background: activeTab === 'table' ? 'rgba(59, 130, 246, 0.2)' : 'transparent',
              color: activeTab === 'table' ? '#60a5fa' : 'var(--text-muted)',
              border: 'none', cursor: 'pointer', transition: 'all 0.2s'
            }}
          >
            <List size={16} />
            All Leads
          </button>
        </div>
      </div>

      {activeTab === 'webinars' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', flex: 1, overflowY: 'auto', minHeight: 0, paddingRight: '4px' }}>
          {webinarStats.map(({ webinar, total, pending, done, halfDone, fullDone }) => {
            const wName = webinars.find(w => w.id === webinar)?.name
            return (
              <div
                key={webinar}
                style={{
                  background: 'var(--card-bg)', border: '1px solid var(--card-border)',
                  borderRadius: '12px', padding: '20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1)'
                }}
              >
                <div>
                  <h3 style={{ color: 'var(--text-primary)', fontSize: '1.25rem', fontWeight: 600, margin: '0 0 12px 0' }}>
                    {webinar}{wName ? ` - ${wName}` : ''}
                  </h3>
                  <div style={{ display: 'flex', gap: '24px', flexWrap: 'wrap' }}>
                    <div>
                      <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Total Requests</div>
                      <div style={{ color: '#3b82f6', fontSize: '1.25rem', fontWeight: 700 }}>{total}</div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Access Pending</div>
                      <div style={{ color: '#f59e0b', fontSize: '1.25rem', fontWeight: 700 }}>{pending}</div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Access Done</div>
                      <div style={{ color: '#4ade80', fontSize: '1.25rem', fontWeight: 700 }}>{done}</div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Half Access Done</div>
                      <div style={{ color: '#38bdf8', fontSize: '1.25rem', fontWeight: 700 }}>{halfDone}</div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Full Access Done</div>
                      <div style={{ color: '#a78bfa', fontSize: '1.25rem', fontWeight: 700 }}>{fullDone}</div>
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => { setActiveWebinarFilter(webinar); setActiveTab('table') }}
                  style={{
                    display: 'flex', alignItems: 'center', gap: '8px',
                    background: '#3b82f6', color: '#fff', border: 'none',
                    padding: '12px 24px', borderRadius: '8px', fontSize: '0.9rem', fontWeight: 600,
                    cursor: 'pointer', transition: 'background 0.2s', boxShadow: '0 4px 12px rgba(59, 130, 246, 0.3)'
                  }}
                >
                  Open Access Sheet
                  <ArrowRight size={18} />
                </button>
              </div>
            )
          })}
          {webinarStats.length === 0 && (
            <div style={{ color: 'var(--text-muted)', textAlign: 'center', padding: '40px' }}>
              No access requests found yet.
            </div>
          )}
        </div>
      )}

      {activeTab === 'table' && (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden', minHeight: 0 }}>
          {activeWebinarFilter && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px', background: 'var(--card-bg)', padding: '12px 20px', borderRadius: '12px', border: '1px solid var(--card-border)' }}>
              <span style={{ color: 'var(--text-muted)', fontWeight: 500 }}>Filtered by Webinar ID:</span>
              <span style={{ color: 'var(--text-primary)', fontWeight: 600, background: 'rgba(59, 130, 246, 0.8)', padding: '4px 12px', borderRadius: '6px' }}>{activeWebinarFilter}</span>
              <button
                onClick={() => setActiveWebinarFilter(null)}
                style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '6px', background: 'transparent', color: 'var(--text-secondary)', border: '1px solid var(--card-border)', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.85rem' }}
              >
                <X size={14} /> Clear Filter
              </button>
            </div>
          )}
          <TechnicalTable
            key={activeWebinarFilter || 'ALL'}
            initialPage={initialPage}
            webinarFilter={activeWebinarFilter}
            tabType="access"
            sheet={sheet}
            readOnly={readOnly}
          />
        </div>
      )}
    </div>
  )
}
