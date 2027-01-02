'use client'

import React,{ useState,useEffect,useCallback } from 'react'
import { updateLeadCompleteAction } from '@/app/actions/lead'
import { actionErrorMessage } from '@/lib/action-error'
import { MessageSquare,Send,Check,Lock,AlertCircle,Plus,Trash2 } from 'lucide-react'
import { getWhatsAppTemplatesAction,updateLeadWhatsAppTemplateAction } from '@/app/actions/whatsappTemplate'
import toast from 'react-hot-toast'

type UpsellFormItem = {
  id?: string
  paymentFor: 'COURSE' | 'CONSULTANCY' | 'MALYAM_PRODUCT' | 'VASTU_REPORT'
  courseType: 'ASTRO' | 'VASTU' | ''
  amount: string
  amount1: string
  amount2: string
  amount3: string
  discount: string
  manualAccessType: string
  savedAmount1?: number | null
  savedAmount2?: number | null
  savedAmount3?: number | null
  amount1Date?: Date | string | null
  amount2Date?: Date | string | null
  amount3Date?: Date | string | null
  amount1ByName?: string | null
  amount2ByName?: string | null
  amount3ByName?: string | null
  note: string
}

export default function EditLeadModal({ 
  lead, 
  onClose, 
  isAdmin = false,
  userRole = '',
  updaterDepartment = 'SALES',
  dropdowns = {},
  onSaveSuccess
}: { 
  lead: Pick<import('@prisma/client').Lead,'id'|'name'|'uniqueId'|'mobileNumber'> & Partial<{[K in keyof import('@prisma/client').Lead]: import('@prisma/client').Lead[K] extends Date|null ? import('@prisma/client').Lead[K]|string : import('@prisma/client').Lead[K]|null} > & { upsells?: { id?: string; paymentFor: string; courseType?: string | null; amount: number; amount1?: number | null; amount2?: number | null; amount3?: number | null; amount1Date?: Date | string | null; amount2Date?: Date | string | null; amount3Date?: Date | string | null; amount1ByName?: string | null; amount2ByName?: string | null; amount3ByName?: string | null; discount?: number | null; manualAccessType?: string | null; note?: string | null }[] }, 
  onClose: () => void, 
  webinars?: (string|import('@prisma/client').WebinarMaster)[],
  executives?: import('@/lib/view-types').Person[],
  states?: string[],
  isAdmin?: boolean,
  userRole?: string,
  updaterDepartment?: string,
  dropdowns?: Record<string, string[]>,
  onSaveSuccess: (updatedLead: Partial<import('@prisma/client').Lead>&{id:string}) => void
}) {
  const webinarHint = `${lead.webinarId || ''} ${lead.webinarName || ''}`.toLowerCase()
  const inferredCourseType: 'ASTRO' | 'VASTU' =
    lead.courseType === 'VASTU' || lead.courseType === 'ASTRO'
      ? lead.courseType
      : (webinarHint.includes('vastu') || (lead.webinarId || '').toUpperCase().startsWith('VST') ? 'VASTU' : 'ASTRO')

  const defaultFormData = {
    name: lead.name || '',
    mobileNumber: lead.mobileNumber || '',
    email: lead.email || '',
    state: lead.state || '',
    callStatus: lead.callStatus || 'UNTOUCHED',
    nextFollowUpDate: lead.nextFollowUpDate ? (function() {
      const d = new Date(lead.nextFollowUpDate);
      d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
      return d.toISOString().slice(0, 16);
    })() : '',
    remark1: lead.remark1 || '',
    remark2: lead.remark2 || '',
    amount1: lead.amount1 || '',
    amount2: lead.amount2 || '',
    amount3: lead.amount3 || '',
    discount: lead.discount || '',
    courseType: inferredCourseType,
    manualAccessType: lead.manualAccessType || '',
    leadStatus: lead.leadStatus || 'IN_PROGRESS'
  }
  
  const [formData, setFormData] = useState(defaultFormData)
  const [initialFormData, ] = useState(defaultFormData)
  const [accessPopupError, setAccessPopupError] = useState<string | null>(null)
  const [upsells, setUpsells] = useState<UpsellFormItem[]>(() =>
    (lead.upsells || []).map(u => ({
      id: u.id,
      paymentFor: (['COURSE', 'CONSULTANCY', 'MALYAM_PRODUCT', 'VASTU_REPORT'].includes(u.paymentFor) ? u.paymentFor : 'CONSULTANCY') as UpsellFormItem['paymentFor'],
      courseType: (u.courseType === 'ASTRO' || u.courseType === 'VASTU' ? u.courseType : 'ASTRO'),
      amount: u.amount ? String(u.amount) : '',
      amount1: u.amount1 ? String(u.amount1) : '',
      amount2: u.amount2 ? String(u.amount2) : '',
      amount3: u.amount3 ? String(u.amount3) : '',
      discount: u.discount ? String(u.discount) : '',
      manualAccessType: u.manualAccessType || '',
      savedAmount1: u.amount1,
      savedAmount2: u.amount2,
      savedAmount3: u.amount3,
      amount1Date: u.amount1Date,
      amount2Date: u.amount2Date,
      amount3Date: u.amount3Date,
      amount1ByName: u.amount1ByName,
      amount2ByName: u.amount2ByName,
      amount3ByName: u.amount3ByName,
      note: u.note || ''
    }))
  )

  const isLeadClosed = Boolean(
    lead.leadStatus?.startsWith('CLOSED') ||
    (lead.paymentStatus === 'FULL_PAYMENT' && lead.leadStatus !== 'IN_PROGRESS')
  )
  const isExecutive = !isAdmin && userRole !== 'TL' && userRole !== 'ADMIN'
  const isSuperAdmin = isAdmin || userRole === 'ADMIN'
  const isReadOnly = isExecutive && isLeadClosed

  const isSalesTL = userRole === 'TL' && (
    updaterDepartment === 'SALES' || 
    updaterDepartment === 'TL' || 
    updaterDepartment === 'Sales Department' || 
    updaterDepartment === 'ADMIN' || 
    updaterDepartment === 'MASTER' ||
    !updaterDepartment
  )
  const canEditDetails = (isAdmin || userRole === 'ADMIN' || isSalesTL) && !isReadOnly
  
  // WhatsApp Template in Modal (Sales & Recovery Departments)
  const isSalesDept = updaterDepartment === 'SALES' || updaterDepartment === 'Sales Department' || updaterDepartment === 'RECOVERY' || isAdmin
  const [whatsappTemplates, setWhatsappTemplates] = useState<import('@prisma/client').WhatsAppTemplate[]>([])
  const [selectedTemplateName, setSelectedTemplateName] = useState(lead.whatsappTemplate || '')
  const [whatsappSentAt, setWhatsappSentAt] = useState<string | Date | null>(lead.whatsappSentAt || null)

  useEffect(() => {
    if (isSalesDept) {
      getWhatsAppTemplatesAction().then(res => {
        if (res.success && res.templates) {
          setWhatsappTemplates(res.templates)
        }
      }).catch(err => console.error(err))
    }
  }, [isSalesDept])

  const personalizeMessage = (templateText: string) => {
    if (!templateText) return ''
    return templateText
      .replace(/\{name\}/g, formData.name || lead.name || '')
      .replace(/\{mobile\}/g, formData.mobileNumber || lead.mobileNumber || '')
      .replace(/\{email\}/g, formData.email || lead.email || '')
      .replace(/\{webinarId\}/g, lead.webinarId || '')
      .replace(/\{state\}/g, formData.state || lead.state || '')
      .replace(/\{amount\}/g, lead.partPaymentAmount ? `₹${lead.partPaymentAmount}` : (lead.totalPayment ? `₹${lead.totalPayment}` : ''));
  }

  const activeTemplate = whatsappTemplates.find((t) => t.name === selectedTemplateName)
  const activeModalMessage = activeTemplate ? personalizeMessage(activeTemplate.message) : ''

  const handleSendWhatsAppModal = async () => {
    if (!activeTemplate) return;

    let phone = (lead.mobileNumber || '').replace(/\D/g, '');
    if (!phone) {
      toast.error(`Lead "${lead.name}" does not have a valid mobile number.`);
      return;
    }
    if (phone.length === 10) {
      phone = '91' + phone;
    }

    const finalMsg = activeModalMessage;
    const waUrl = `https://api.whatsapp.com/send?phone=${phone}&text=${encodeURIComponent(finalMsg)}`;

    window.open(waUrl, '_blank');

    try {
      const nowIso = new Date().toISOString();
      await updateLeadWhatsAppTemplateAction(lead.id, selectedTemplateName, true);
      setWhatsappSentAt(nowIso);
    } catch (e) {
      console.error(e);
    }
  }

  const [isSaving, setIsSaving] = useState(false)
  const [showConfirmClose, setShowConfirmClose] = useState(false)

  const isDirty = JSON.stringify(formData) !== JSON.stringify(initialFormData)

  const handleCloseRequest = useCallback(() => {
    if (isDirty) {
      setShowConfirmClose(true)
    } else {
      onClose()
    }
  },[isDirty,onClose])

  // Handle escape key
  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleCloseRequest();
    }
    window.addEventListener('keydown', handleEsc)
    return () => window.removeEventListener('keydown', handleEsc)
  }, [handleCloseRequest])

  const getUpsellAmount = (u: UpsellFormItem) =>
    u.paymentFor === 'COURSE'
      ? (Number(u.amount1) || 0) + (Number(u.amount2) || 0) + (Number(u.amount3) || 0)
      : (Number(u.amount) || 0)
  const partPaymentBase = Number(lead.partPaymentAmount) || 0
  const fullPaymentBase = Number(lead.fullPaymentAmount) || 0
  const prevOtherDeptAmount = updaterDepartment === 'RECOVERY' ? (Number(lead.salesAmount) || 0) : (updaterDepartment === 'SALES' ? (Number(lead.recoveryAmount) || 0) : 0)
  const courseSubtotal = partPaymentBase + fullPaymentBase + prevOtherDeptAmount + (Number(formData.amount1) || 0) + (Number(formData.amount2) || 0) + (Number(formData.amount3) || 0)
  const upsellSubtotal = upsells.reduce((sum, u) => sum + getUpsellAmount(u), 0)
  const totalAmount = courseSubtotal + upsellSubtotal

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target
    setFormData(prev => ({ ...prev, [name]: value }))
  }

  const getFullCourseAmount = (cType?: string | null) => (cType === 'ASTRO' ? 19500 : 15999)

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isReadOnly) {
      toast.error('Edit access is restricted for executives on closed or full payment leads.')
      return
    }

    if (canEditDetails) {
      if (!formData.name.trim()) {
        toast.error('Lead name is required.')
        return
      }
      if (!formData.mobileNumber.trim()) {
        toast.error('Mobile number is required.')
        return
      }
    }

    const primaryFullThreshold = getFullCourseAmount(formData.courseType)
    if (formData.manualAccessType === 'FULL' && courseSubtotal + (Number(formData.discount) || 0) < primaryFullThreshold) {
      setAccessPopupError('Amount is not match with full payment')
      return
    }
    const invalidUpsellFull = upsells.find(u =>
      u.paymentFor === 'COURSE' && u.manualAccessType === 'FULL' && getUpsellAmount(u) + (Number(u.discount) || 0) < getFullCourseAmount(u.courseType)
    )
    if (invalidUpsellFull) {
      setAccessPopupError('Amount is not match with full payment')
      return
    }

    setIsSaving(true)
    let savedLead: Awaited<ReturnType<typeof updateLeadCompleteAction>>
    
    try {
      const enteredAmounts = (Number(formData.amount1) || 0) + (Number(formData.amount2) || 0) + (Number(formData.amount3) || 0);
      const upsellAmounts = upsells.reduce((sum, u) => sum + getUpsellAmount(u), 0);
      const prevOtherDeptAmount = updaterDepartment === 'RECOVERY' ? (lead.salesAmount || 0) : (updaterDepartment === 'SALES' ? (lead.recoveryAmount || 0) : 0);
      const calculatedTotal = (lead.partPaymentAmount || 0) + (lead.fullPaymentAmount || 0) + prevOtherDeptAmount + enteredAmounts + upsellAmounts;

      const payload: Parameters<typeof updateLeadCompleteAction>[1] = {
        callStatus: formData.callStatus,
        nextFollowUpDate: formData.nextFollowUpDate ? new Date(formData.nextFollowUpDate) : null,
        remark1: formData.remark1,
        remark2: formData.remark2,
        amount1: formData.amount1 ? Number(formData.amount1) : null,
        amount2: formData.amount2 ? Number(formData.amount2) : null,
        amount3: formData.amount3 ? Number(formData.amount3) : null,
        discount: formData.discount ? Number(formData.discount) : null,
        courseType: formData.courseType,
        manualAccessType: formData.manualAccessType || null,
        upsells: upsells
          .filter(u => getUpsellAmount(u) > 0 || u.note.trim() !== '')
          .map(u => ({
            ...(u.id ? { id: u.id } : {}),
            paymentFor: u.paymentFor,
            courseType: u.paymentFor === 'COURSE' ? (u.courseType || 'ASTRO') : null,
            amount: getUpsellAmount(u),
            ...(u.paymentFor === 'COURSE' ? {
              amount1: u.amount1 ? Number(u.amount1) : null,
              amount2: u.amount2 ? Number(u.amount2) : null,
              amount3: u.amount3 ? Number(u.amount3) : null,
              discount: u.discount ? Number(u.discount) : null,
              manualAccessType: u.manualAccessType || null,
            } : {}),
            note: u.note.trim() || null
          })),
        totalPayment: calculatedTotal,
        updaterDepartment,
        leadStatus: formData.leadStatus,
        whatsappTemplate: selectedTemplateName || null
      }

      if (canEditDetails) {
        payload.name = formData.name.trim()
        payload.mobileNumber = formData.mobileNumber.trim()
        payload.email = formData.email.trim() || null
        payload.state = formData.state.trim() || null
      }

      savedLead = await updateLeadCompleteAction(lead.id, payload)
      
    } catch (err) {
      console.error(err)
      toast.error(actionErrorMessage(err, 'Failed to save changes.'))
      return
    } finally {
      setIsSaving(false)
    }
    try {
      onSaveSuccess(savedLead)
      toast.success('Changes saved')
    } catch (err) {
      console.error(err)
      toast.success('Changes saved')
    }
  }

  // --- STYLING (Compact & No-Scroll Focus) ---
  
  const inputStyle = {
    width: '100%',
    padding: '6px 10px',
    background: 'var(--card-bg)',
    border: '1px solid var(--card-border)',
    color: 'var(--text-primary)',
    borderRadius: '4px',
    fontSize: '0.85rem',
    height: '34px',
    outline: 'none',
    boxSizing: 'border-box' as const
  }

  const effectiveInputStyle = isReadOnly ? {
    ...inputStyle,
    opacity: 0.65,
    cursor: 'not-allowed',
    background: 'rgba(255, 255, 255, 0.03)'
  } : inputStyle

  const labelStyle = {
    display: 'block',
    fontSize: '0.75rem',
    color: 'var(--text-muted)',
    marginBottom: '4px',
    fontWeight: 500,
    textTransform: 'uppercase' as const,
    letterSpacing: '0.02em'
  }

  const readOnlyTextStyle = {
    fontSize: '0.9rem',
    color: 'var(--text-primary)',
    fontWeight: 500,
    lineHeight: '1.4'
  }

  const sectionStyle = {
    marginBottom: '16px',
    padding: '12px 16px',
    background: 'var(--table-hover)',
    border: '1px solid var(--card-border)',
    borderRadius: '8px'
  }

  const sectionTitleStyle = {
    fontSize: '0.75rem',
    fontWeight: 600,
    color: 'var(--primary)',
    marginBottom: '12px',
    paddingBottom: '4px',
    borderBottom: '1px solid var(--card-border)',
    textTransform: 'uppercase' as const,
    letterSpacing: '0.05em'
  }

  const grid2Col = {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '12px 16px',
    alignItems: 'start'
  }

  const grid3Col = {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, 1fr)',
    gap: '12px 16px',
    alignItems: 'start'
  }

  return (
    <div style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      background: 'rgba(0,0,0,0.75)',
      backdropFilter: 'blur(4px)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 9999,
      padding: '20px'
    }}>
      <div style={{
        background: 'var(--card-bg)',
        border: '1px solid var(--card-border)',
        borderRadius: '12px',
        width: '100%',
        maxWidth: '900px',
        maxHeight: '100%', // Prevent overflow beyond the 20px padding
        display: 'flex',
        flexDirection: 'column',
        boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
      }}>
        {/* Header */}
        <div style={{
          padding: '16px 20px',
          borderBottom: '1px solid var(--card-border)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          background: 'var(--card-bg)',
          borderTopLeftRadius: '12px',
          borderTopRightRadius: '12px'
        }}>
          <div>
            <h2 style={{ margin: '0 0 4px 0', color: 'var(--text-primary)', fontSize: '1.1rem' }}>{isReadOnly ? 'View Lead (Read-Only)' : 'View / Edit Lead'}</h2>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '0.85rem' }}>
              <span style={{ color: 'var(--text-muted)', fontFamily: 'monospace' }}>{lead.uniqueId}</span>
              <span style={{ color: 'var(--text-muted)' }}>•</span>
              <span style={{ color: 'var(--text-primary)' }}>{formData.name || lead.name}</span>
              {lead.leadStatus && (
                <>
                  <span style={{ color: 'var(--text-muted)' }}>•</span>
                  <span style={{ 
                    fontSize: '0.7rem', 
                    padding: '2px 6px', 
                    borderRadius: '8px',
                    background: lead.leadStatus?.startsWith('CLOSED') ? 'rgba(52, 211, 153, 0.15)' : 'rgba(96, 165, 250, 0.15)',
                    color: lead.leadStatus?.startsWith('CLOSED') ? '#34d399' : '#60a5fa'
                  }}>
                    {lead.leadStatus.replace(/_/g, ' ')}
                  </span>
                </>
              )}
              {isReadOnly && (
                <>
                  <span style={{ color: 'var(--text-muted)' }}>•</span>
                  <span style={{ 
                    fontSize: '0.7rem', 
                    padding: '2px 8px', 
                    borderRadius: '8px',
                    background: 'rgba(239, 68, 68, 0.15)',
                    color: '#ef4444',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px'
                  }}>
                    <Lock size={10} /> Locked (No Edit Access)
                  </span>
                </>
              )}
            </div>
          </div>
          <button 
            onClick={handleCloseRequest}
            style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '4px', fontSize: '1.2rem', lineHeight: 1 }}
          >
            ✕
          </button>
        </div>

        {/* Content Area - MinHeight 0 fixes flexbox overflow issues */}
        <div style={{ padding: '16px 20px', flex: 1, overflowY: 'auto', minHeight: 0 }}>
          <form id="editLeadForm" onSubmit={handleSave}>
            {isReadOnly && (
              <div style={{
                background: 'rgba(239, 68, 68, 0.08)',
                border: '1px solid rgba(239, 68, 68, 0.25)',
                color: '#fca5a5',
                padding: '10px 14px',
                borderRadius: '8px',
                fontSize: '0.85rem',
                fontWeight: 500,
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                marginBottom: '16px'
              }}>
                <AlertCircle size={16} style={{ color: '#ef4444', flexShrink: 0 }} />
                <span>Ye lead closed / full payment done hai. Executive ke liye is lead ka edit access restricted hai.</span>
              </div>
            )}
            
            {/* 1. LEAD & WEBINAR */}
            <div style={sectionStyle}>
              <div style={sectionTitleStyle}>
                1. LEAD & WEBINAR {canEditDetails && <span style={{ fontSize: '0.7rem', color: '#60a5fa', fontWeight: 'normal', textTransform: 'none' }}>(Editable for Admin & Sales TL)</span>}
              </div>
              <div style={{...grid2Col, marginBottom: '12px'}}>
                <div>
                  <label style={labelStyle}>Name {canEditDetails && <span style={{ color: '#ef4444' }}>*</span>}</label>
                  {canEditDetails ? (
                    <input
                      type="text"
                      name="name"
                      value={formData.name}
                      onChange={handleChange}
                      required
                      style={effectiveInputStyle}
                      placeholder="Enter name"
                    />
                  ) : (
                    <div style={readOnlyTextStyle}>{lead.name}</div>
                  )}
                </div>
                <div>
                  <label style={labelStyle}>Mobile {canEditDetails && <span style={{ color: '#ef4444' }}>*</span>}</label>
                  {canEditDetails ? (
                    <input
                      type="tel"
                      name="mobileNumber"
                      value={formData.mobileNumber}
                      onChange={handleChange}
                      required
                      style={effectiveInputStyle}
                      placeholder="Enter mobile number"
                    />
                  ) : (
                    <div style={readOnlyTextStyle}>{lead.mobileNumber}</div>
                  )}
                </div>
                <div>
                  <label style={labelStyle}>Email</label>
                  {canEditDetails ? (
                    <input
                      type="email"
                      name="email"
                      value={formData.email}
                      onChange={handleChange}
                      style={effectiveInputStyle}
                      placeholder="Enter email"
                    />
                  ) : (
                    <div style={readOnlyTextStyle}>{lead.email || '-'}</div>
                  )}
                </div>
                <div>
                  <label style={labelStyle}>State</label>
                  {canEditDetails ? (
                    <input
                      type="text"
                      name="state"
                      value={formData.state}
                      onChange={handleChange}
                      style={effectiveInputStyle}
                      placeholder="Enter state"
                    />
                  ) : (
                    <div style={readOnlyTextStyle}>{lead.state || '-'}</div>
                  )}
                </div>
              </div>
              <div>
                <label style={labelStyle}>Webinar ID</label>
                <div style={readOnlyTextStyle}>
                  {lead.webinarId ? `${lead.webinarId} — ${lead.webinarName || ''}` : '- No Webinar -'}
                </div>
              </div>
            </div>

            {/* 2. FOLLOW-UP & COMMUNICATION */}
            <div style={sectionStyle}>
              <div style={sectionTitleStyle}>2. FOLLOW-UP & COMMUNICATION</div>
              <div style={{...grid2Col, marginBottom: '12px'}}>
                <div>
                  <label style={labelStyle}>Call Status</label>
                  <select name="callStatus" value={formData.callStatus} onChange={handleChange} disabled={isReadOnly} style={effectiveInputStyle}>
                    {dropdowns['Call Status'] && dropdowns['Call Status'].length > 0 ? (
                      dropdowns['Call Status'].map(status => (
                        <option key={status} value={status}>{status}</option>
                      ))
                    ) : (
                      <>
                        <option value="UNTOUCHED">Untouched</option>
                        <option value="CALL_CONNECTED">Call Connected</option>
                        <option value="CALL_NOT_CONNECTED">Call Not Connected</option>
                      </>
                    )}
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>Next Follow Up</label>
                  <input type="datetime-local" name="nextFollowUpDate" value={formData.nextFollowUpDate} onChange={handleChange} disabled={isReadOnly} style={{ ...effectiveInputStyle, colorScheme: 'dark' }} />
                </div>
              </div>
              
              <div style={grid2Col}>
                <div>
                  <label style={labelStyle}>Remark 1</label>
                  <textarea name="remark1" value={formData.remark1} onChange={handleChange} disabled={isReadOnly} style={{ ...effectiveInputStyle, height: '50px', minHeight: '50px', resize: 'vertical' }} placeholder="Enter remark..." />
                </div>
                <div>
                  <label style={labelStyle}>Remark 2</label>
                  <textarea name="remark2" value={formData.remark2} onChange={handleChange} disabled={isReadOnly} style={{ ...effectiveInputStyle, height: '50px', minHeight: '50px', resize: 'vertical' }} placeholder="Enter remark..." />
                </div>
              </div>

              {/* WhatsApp Message Template in Modal (Sales & Recovery Departments) */}
              {isSalesDept && (
                <div style={{ marginTop: '14px', paddingTop: '14px', borderTop: '1px solid rgba(255, 255, 255, 0.06)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <label style={{ ...labelStyle, display: 'flex', alignItems: 'center', gap: '6px', color: '#4ade80' }}>
                      <MessageSquare size={14} /> WhatsApp Template
                    </label>
                    {whatsappSentAt && (
                      <span style={{ fontSize: '0.75rem', color: 'var(--success)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <Check size={12} /> Last Sent: {new Date(whatsappSentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                    <select
                      value={selectedTemplateName}
                      onChange={(e) => setSelectedTemplateName(e.target.value)}
                      disabled={isReadOnly}
                      style={{ ...effectiveInputStyle, flex: 1 }}
                    >
                      <option value="">-- Select WhatsApp Template --</option>
                      {whatsappTemplates.map(t => (
                        <option key={t.id} value={t.name}>{t.name}</option>
                      ))}
                    </select>

                    {selectedTemplateName && (
                      <button
                        type="button"
                        onClick={handleSendWhatsAppModal}
                        disabled={isReadOnly}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          background: isReadOnly ? 'rgba(34, 197, 94, 0.4)' : '#22c55e',
                          color: 'var(--text-primary)',
                          border: 'none',
                          padding: '7px 16px',
                          borderRadius: '6px',
                          fontSize: '0.85rem',
                          fontWeight: 600,
                          cursor: isReadOnly ? 'not-allowed' : 'pointer',
                          whiteSpace: 'nowrap',
                          boxShadow: isReadOnly ? 'none' : '0 4px 12px rgba(34, 197, 94, 0.3)'
                        }}
                      >
                        <Send size={14} /> Send WhatsApp
                      </button>
                    )}
                  </div>

                  {selectedTemplateName && activeModalMessage && (
                    <div style={{ marginTop: '10px', padding: '10px 12px', background: 'rgba(34, 197, 94, 0.05)', border: '1px solid rgba(34, 197, 94, 0.2)', borderRadius: '6px', fontSize: '0.82rem', color: 'var(--text-primary)', whiteSpace: 'pre-wrap', lineHeight: '1.4' }}>
                      <div style={{ fontSize: '0.72rem', color: '#4ade80', fontWeight: 700, marginBottom: '4px' }}>
                        Message Preview:
                      </div>
                      {activeModalMessage}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 3. PAYMENT & ASSIGNMENT */}
            <div style={sectionStyle}>
              <div style={sectionTitleStyle}>3. PAYMENT & ASSIGNMENT</div>

              {/* 1st Priority: Course */}
              <div style={{
                padding: '12px',
                borderRadius: '8px',
                border: '1px solid rgba(59, 130, 246, 0.25)',
                background: 'rgba(59, 130, 246, 0.04)',
                marginBottom: '12px'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#60a5fa', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                      1st Priority: Course
                    </span>
                    {partPaymentBase > 0 && (
                      <span style={{
                        fontSize: '0.72rem',
                        fontWeight: 600,
                        color: '#fbbf24',
                        background: 'rgba(245, 158, 11, 0.14)',
                        border: '1px solid rgba(245, 158, 11, 0.35)',
                        padding: '2px 8px',
                        borderRadius: '6px'
                      }}>
                        Part Payment: ₹{partPaymentBase.toLocaleString('en-IN')}
                      </span>
                    )}
                    {prevOtherDeptAmount > 0 && (
                      <span style={{
                        fontSize: '0.72rem',
                        fontWeight: 600,
                        color: '#34d399',
                        background: 'rgba(16, 185, 129, 0.14)',
                        border: '1px solid rgba(16, 185, 129, 0.35)',
                        padding: '2px 8px',
                        borderRadius: '6px'
                      }}>
                        {updaterDepartment === 'RECOVERY' ? 'Sales Paid' : 'Recovery Paid'}: ₹{prevOtherDeptAmount.toLocaleString('en-IN')}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <label style={{ ...labelStyle, marginBottom: 0 }}>Course Type</label>
                    <select
                      name="courseType"
                      value={formData.courseType}
                      onChange={handleChange}
                      disabled={isReadOnly}
                      style={{ ...effectiveInputStyle, width: 'auto', minWidth: '120px' }}
                    >
                      <option value="ASTRO">Astro</option>
                      <option value="VASTU">Vastu</option>
                    </select>
                  </div>
                </div>

                <div style={grid3Col}>
                  {([
                    { name: 'amount1', label: 'Amount 1 (₹)', savedVal: lead.amount1, savedDate: lead.amount1Date, savedByName: lead.amount1ByName },
                    { name: 'amount2', label: 'Amount 2 (₹)', savedVal: lead.amount2, savedDate: lead.amount2Date, savedByName: lead.amount2ByName },
                    { name: 'amount3', label: 'Amount 3 (₹)', savedVal: lead.amount3, savedDate: lead.amount3Date, savedByName: lead.amount3ByName },
                  ] as const).map(slot => {
                    const hasSaved = (Number(slot.savedVal) || 0) > 0
                    const isSlotLocked = isReadOnly || (hasSaved && !isSuperAdmin)
                    const dateLabel = slot.savedDate
                      ? new Date(slot.savedDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
                      : null
                    return (
                      <div key={slot.name}>
                        <div style={{ marginBottom: '4px' }}>
                          <label style={{ ...labelStyle, marginBottom: 0, display: 'flex', alignItems: 'center', gap: '4px' }}>
                            {slot.label}
                            {hasSaved && <Lock size={11} color="#f59e0b" />}
                          </label>
                          {(dateLabel || slot.savedByName) && (
                            <div style={{ fontSize: '0.68rem', color: '#94a3b8', fontWeight: 500, marginTop: '2px' }}>
                              {dateLabel}{slot.savedByName ? ` (${slot.savedByName})` : ''}
                            </div>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                          <input
                            type="number"
                            name={slot.name}
                            value={formData[slot.name]}
                            onChange={handleChange}
                            disabled={isSlotLocked}
                            title={hasSaved && !isSuperAdmin ? 'Locked — only Admin can edit or delete' : undefined}
                            style={isSlotLocked ? {
                              ...inputStyle,
                              opacity: 0.65,
                              cursor: 'not-allowed',
                              background: 'rgba(255, 255, 255, 0.03)'
                            } : inputStyle}
                            placeholder="0"
                          />
                          {hasSaved && isSuperAdmin && !isReadOnly && (
                            <button
                              type="button"
                              onClick={() => setFormData(prev => ({ ...prev, [slot.name]: '' }))}
                              title={`Delete ${slot.label}`}
                              style={{
                                padding: '6px',
                                borderRadius: '4px',
                                border: '1px solid rgba(239, 68, 68, 0.3)',
                                background: 'rgba(239, 68, 68, 0.1)',
                                color: '#f87171',
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0
                              }}
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                  <div>
                    <label style={labelStyle}>Discount (₹)</label>
                    <input type="number" name="discount" value={formData.discount} onChange={handleChange} disabled={isReadOnly} style={effectiveInputStyle} placeholder="0" />
                  </div>
                  <div>
                    <label style={labelStyle}>Course Subtotal</label>
                    <div style={{ ...readOnlyTextStyle, fontSize: '0.95rem', fontWeight: 600, color: '#60a5fa', paddingTop: '6px' }}>₹{courseSubtotal}</div>
                  </div>
                  <div>
                    <label style={labelStyle}>Send for Access (Manual)</label>
                    <select
                      name="manualAccessType"
                      value={formData.manualAccessType}
                      disabled={isReadOnly}
                      onChange={(e) => {
                        const val = e.target.value
                        if (val === 'FULL' && courseSubtotal + (Number(formData.discount) || 0) < getFullCourseAmount(formData.courseType)) {
                          setAccessPopupError('Amount is not match with full payment')
                          return
                        }
                        setFormData(prev => ({ ...prev, manualAccessType: val }))
                      }}
                      style={effectiveInputStyle}
                    >
                      <option value="">-- Select --</option>
                      <option value="HALF">For Half Access</option>
                      <option value="FULL">For Full Access</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Upsell Payments */}
              <div style={{
                padding: '12px',
                borderRadius: '8px',
                border: '1px solid var(--card-border)',
                background: 'rgba(255, 255, 255, 0.02)',
                marginBottom: '12px'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: upsells.length > 0 ? '10px' : '0' }}>
                  <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-secondary)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                    Upsell Payments {upsells.length > 0 ? `(${upsells.length})` : ''}
                  </span>
                  {!isReadOnly && (
                    <button
                      type="button"
                      onClick={() => setUpsells(prev => [...prev, { paymentFor: 'CONSULTANCY', courseType: 'ASTRO', amount: '', amount1: '', amount2: '', amount3: '', discount: '', manualAccessType: '', note: '' }])}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '5px 12px',
                        borderRadius: '6px',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        background: 'rgba(16, 185, 129, 0.15)',
                        border: '1px solid rgba(16, 185, 129, 0.35)',
                        color: '#34d399',
                        cursor: 'pointer'
                      }}
                    >
                      <Plus size={14} /> Upsell
                    </button>
                  )}
                </div>

                {upsells.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {upsells.map((u, idx) => {
                      const hasSavedUpsellInstallment = (Number(u.savedAmount1) || 0) > 0 || (Number(u.savedAmount2) || 0) > 0 || (Number(u.savedAmount3) || 0) > 0
                      const canRemoveUpsell = !isReadOnly && (!hasSavedUpsellInstallment || isSuperAdmin)
                      return (
                        <div key={idx} style={{
                          padding: '10px',
                          borderRadius: '8px',
                          background: 'var(--card-bg)',
                          border: '1px solid var(--card-border)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '10px'
                        }}>
                          <div style={{
                            display: 'grid',
                            gridTemplateColumns: u.paymentFor === 'COURSE' ? '1.2fr 1fr 1.6fr auto' : '1.4fr 1fr 1.8fr auto',
                            gap: '8px',
                            alignItems: 'end'
                          }}>
                            <div>
                              <label style={labelStyle}>Payment For</label>
                              <select
                                value={u.paymentFor}
                                disabled={isReadOnly || (hasSavedUpsellInstallment && !isSuperAdmin)}
                                onChange={(e) => {
                                  const val = e.target.value as UpsellFormItem['paymentFor']
                                  setUpsells(prev => prev.map((item, i) => i === idx ? { ...item, paymentFor: val, courseType: val === 'COURSE' ? (item.courseType || 'ASTRO') : '' } : item))
                                }}
                                style={effectiveInputStyle}
                              >
                                <option value="COURSE">Course</option>
                                <option value="CONSULTANCY">Consultancy</option>
                                <option value="MALYAM_PRODUCT">Malyam Product</option>
                                <option value="VASTU_REPORT">Vastu Report</option>
                              </select>
                            </div>

                            {u.paymentFor === 'COURSE' ? (
                              <div>
                                <label style={labelStyle}>Course Type</label>
                                <select
                                  value={u.courseType || 'ASTRO'}
                                  disabled={isReadOnly}
                                  onChange={(e) => {
                                    const val = e.target.value as 'ASTRO' | 'VASTU'
                                    setUpsells(prev => prev.map((item, i) => i === idx ? { ...item, courseType: val } : item))
                                  }}
                                  style={effectiveInputStyle}
                                >
                                  <option value="ASTRO">Astro</option>
                                  <option value="VASTU">Vastu</option>
                                </select>
                              </div>
                            ) : (
                              <div>
                                <label style={labelStyle}>Amount (₹)</label>
                                <input
                                  type="number"
                                  min="0"
                                  value={u.amount}
                                  disabled={isReadOnly}
                                  onChange={(e) => setUpsells(prev => prev.map((item, i) => i === idx ? { ...item, amount: e.target.value } : item))}
                                  style={effectiveInputStyle}
                                  placeholder="0"
                                />
                              </div>
                            )}

                            <div>
                              <label style={labelStyle}>Note</label>
                              <input
                                type="text"
                                value={u.note}
                                disabled={isReadOnly}
                                onChange={(e) => setUpsells(prev => prev.map((item, i) => i === idx ? { ...item, note: e.target.value } : item))}
                                style={effectiveInputStyle}
                                placeholder="Optional note..."
                              />
                            </div>

                            {canRemoveUpsell && (
                              <button
                                type="button"
                                onClick={() => setUpsells(prev => prev.filter((_, i) => i !== idx))}
                                title="Remove Upsell"
                                style={{
                                  padding: '7px',
                                  borderRadius: '6px',
                                  border: '1px solid rgba(239, 68, 68, 0.3)',
                                  background: 'rgba(239, 68, 68, 0.1)',
                                  color: '#f87171',
                                  cursor: 'pointer',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center'
                                }}
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </div>

                          {u.paymentFor === 'COURSE' && (
                            <div style={grid3Col}>
                              {([
                                { key: 'amount1', label: 'Amount 1 (₹)', savedVal: u.savedAmount1, savedDate: u.amount1Date, savedByName: u.amount1ByName },
                                { key: 'amount2', label: 'Amount 2 (₹)', savedVal: u.savedAmount2, savedDate: u.amount2Date, savedByName: u.amount2ByName },
                                { key: 'amount3', label: 'Amount 3 (₹)', savedVal: u.savedAmount3, savedDate: u.amount3Date, savedByName: u.amount3ByName },
                              ] as const).map(slot => {
                                const hasSaved = (Number(slot.savedVal) || 0) > 0
                                const isSlotLocked = isReadOnly || (hasSaved && !isSuperAdmin)
                                const dateLabel = slot.savedDate
                                  ? new Date(slot.savedDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
                                  : null
                                return (
                                  <div key={slot.key}>
                                    <div style={{ marginBottom: '4px' }}>
                                      <label style={{ ...labelStyle, marginBottom: 0, display: 'flex', alignItems: 'center', gap: '4px' }}>
                                        {slot.label}
                                        {hasSaved && <Lock size={11} color="#f59e0b" />}
                                      </label>
                                      {(dateLabel || slot.savedByName) && (
                                        <div style={{ fontSize: '0.68rem', color: '#94a3b8', fontWeight: 500, marginTop: '2px' }}>
                                          {dateLabel}{slot.savedByName ? ` (${slot.savedByName})` : ''}
                                        </div>
                                      )}
                                    </div>
                                    <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                                      <input
                                        type="number"
                                        min="0"
                                        value={u[slot.key]}
                                        disabled={isSlotLocked}
                                        onChange={(e) => setUpsells(prev => prev.map((item, i) => i === idx ? { ...item, [slot.key]: e.target.value } : item))}
                                        title={hasSaved && !isSuperAdmin ? 'Locked — only Admin can edit or delete' : undefined}
                                        style={isSlotLocked ? {
                                          ...inputStyle,
                                          opacity: 0.65,
                                          cursor: 'not-allowed',
                                          background: 'rgba(255, 255, 255, 0.03)'
                                        } : inputStyle}
                                        placeholder="0"
                                      />
                                      {hasSaved && isSuperAdmin && !isReadOnly && (
                                        <button
                                          type="button"
                                          onClick={() => setUpsells(prev => prev.map((item, i) => i === idx ? { ...item, [slot.key]: '' } : item))}
                                          title={`Delete ${slot.label}`}
                                          style={{
                                            padding: '6px',
                                            borderRadius: '4px',
                                            border: '1px solid rgba(239, 68, 68, 0.3)',
                                            background: 'rgba(239, 68, 68, 0.1)',
                                            color: '#f87171',
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            flexShrink: 0
                                          }}
                                        >
                                          <Trash2 size={13} />
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                )
                              })}
                              <div>
                                <label style={labelStyle}>Discount (₹)</label>
                                <input
                                  type="number"
                                  min="0"
                                  value={u.discount}
                                  disabled={isReadOnly}
                                  onChange={(e) => setUpsells(prev => prev.map((item, i) => i === idx ? { ...item, discount: e.target.value } : item))}
                                  style={effectiveInputStyle}
                                  placeholder="0"
                                />
                              </div>
                              <div>
                                <label style={labelStyle}>Course Subtotal</label>
                                <div style={{ ...readOnlyTextStyle, fontSize: '0.95rem', fontWeight: 600, color: '#60a5fa', paddingTop: '6px' }}>
                                  ₹{getUpsellAmount(u)}
                                </div>
                              </div>
                              <div>
                                <label style={labelStyle}>Send for Access (Manual)</label>
                                <select
                                  value={u.manualAccessType}
                                  disabled={isReadOnly}
                                  onChange={(e) => {
                                    const val = e.target.value
                                    if (val === 'FULL' && getUpsellAmount(u) + (Number(u.discount) || 0) < getFullCourseAmount(u.courseType)) {
                                      setAccessPopupError('Amount is not match with full payment')
                                      return
                                    }
                                    setUpsells(prev => prev.map((item, i) => i === idx ? { ...item, manualAccessType: val } : item))
                                  }}
                                  style={effectiveInputStyle}
                                >
                                  <option value="">-- Select --</option>
                                  <option value="HALF">For Half Access</option>
                                  <option value="FULL">For Full Access</option>
                                </select>
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Summary & Lead Status */}
              <div style={grid3Col}>
                <div>
                  <label style={labelStyle}>Upsell Subtotal</label>
                  <div style={{ ...readOnlyTextStyle, fontSize: '0.95rem', fontWeight: 600, color: '#34d399', paddingTop: '6px' }}>₹{upsellSubtotal}</div>
                </div>
                <div>
                  <label style={labelStyle}>Total Amount</label>
                  <div style={{ ...readOnlyTextStyle, fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)', paddingTop: '4px' }}>₹{totalAmount}</div>
                </div>
                <div>
                  <label style={labelStyle}>Lead Status</label>
                  <select name="leadStatus" value={formData.leadStatus} onChange={handleChange} disabled={isReadOnly} style={effectiveInputStyle}>
                    {dropdowns['Lead Status'] && dropdowns['Lead Status'].length > 0 ? (
                      dropdowns['Lead Status'].map(status => (
                        <option key={status} value={status}>{status}</option>
                      ))
                    ) : (
                      <>
                        <option value="IN_PROGRESS">In Progress</option>
                        <option value="CLOSED">Closed</option>
                        <option value="CLOSED_FULL_PAYMENT">Full Payment Done (Close)</option>
                      </>
                    )}
                  </select>
                </div>
              </div>
            </div>

          </form>
        </div>

        {/* Footer */}
        <div style={{
          padding: '16px 24px',
          borderTop: '1px solid rgba(255,255,255,0.05)',
          display: 'flex',
          justifyContent: 'flex-end',
          gap: '12px',
          background: 'var(--card-bg)',
          borderBottomLeftRadius: '12px',
          borderBottomRightRadius: '12px',
          height: '68px',
          alignItems: 'center',
          flexShrink: 0
        }}>
          <button 
            type="button" 
            onClick={handleCloseRequest}
            style={{ 
              background: 'var(--table-hover)', 
              color: 'var(--text-secondary)', 
              padding: '0 20px', 
              height: '40px',
              borderRadius: '6px',
              border: '1px solid var(--card-border)',
              fontWeight: 500,
              cursor: 'pointer',
              transition: 'all 0.2s'
            }}
            onMouseOver={e => e.currentTarget.style.background = 'rgba(255,255,255,0.1)'}
            onMouseOut={e => e.currentTarget.style.background = 'rgba(255,255,255,0.05)'}
            disabled={isSaving}
          >
            {isReadOnly ? 'Close' : 'Cancel'}
          </button>
          {!isReadOnly && (
            <button 
              type="submit" 
              form="editLeadForm"
              className="btn btn-primary"
              style={{ 
                padding: '0 24px', 
                height: '40px', 
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: '8px'
              }}
              disabled={isSaving}
            >
              {isSaving ? 'Saving...' : (
                <>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="20 6 9 17 4 12"></polyline>
                  </svg>
                  Save Changes
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Confirmation Dialog Overlay */}
      {showConfirmClose && (
        <div style={{
          position: 'absolute',
          top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.85)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 10000,
          borderRadius: '12px'
        }}>
          <div style={{
            background: 'var(--table-header-bg)',
            border: '1px solid var(--card-border)',
            padding: '24px',
            borderRadius: '12px',
            maxWidth: '400px',
            textAlign: 'center',
            boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.5)'
          }}>
            <h3 style={{ color: 'var(--text-primary)', marginTop: 0, marginBottom: '12px' }}>Unsaved Changes</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.95rem', marginBottom: '24px', lineHeight: 1.5 }}>
              You have unsaved changes. Discard them?
            </p>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
              <button 
                onClick={() => setShowConfirmClose(false)}
                style={{ 
                  background: 'var(--table-hover)', 
                  border: '1px solid var(--card-border)', 
                  color: 'var(--text-secondary)', 
                  padding: '8px 16px', 
                  borderRadius: '6px', 
                  cursor: 'pointer',
                  fontWeight: 500
                }}
              >
                Keep Editing
              </button>
              <button 
                onClick={onClose}
                style={{ 
                  background: 'rgba(239, 68, 68, 0.15)', 
                  border: '1px solid rgba(239, 68, 68, 0.3)', 
                  color: 'var(--danger)', 
                  padding: '8px 16px', 
                  borderRadius: '6px', 
                  cursor: 'pointer',
                  fontWeight: 600
                }}
              >
                Discard Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {accessPopupError && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(3px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          zIndex: 1200, padding: '16px'
        }}>
          <div className="glass-panel" style={{ width: '100%', maxWidth: '400px', border: '1px solid rgba(239, 68, 68, 0.4)', textAlign: 'center', padding: '24px' }}>
            <h3 style={{ color: '#f87171', fontSize: '1.1rem', fontWeight: 600, margin: '0 0 10px 0' }}>Amount Mismatch</h3>
            <p style={{ color: 'var(--text-primary)', fontSize: '0.95rem', fontWeight: 500, margin: '0 0 8px 0' }}>
              {accessPopupError}
            </p>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.82rem', margin: '0 0 20px 0', lineHeight: 1.45 }}>
              Full access requires Course Subtotal + Discount to be at least ₹15,999 for Vastu or ₹19,500 for Astro.
            </p>
            <button
              type="button"
              onClick={() => setAccessPopupError(null)}
              style={{
                background: '#3b82f6',
                color: '#fff',
                border: 'none',
                padding: '8px 24px',
                borderRadius: '6px',
                fontSize: '0.9rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              OK
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
