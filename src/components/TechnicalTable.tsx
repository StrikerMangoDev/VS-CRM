'use client'
import BodyPortal from '@/components/BodyPortal'
import { useLeadPage,usePageNumber } from '@/hooks/use-lead-page'
import type { LeadPage } from '@/lib/lead-query'

import { useState,useTransition,useEffect,useRef } from 'react'
import { updateTechnicalStageAction,updateWhatsAppStatusAction,updateAccessDetailsAction,updateUpsellAccessTypeAction } from '@/app/actions/lead'
import { initiateCallAction,checkCallStatusAction,saveCallLogAction } from '@/app/actions/call'
import { PhoneCall,PhoneOff } from 'lucide-react'
import type { Lead } from '@prisma/client'

export default function TechnicalTable({ initialPage, tabType, webinarFilter, sheet = 'TECHNICAL', readOnly = false }: { initialPage: LeadPage, webinarFilter?: string | null, tabType: 'daily_paid' | 'welcome_call' | 'access', sheet?: 'TECHNICAL' | 'SALES' | 'RECOVERY', readOnly?: boolean }) {
  const [, startTransition] = useTransition()
  
  const [activeCallLead, setActiveCallLead] = useState<Lead | null>(null)
  const [isCalling, setIsCalling] = useState(false)
  const [callStatusMessage, setCallStatusMessage] = useState('')
  const [callDuration, setCallDuration] = useState<number>(0)
  const [isCallConnected, setIsCallConnected] = useState(false)
  const [, setHasCallBeenLive] = useState(false)
  const [callRefId, setCallRefId] = useState<string | null>(null)
  const latestCallRef = useRef<string | null>(null)
  useEffect(() => { latestCallRef.current = callRefId }, [callRefId])
  const callDurationRef = useRef(0)
  useEffect(() => { callDurationRef.current = callDuration }, [callDuration])

  useEffect(() => {
    let interval: NodeJS.Timeout;
    if (isCallConnected) {
      interval = setInterval(() => {
        setCallDuration(prev => prev + 1);
      }, 1000);
    }
    return () => clearInterval(interval);
  }, [isCallConnected]);

  useEffect(() => {
    if (!isCalling || !callRefId) return;

    let cancelled = false;
    const interval = setInterval(async () => {
      if (cancelled) return;
      const ref = callRefId;
      try {
        const status = await checkCallStatusAction(ref);
        if (cancelled || latestCallRef.current !== ref) return;

        if (status.active) {
          if (status.live) {
            setIsCallConnected(true);
            setHasCallBeenLive(true);
            setCallStatusMessage('Call in progress');
          } else {
            setCallStatusMessage('Ringing your phone... Please answer');
          }
        } else {
          // Call ended
          setIsCallConnected(false);
          clearInterval(interval);

          const finalDuration = typeof status.duration === 'number' ? status.duration : callDurationRef.current;
          if (activeCallLead && ref) {
            try {
              const result = await saveCallLogAction({
                leadId: activeCallLead.id,
                refId: ref,
                duration: finalDuration
              });
              if (cancelled || latestCallRef.current !== ref) return;
              if (result.success && result.callRecord) {
                setCallStatusMessage(result.callStatus === 'CALL_CONNECTED' ? `Call Completed (${result.callRecord.duration}s)` : 'Call Missed / Not Answered');
              }
            } catch {
              // ignore
            }
          }

          setTimeout(() => {
            if (cancelled || latestCallRef.current !== ref) return;
            setActiveCallLead(null);
            setIsCalling(false);
            setCallDuration(0);
            setCallRefId(null);
          }, 2500);
        }
      } catch {
        // ignore
      }
    }, 3000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [isCalling, callRefId, activeCallLead]);

  const formatDuration = (seconds: number) => {
    const m = Math.floor(seconds / 60)
    const s = seconds % 60
    return `${m}:${s < 10 ? '0' : ''}${s}`
  }

  const [pageSize, setPageSize] = useState(15)
  const [requestedPage,setRequestedPage] = usePageNumber(JSON.stringify({sheet,tabType,webinarFilter,pageSize}))
  const pageData=useLeadPage(initialPage,{sheet,page:requestedPage,size:pageSize,tab:tabType,webinar:webinarFilter||''})
  const leads=pageData.rows
  const currentPage=Math.min(requestedPage,Math.max(1,Math.ceil(pageData.total/pageSize)))
  const setCurrentPage=(next:number|((page:number)=>number))=>setRequestedPage(typeof next==='function'?next(currentPage):next)
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<string>>(new Set())

  const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked) {
      const newSelected = new Set(selectedLeadIds)
      paginatedLeads.forEach(l => newSelected.add(l.id))
      setSelectedLeadIds(newSelected)
    } else {
      const newSelected = new Set(selectedLeadIds)
      paginatedLeads.forEach(l => newSelected.delete(l.id))
      setSelectedLeadIds(newSelected)
    }
  }

  const handleSelectLead = (id: string) => {
    const newSelected = new Set(selectedLeadIds)
    if (newSelected.has(id)) newSelected.delete(id)
    else newSelected.add(id)
    setSelectedLeadIds(newSelected)
  }

  const paginatedLeads=leads
  const totalPages=Math.ceil(pageData.total/pageSize)

  const handleAction = (leadId: string, actionType: 'WHATSAPP' | 'LMS' | 'WELCOME') => {
    startTransition(async () => {
      await updateTechnicalStageAction(leadId, actionType)
    })
  }

  const handleWhatsAppChange = (leadId: string, joined: boolean) => {
    startTransition(async () => {
      await updateWhatsAppStatusAction(leadId, joined)
    })
  }

  const handleAccessDetailsChange = (leadId: string, field: 'status' | 'type' | 'remark', value: string) => {
    const lead = leads.find(l => l.id === leadId)
    if (!lead) return
    const status = field === 'status' ? value : lead.accessStatus
    const type = field === 'type' ? value : lead.accessType
    const remark = field === 'remark' ? value : lead.accessRemark
    startTransition(async () => {
      await updateAccessDetailsAction(leadId, status, type || null, remark ?? null)
    })
  }

  return (
    <div className="glass-panel" style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 320px)' }}>
      <div className="table-container" style={{ flex: 1, overflowY: 'auto', minHeight: 0, paddingRight: '8px' }}>
        <table>
        <thead>
          <tr>
            <th style={{ width: '40px' }}>
              <input type="checkbox" onChange={handleSelectAll} checked={paginatedLeads.length > 0 && paginatedLeads.every(l => selectedLeadIds.has(l.id))} style={{ cursor: 'pointer' }} />
            </th>
            <th>Lead ID</th>
            {tabType !== 'daily_paid' && <th>Name</th>}
            <th>{tabType === 'access' ? 'Mobile & Email' : 'Mobile'}</th>
            {tabType === 'daily_paid' ? (
              <>
                <th>Webinar ID</th>
                <th>WhatsApp Joined</th>
              </>
            ) : tabType === 'access' ? (
              <>
                <th>Webinar ID</th>
                <th>State</th>
                <th>Course</th>
                <th>Upsell</th>
                <th>Total Paid</th>
                <th>Update Status</th>
                <th>Access Status</th>
                <th>Access Type</th>
                <th style={{ minWidth: '220px' }}>Remark</th>
              </>
            ) : (
              <>
                <th>Current Stage</th>
                <th>Action Required</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {paginatedLeads.map((lead) => {
            if (tabType === 'daily_paid') {
              return (
                <tr key={lead.id}>
                  <td>
                    <input type="checkbox" checked={selectedLeadIds.has(lead.id)} onChange={() => handleSelectLead(lead.id)} style={{ cursor: 'pointer' }} />
                  </td>
                  <td style={{ color: 'var(--text-muted)', fontWeight: 500 }}>{lead.uniqueId}</td>
                  <td style={{ color: 'var(--text-muted)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span>{lead.mobileNumber}</span>
                      <button 
                        onClick={(e) => {
                          e.stopPropagation();
                          setActiveCallLead(lead);
                          setIsCalling(true);
                          setCallDuration(0);
                          setIsCallConnected(false);
                          setCallRefId(null);
                          setHasCallBeenLive(false);
                          setCallStatusMessage('Initiating call...');
                          initiateCallAction(lead.id).then(res => {
                            if (res.error) {
                              setCallStatusMessage(res.error);
                              setTimeout(() => {
                                setIsCalling(false);
                                setActiveCallLead(null);
                              }, 3000);
                            } else { 
                              if (res.ref_id) setCallRefId(res.ref_id);
                              setCallStatusMessage('Calling your phone... Please answer');
                            }
                          }).catch(() => {
                            setCallStatusMessage('Failed to initiate call.');
                            setTimeout(() => {
                              setIsCalling(false);
                              setActiveCallLead(null);
                            }, 3000);
                          });
                        }}
                        style={{ 
                          padding: '4px 6px', 
                          background: 'rgba(34, 197, 94, 0.1)', 
                          color: 'var(--success)', 
                          border: '1px solid rgba(34, 197, 94, 0.2)', 
                          borderRadius: '6px', 
                          display: 'flex', 
                          alignItems: 'center',
                          justifyContent: 'center',
                          transition: 'all 0.2s',
                          cursor: 'pointer'
                        }} 
                        title="Call"
                      >
                        <PhoneCall size={14} />
                      </button>
                    </div>
                  </td>
                  <td style={{ color: 'var(--text-muted)' }}>{lead.webinarId || lead.webinarName || '-'}</td>
                  <td>
                    {lead.whatsappJoined ? (
                      <button 
                        onClick={() => handleWhatsAppChange(lead.id, false)}
                        style={{ padding: '6px 12px', fontSize: '0.75rem', background: 'rgba(34, 197, 94, 0.2)', color: '#4ade80', border: '1px solid rgba(34, 197, 94, 0.5)', borderRadius: '6px', cursor: 'pointer' }}
                      >
                        Joined
                      </button>
                    ) : (
                      <button 
                        onClick={() => handleWhatsAppChange(lead.id, true)}
                        className="btn btn-primary"
                        style={{ padding: '6px 12px', fontSize: '0.75rem' }}
                      >
                        Mark as Joined
                      </button>
                    )}
                  </td>
                </tr>
              )
            }

            let currentStage = ''
            let actionType: 'WHATSAPP' | 'LMS' | 'WELCOME' = 'WHATSAPP'
            let actionLabel = ''
            let badgeClass = ''

            if (tabType === 'welcome_call') {
              currentStage = 'Welcome Call Pending'
              actionType = 'WELCOME'
              actionLabel = 'Complete Welcome Call'
              badgeClass = 'badge-primary'
            }

            return (
              <tr key={lead.id}>
                <td>
                  <input type="checkbox" checked={selectedLeadIds.has(lead.id)} onChange={() => handleSelectLead(lead.id)} style={{ cursor: 'pointer' }} />
                </td>
                <td style={{ color: 'var(--text-muted)', fontWeight: 500 }}>{lead.uniqueId}</td>
                <td style={{ color: 'var(--text-primary)', whiteSpace: 'nowrap', maxWidth: '140px', overflow: 'hidden', textOverflow: 'ellipsis' }} title={lead.name}>{lead.name}</td>
                <td style={{ color: 'var(--text-muted)' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ whiteSpace: 'nowrap' }}>{lead.mobileNumber}</span>
                      <button 
                        onClick={(e) => {
                          e.stopPropagation();
                          setActiveCallLead(lead);
                          setIsCalling(true);
                          setCallDuration(0);
                          setIsCallConnected(false);
                          setCallRefId(null);
                          setHasCallBeenLive(false);
                          setCallStatusMessage('Initiating call...');
                          initiateCallAction(lead.id).then(res => {
                            if (res.error) {
                              setCallStatusMessage(res.error);
                              setTimeout(() => {
                                setIsCalling(false);
                                setActiveCallLead(null);
                              }, 3000);
                            } else { 
                              if (res.ref_id) setCallRefId(res.ref_id);
                              setCallStatusMessage('Calling your phone... Please answer');
                            }
                          }).catch(() => {
                            setCallStatusMessage('Failed to initiate call.');
                            setTimeout(() => {
                              setIsCalling(false);
                              setActiveCallLead(null);
                            }, 3000);
                          });
                        }}
                        style={{ 
                          padding: '4px 6px', 
                          background: 'rgba(34, 197, 94, 0.1)', 
                          color: 'var(--success)', 
                          border: '1px solid rgba(34, 197, 94, 0.2)', 
                          borderRadius: '6px', 
                          display: 'flex', 
                          alignItems: 'center',
                          justifyContent: 'center',
                          transition: 'all 0.2s',
                          cursor: 'pointer'
                        }} 
                        title="Call"
                      >
                        <PhoneCall size={14} />
                      </button>
                    </div>
                    {tabType === 'access' && (
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', whiteSpace: 'nowrap', maxWidth: '180px', overflow: 'hidden', textOverflow: 'ellipsis' }} title={lead.email || '-'}>
                        {lead.email || '-'}
                      </div>
                    )}
                  </div>
                </td>
                {tabType === 'access' && (() => {
                  const allUpsells = lead.upsells || []
                  const allUpsellTotal = allUpsells.reduce((sum, u) => sum + (Number(u.amount) || 0), 0)
                  const courseUpsells = allUpsells.filter(u => u.paymentFor === 'COURSE')
                  const qualifiedCourseUpsells = courseUpsells.filter(u => Boolean(u.manualAccessType))
                  const upsellAmount = qualifiedCourseUpsells.reduce((sum, u) => sum + (Number(u.amount) || 0), 0)
                  const installmentSum = (Number(lead.amount1) || 0) + (Number(lead.amount2) || 0) + (Number(lead.amount3) || 0)
                  const rawCourseAmount = installmentSum > 0 ? installmentSum : Math.max(0, (lead.totalPayment || 0) - allUpsellTotal)
                  const rawCourseCategory = (() => {
                    if (rawCourseAmount <= 0) return '-'
                    if (lead.courseType === 'VASTU') return 'Course (Vastu)'
                    if (lead.courseType === 'ASTRO') return 'Course (Astro)'
                    const wHint = `${lead.webinarId || ''} ${lead.webinarName || ''}`.toLowerCase()
                    return (wHint.includes('vastu') || (lead.webinarId || '').toUpperCase().startsWith('VST')) ? 'Course (Vastu)' : 'Course (Astro)'
                  })()
                  const primaryQualifies = Boolean(lead.manualAccessType)
                  const courseAmount = primaryQualifies ? rawCourseAmount : 0
                  const courseCategory = primaryQualifies ? rawCourseCategory : '-'
                  const upsellCategories = qualifiedCourseUpsells.length > 0
                    ? Array.from(new Set(qualifiedCourseUpsells.map(u => u.courseType ? `Course (${u.courseType === 'VASTU' ? 'Vastu' : 'Astro'})` : 'Course'))).join(', ')
                    : '-'
                  return (
                  <>
                    <td style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{lead.webinarId || lead.webinarName || '-'}</td>
                    <td style={{ color: 'var(--text-muted)' }}>{lead.state || '-'}</td>
                    <td>
                      <div style={{ color: 'var(--success)', fontWeight: 600 }}>₹{courseAmount.toLocaleString('en-IN')}</div>
                      <div style={{ fontSize: '0.73rem', color: courseCategory !== '-' ? '#a78bfa' : 'var(--text-muted)', fontWeight: 500 }}>{courseCategory}</div>
                      {lead.manualAccessType && (
                        <div style={{ fontSize: '0.7rem', color: '#fbbf24', fontWeight: 600, marginTop: '2px' }}>
                          Manual: {lead.manualAccessType === 'FULL' ? 'For Full Access' : 'For Half Access'}
                        </div>
                      )}
                    </td>
                    <td>
                      <div style={{ color: upsellAmount > 0 ? '#60a5fa' : 'var(--text-muted)', fontWeight: upsellAmount > 0 ? 600 : 400 }}>₹{upsellAmount.toLocaleString('en-IN')}</div>
                      <div style={{ fontSize: '0.73rem', color: upsellCategories !== '-' ? 'var(--text-secondary)' : 'var(--text-muted)' }}>{upsellCategories}</div>
                      {qualifiedCourseUpsells.some(u => u.manualAccessType) && (
                        <div style={{ fontSize: '0.7rem', color: '#fbbf24', fontWeight: 600, marginTop: '2px' }}>
                          {qualifiedCourseUpsells
                            .filter(u => u.manualAccessType)
                            .map(u => `Manual: ${u.manualAccessType === 'FULL' ? 'For Full Access' : 'For Half Access'}`)
                            .join(', ')}
                        </div>
                      )}
                    </td>
                    <td style={{ color: 'var(--text-primary)', fontWeight: 600 }}>₹{(courseAmount + upsellAmount).toLocaleString('en-IN')}</td>
                    <td style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                      {(() => {
                        const sentAt = lead.manualAccessSentAt || lead.updateStatusDate
                        const sentBy = lead.manualAccessByName || lead.upsells?.find(u => u.manualAccessType && u.manualAccessByName)?.manualAccessByName || null
                        if (!sentAt && !sentBy) return '-'
                        return (
                          <>
                            {sentAt && (
                              <>
                                <div>{new Date(sentAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}</div>
                                <div style={{ fontSize: '0.73rem', opacity: 0.85 }}>{new Date(sentAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })}</div>
                              </>
                            )}
                            {sentBy && (
                              <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', fontWeight: 500, marginTop: '2px' }}>
                                ({sentBy})
                              </div>
                            )}
                          </>
                        )
                      })()}
                    </td>
                    <td>
                      {readOnly ? (
                        <span style={{
                          color: lead.accessStatus === 'Done' ? '#4ade80' : '#fbbf24',
                          fontWeight: 600,
                          fontSize: '0.8rem'
                        }}>
                          {lead.accessStatus || 'Pending'}
                        </span>
                      ) : (
                        <select
                          value={lead.accessStatus}
                          onChange={(e) => handleAccessDetailsChange(lead.id, 'status', e.target.value)}
                          style={{
                            background: 'var(--card-bg)',
                            border: '1px solid var(--card-border)',
                            color: lead.accessStatus === 'Done' ? '#4ade80' : 'var(--text-primary)',
                            padding: '4px 8px',
                            borderRadius: '4px',
                            fontSize: '0.8rem',
                            outline: 'none',
                            cursor: 'pointer'
                          }}
                        >
                          <option value="Pending">Pending</option>
                          <option value="Done">Done</option>
                        </select>
                      )}
                    </td>
                    <td>
                      {(() => {
                        const hasCourseUpsells = qualifiedCourseUpsells.length > 0
                        if (readOnly) {
                          return (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '110px' }}>
                              {primaryQualifies && (
                                <div>
                                  {hasCourseUpsells && (
                                    <div style={{ fontSize: '0.68rem', color: '#a78bfa', fontWeight: 600 }}>
                                      {courseCategory !== '-' ? courseCategory : '1st Course'}
                                    </div>
                                  )}
                                  <span style={{ fontSize: '0.8rem', color: lead.accessType ? 'var(--text-primary)' : 'var(--text-muted)', fontWeight: 500 }}>
                                    {lead.accessType || 'Pending'}
                                  </span>
                                </div>
                              )}
                              {qualifiedCourseUpsells.map((cu) => {
                                const upsellLabel = cu.courseType ? `Course (${cu.courseType === 'VASTU' ? 'Vastu' : 'Astro'})` : 'Upsell Course'
                                return (
                                  <div key={cu.id}>
                                    <div style={{ fontSize: '0.68rem', color: '#60a5fa', fontWeight: 600 }}>{upsellLabel}</div>
                                    <span style={{ fontSize: '0.8rem', color: cu.accessType ? 'var(--text-primary)' : 'var(--text-muted)', fontWeight: 500 }}>
                                      {cu.accessType || 'Pending'}
                                    </span>
                                  </div>
                                )
                              })}
                            </div>
                          )
                        }
                        const selectStyle = {
                          background: 'var(--card-bg)',
                          border: '1px solid var(--card-border)',
                          color: 'var(--text-primary)',
                          padding: '4px 8px',
                          borderRadius: '4px',
                          fontSize: '0.8rem',
                          outline: 'none',
                          cursor: 'pointer',
                          width: '100%'
                        }
                        if (!hasCourseUpsells && primaryQualifies) {
                          return (
                            <select
                              value={lead.accessType || ''}
                              onChange={(e) => handleAccessDetailsChange(lead.id, 'type', e.target.value)}
                              style={selectStyle}
                            >
                              <option value="" disabled>Select Type...</option>
                              <option value="Half">Half</option>
                              <option value="Full">Full</option>
                              <option value="Pending">Pending</option>
                            </select>
                          )
                        }
                        return (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: '130px' }}>
                            {primaryQualifies && (
                              <div>
                                <div style={{ fontSize: '0.68rem', color: '#a78bfa', fontWeight: 600, marginBottom: '2px' }}>
                                  {courseCategory !== '-' ? courseCategory : '1st Course'}
                                </div>
                                <select
                                  value={lead.accessType || ''}
                                  onChange={(e) => handleAccessDetailsChange(lead.id, 'type', e.target.value)}
                                  style={selectStyle}
                                >
                                  <option value="" disabled>Select Type...</option>
                                  <option value="Half">Half</option>
                                  <option value="Full">Full</option>
                                  <option value="Pending">Pending</option>
                                </select>
                              </div>
                            )}
                            {qualifiedCourseUpsells.map((cu) => {
                              const upsellLabel = cu.courseType ? `Course (${cu.courseType === 'VASTU' ? 'Vastu' : 'Astro'})` : 'Upsell Course'
                              return (
                                <div key={cu.id}>
                                  <div style={{ fontSize: '0.68rem', color: '#60a5fa', fontWeight: 600, marginBottom: '2px' }}>
                                    {upsellLabel}
                                  </div>
                                  <select
                                    value={cu.accessType || ''}
                                    onChange={(e) => {
                                      const val = e.target.value
                                      startTransition(async () => {
                                        await updateUpsellAccessTypeAction(lead.id, cu.id, val)
                                      })
                                    }}
                                    style={selectStyle}
                                  >
                                    <option value="" disabled>Select Type...</option>
                                    <option value="Half">Half</option>
                                    <option value="Full">Full</option>
                                    <option value="Pending">Pending</option>
                                  </select>
                                </div>
                              )
                            })}
                          </div>
                        )
                      })()}
                    </td>
                    <td style={{ minWidth: '220px' }}>
                      {readOnly ? (
                        <div style={{ color: lead.accessRemark ? 'var(--text-primary)' : 'var(--text-muted)', fontSize: '0.8rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                          {lead.accessRemark || '-'}
                        </div>
                      ) : (
                        <textarea
                        key={`${lead.id}-${lead.accessRemark || ''}`}
                        rows={1}
                        defaultValue={lead.accessRemark || ''}
                        placeholder="Add remark (max 20 words)..."
                        onChange={(e) => {
                          const words = e.target.value.trim().split(/\s+/).filter(Boolean)
                          if (words.length > 20) {
                            const truncated = words.slice(0, 20).join(' ')
                            e.target.value = truncated
                          }
                          e.target.style.height = 'auto'
                          e.target.style.height = `${e.target.scrollHeight}px`
                        }}
                        onFocus={(e) => {
                          e.target.style.height = 'auto'
                          e.target.style.height = `${e.target.scrollHeight}px`
                        }}
                        onBlur={(e) => {
                          const nextVal = e.target.value.trim()
                          if (nextVal !== (lead.accessRemark || '')) {
                            handleAccessDetailsChange(lead.id, 'remark', nextVal)
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault()
                            e.currentTarget.blur()
                          }
                        }}
                        style={{
                          background: 'var(--card-bg)',
                          border: '1px solid var(--card-border)',
                          color: 'var(--text-primary)',
                          padding: '5px 8px',
                          borderRadius: '4px',
                          fontSize: '0.8rem',
                          outline: 'none',
                          width: '100%',
                          minWidth: '210px',
                          resize: 'none',
                          overflow: 'hidden',
                          lineHeight: '1.35',
                          fontFamily: 'inherit'
                        }}
                      />
                      )}
                    </td>
                  </>
                  )
                })()}
                {tabType === 'welcome_call' && (
                  <>
                    <td>
                      <span className={`badge ${badgeClass}`} style={badgeClass === 'badge-primary' ? { background: 'rgba(59, 130, 246, 0.15)', color: 'var(--primary)' } : {}}>
                        {currentStage}
                      </span>
                    </td>
                    <td>
                      <button 
                        onClick={() => handleAction(lead.id, actionType)}
                        className="btn btn-primary" 
                        style={{ padding: '6px 12px', fontSize: '0.75rem' }}
                      >
                        {actionLabel}
                      </button>
                    </td>
                  </>
                )}
              </tr>
            )
          })}
          {pageData.total === 0 && (
            <tr>
              <td colSpan={tabType === 'daily_paid' ? 4 : tabType === 'access' ? 10 : 5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>
                No pending tasks for this queue!
              </td>
            </tr>
          )}
        </tbody>
      </table>
      </div>

      {pageData.total > 0 && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '16px', padding: '0 8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <span style={{ color: 'var(--text-muted)', fontSize: '0.875rem' }}>Rows per page:</span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value))
                setCurrentPage(1)
              }}
              style={{
                background: 'var(--card-bg)',
                border: '1px solid var(--card-border)',
                color: 'var(--text-primary)',
                padding: '4px 8px',
                borderRadius: '6px',
                fontSize: '0.875rem',
                outline: 'none',
                cursor: 'pointer'
              }}
            >
              {[15, 25, 50, 100].map(size => (
                <option key={size} value={size}>{size}</option>
              ))}
            </select>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <span style={{ color: 'var(--text-muted)', fontSize: '0.875rem' }}>
              Showing {(currentPage - 1) * pageSize + 1} to {Math.min(currentPage * pageSize, pageData.total)} of {pageData.total} entries
            </span>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                style={{
                  padding: '6px 12px',
                  background: currentPage === 1 ? 'rgba(255,255,255,0.05)' : 'rgba(59, 130, 246, 0.2)',
                  color: currentPage === 1 ? 'var(--text-muted)' : '#60a5fa',
                  border: '1px solid ' + (currentPage === 1 ? 'transparent' : 'rgba(59, 130, 246, 0.3)'),
                  borderRadius: '6px',
                  cursor: currentPage === 1 ? 'not-allowed' : 'pointer',
                  fontSize: '0.875rem',
                  fontWeight: 500,
                  transition: 'all 0.2s'
                }}
              >
                Previous
              </button>
              <button
                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                style={{
                  padding: '6px 12px',
                  background: currentPage === totalPages ? 'rgba(255,255,255,0.05)' : 'rgba(59, 130, 246, 0.2)',
                  color: currentPage === totalPages ? 'var(--text-muted)' : '#60a5fa',
                  border: '1px solid ' + (currentPage === totalPages ? 'transparent' : 'rgba(59, 130, 246, 0.3)'),
                  borderRadius: '6px',
                  cursor: currentPage === totalPages ? 'not-allowed' : 'pointer',
                  fontSize: '0.875rem',
                  fontWeight: 500,
                  transition: 'all 0.2s'
                }}
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}
      
      {activeCallLead && (
        <BodyPortal><div style={{
          position: 'fixed' as const, top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.7)', backdropFilter: 'blur(4px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          zIndex: 1000
        }}>
          <div className="card" style={{ 
            background: 'var(--card-bg)', border: '1px solid var(--card-border)',
            borderRadius: '12px', padding: '32px', width: '90%', maxWidth: '400px',
            textAlign: 'center', position: 'relative' as const,
            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
          }}>
            {isCalling ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px' }}>
                <div style={{ 
                  width: '64px', 
                  height: '64px', 
                  borderRadius: '50%', 
                  background: 'rgba(34, 197, 94, 0.2)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--success)',
                  animation: 'pulse 2s infinite'
                }}>
                  <PhoneCall size={32} />
                </div>
                <h3 style={{ fontSize: '1.25rem', color: 'var(--text-primary)', fontWeight: 600, margin: 0 }}>
                  Calling {activeCallLead.name || activeCallLead.mobileNumber}
                </h3>
                <p style={{ color: 'var(--text-muted)', fontSize: '1rem', margin: 0 }}>
                  {activeCallLead.mobileNumber}
                </p>
                <div style={{ marginTop: '8px', color: callStatusMessage.includes('Error') || callStatusMessage.includes('Failed') ? '#ef4444' : '#60a5fa', fontSize: '0.875rem', whiteSpace: 'pre-wrap' }}>
                  {callStatusMessage}
                </div>
                {isCallConnected && (
                  <div style={{ fontSize: '2.5rem', fontWeight: 'bold', color: 'var(--success)', marginTop: '16px', fontVariantNumeric: 'tabular-nums' }}>
                    {formatDuration(callDuration)}
                  </div>
                )}
                <button 
                  onClick={() => {
                    if (callRefId && callDuration > 0 && activeCallLead) {
                      saveCallLogAction({
                        leadId: activeCallLead.id,
                        refId: callRefId,
                        duration: callDuration
                      }).catch(() => {});
                    }
                    setActiveCallLead(null)
                    setIsCalling(false)
                    setIsCallConnected(false)
                    setCallDuration(0)
                  }}
                  style={{
                    marginTop: '24px',
                    padding: '12px 24px',
                    borderRadius: '8px',
                    border: 'none',
                    background: '#ef4444',
                    color: 'var(--text-primary)',
                    fontWeight: 500,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px'
                  }}
                >
                  <PhoneOff size={18} />
                  End Call / Close
                </button>
                <style>{`
                  @keyframes pulse {
                    0% { box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.4); }
                    70% { box-shadow: 0 0 0 15px rgba(34, 197, 94, 0); }
                    100% { box-shadow: 0 0 0 0 rgba(34, 197, 94, 0); }
                  }
                `}</style>
              </div>
            ) : null}
          </div>
        </div></BodyPortal>
      )}
    </div>
  )
}
