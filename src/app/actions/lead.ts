'use server'
import { requireUser,requireSales,requireLeadAccess,requireTechnicalLeadAccess } from '@/lib/auth'
import { getSessionCookie } from '@/lib/auth'


import { revalidatePath } from 'next/cache'
import { cookies } from 'next/headers'
import Papa from 'papaparse'
import { calculateLeadStatus } from '@/utils/leadStatus'
import { prisma,withLeadTransaction } from '@/lib/prisma'
import { createHash } from 'node:crypto'
import { refreshPendingCalls } from '@/lib/smartflo'
import { nextLeadId } from '@/lib/ids'


async function generateNextPartPaymentId() {
  let nextNum = 1;
  const lastLead = await prisma.lead.findFirst({
    where: { partPaymentId: { startsWith: 'PR-' } },
    orderBy: { partPaymentId: 'desc' }
  });
  if (lastLead && lastLead.partPaymentId) {
    const parts = lastLead.partPaymentId.split('-');
    if (parts.length === 2) {
      const num = parseInt(parts[1], 10);
      if (!isNaN(num)) {
        nextNum = num + 1;
      }
    }
  }
  return `PR-${nextNum.toString().padStart(5, '0')}`;
}

async function generateNextFullPaymentId() {
  let nextNum = 1;
  const lastLead = await prisma.lead.findFirst({
    where: { fullPaymentId: { startsWith: 'FP-' } },
    orderBy: { fullPaymentId: 'desc' }
  });
  if (lastLead && lastLead.fullPaymentId) {
    const parts = lastLead.fullPaymentId.split('-');
    if (parts.length === 2) {
      const num = parseInt(parts[1], 10);
      if (!isNaN(num)) {
        nextNum = num + 1;
      }
    }
  }
  return `FP-${nextNum.toString().padStart(5, '0')}`;
}

export async function logAuditChanges(leadId: string, changes: { field: string, oldVal: string, newVal: string }[]) {
  await requireLeadAccess(leadId);

  if (changes.length === 0) return;
  await cookies();
  const session = (await getSessionCookie())?.value
  if (!session) return;
  
  try {
    const user = JSON.parse(session)
    await prisma.auditHistory.createMany({
      data: changes.map(c => ({
        leadId,
        userName: user.name,
        userRole: user.role,
        field: c.field,
        oldValue: c.oldVal,
        newValue: c.newVal
      }))
    })
  } catch (e) {
    console.error('Failed to log audit changes:', e)
    throw e
  }
}

export async function getLeadHistoryAction(leadId: string) {
  await requireLeadAccess(leadId);

  return await prisma.auditHistory.findMany({
    where: { leadId },
    orderBy: { createdAt: 'desc' }
  })
}

export async function getCallLogsAction(leadId: string) {
  await requireLeadAccess(leadId);

  try {
    const readLogs = () => prisma.callRecord.findMany({
      where: { leadId },
      include: {
        user: { select: { name: true, role: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    const logs = await readLogs()
    return await refreshPendingCalls(logs) ? await readLogs() : logs;
  } catch {
    return [];
  }
}

export async function getAllHistoryAction() {
  const actor = await requireUser();

  const history = await prisma.auditHistory.findMany({
    where: actor.role === 'ADMIN' ? {} : { userName: actor.name },
    orderBy: { createdAt: 'desc' },
    include: { lead: { select: { uniqueId: true, name: true, webinarId: true, webinarName: true } } }
  })
  
  const users = await prisma.user.findMany({ select: { name: true, mainDepartment: true } })
  const userTeamMap = new Map(users.map((u) => [u.name, u.mainDepartment]))
  
  return history.map((h) => ({
    ...h,
    userTeam: userTeamMap.get(h.userName) || 'Unknown'
  }))
}


function shouldResetAccessStatus(
  existing: { accessStatus: string; accessType: string | null; totalPayment: number },
  newTotal: number,
  upsellQualifiedAdded = false
): boolean {
  if (existing.accessStatus !== 'Done') return false;
  if (upsellQualifiedAdded) return true;
  return newTotal > (existing.totalPayment || 0) && existing.accessType !== 'Full';
}

function calculateLeadLogStatus(recoveryAssignedAt: Date | null): string {
  if (!recoveryAssignedAt) return "Fresh Log";
  
  const now = new Date();
  const diffTime = Math.abs(now.getTime() - recoveryAssignedAt.getTime());
  const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
  
  if (diffDays <= 21) {
    return "Fresh Log";
  } else if (diffDays <= 81) {
    return "New Log";
  } else {
    return "Old Log";
  }
}

export async function updateLeadAction(formData: FormData) {
  return withLeadTransaction(async () => {

  const id = formData.get('id') as string
  const actor = await requireLeadAccess(id);
  const existingLead = await prisma.lead.findUnique({ where: { id } })
  if (!existingLead) throw new Error('Lead not found')
  if (actor.role === 'EXEC') {
    const isClosedOrFull = existingLead.leadStatus?.startsWith('CLOSED') || (existingLead.paymentStatus === 'FULL_PAYMENT' && existingLead.leadStatus !== 'IN_PROGRESS')
    if (isClosedOrFull) {
      throw new Error('Edit access is restricted for executives on closed or full payment leads')
    }
  }

  const name = formData.get('name') as string
  const webinarName = formData.get('webinarName') as string || null
  const webinarId = formData.get('webinarId') as string || null
  const email = formData.get('email') as string || null
  const state = formData.get('state') as string || null
  const mobileNumber = formData.get('mobileNumber') as string

  // Only Admin and Sales TL can edit basic lead details (name, mobile, email, state)
  const isEditingDetails = (name && name !== existingLead.name) || (mobileNumber && mobileNumber !== existingLead.mobileNumber) || (email !== existingLead.email) || (state !== existingLead.state);
  if (isEditingDetails) {
    const isSalesTL = (actor.role === 'TL' || actor.role === 'MANAGER') && (actor.department === 'SALES' || actor.mainDepartment === 'Sales Department');
    const isAdmin = actor.role === 'ADMIN';
    if (!isAdmin && !isSalesTL) {
      throw new Error('Only Admin and Sales TL can edit lead details');
    }
  }
  const partPaymentAmount = Number(formData.get('partPaymentAmount') || 0)
  const fullPaymentAmount = Number(formData.get('fullPaymentAmount') || 0)
  const totalPayment = Number(formData.get('totalPayment') || 0)
  
  let paymentStatus = 'NO_PAYMENT'
  if (fullPaymentAmount > 0) {
    paymentStatus = 'FULL_PAYMENT'
  } else if (partPaymentAmount > 0) {
    paymentStatus = 'PART_PAYMENT'
  }
  if ([partPaymentAmount, fullPaymentAmount, totalPayment].some(n => !Number.isFinite(n) || n < 0)) throw new Error('Invalid amount')
  const salesAmountStr = formData.get('salesAmount')
  const recoveryAmountStr = formData.get('recoveryAmount')
  const salesAmount = salesAmountStr ? parseFloat(salesAmountStr as string) : null
  const recoveryAmount = recoveryAmountStr ? parseFloat(recoveryAmountStr as string) : null
  const whatsappJoined = formData.get('whatsappJoined') === 'on'
  const customData = formData.get('customData') as string || "{}"
  
  let frozenLeadLogStatus = existingLead?.frozenLeadLogStatus || null;
  if (!frozenLeadLogStatus && (paymentStatus === 'FULL_PAYMENT' || totalPayment >= 15999)) {
    frozenLeadLogStatus = calculateLeadLogStatus(existingLead?.recoveryAssignedAt || null);
  }
  let partPaymentId = existingLead?.partPaymentId;
  if (paymentStatus === 'PART_PAYMENT' && !partPaymentId) {
    partPaymentId = await generateNextPartPaymentId();
  }
  let fullPaymentId = existingLead?.fullPaymentId;
  if (paymentStatus === 'FULL_PAYMENT' && !fullPaymentId) {
    fullPaymentId = await generateNextFullPaymentId();
  }

  await prisma.lead.update({
    where: { id },
    data: {
      name,
      webinarName,
      webinarId,
      email,
      state,
      mobileNumber,
      paymentStatus,
      totalPayment,
      partPaymentAmount,
      fullPaymentAmount,
      salesAmount,
      recoveryAmount,
      whatsappJoined,
      partPaymentId,
      fullPaymentId,
      frozenLeadLogStatus,
      customData
    }
  })

  revalidatePath('/')
  revalidatePath('/sales')
  revalidatePath('/recovery')
  revalidatePath('/technical/tech')
  revalidatePath('/technical/access')
  revalidatePath('/technical/welcome')

  });
}

export async function updateSimpleLeadAction(data: {
  id: string
  name: string
  mobileNumber: string
  email?: string | null
  state?: string | null
  amount: number
  paymentDate?: string | Date | null
  webinarId?: string | null
  customData?: string
}) {
  return withLeadTransaction(async () => {
    const actor = await requireLeadAccess(data.id, false);
    const existingLead = await prisma.lead.findUnique({
      where: { id: data.id }
    });
    if (!existingLead) throw new Error('Lead not found');

    const isSalesTL = (actor.role === 'TL' || actor.role === 'MANAGER') && (actor.department === 'SALES' || actor.mainDepartment === 'Sales Department');
    const isAdmin = actor.role === 'ADMIN';
    if (!isAdmin && !isSalesTL) {
      throw new Error('Only Admin and Sales TL can edit lead details');
    }

    if (!data.name || !data.name.trim()) throw new Error('Lead name is required');
    if (!data.mobileNumber || !data.mobileNumber.trim()) throw new Error('Mobile number is required');
    if (data.amount === undefined || data.amount === null || !Number.isFinite(Number(data.amount)) || Number(data.amount) < 0) {
      throw new Error('Valid amount is required');
    }

    const numAmount = Number(data.amount);
    const cleanName = data.name.trim();
    const cleanMobile = data.mobileNumber.trim();
    const cleanEmail = data.email ? data.email.trim() : null;
    const cleanState = data.state ? data.state.trim() : null;
    const cleanWebinar = data.webinarId ? data.webinarId.trim() : null;
    const parsedPaymentDate = data.paymentDate ? new Date(data.paymentDate) : null;

    const dataToUpdate: import('@prisma/client').Prisma.LeadUpdateInput = {
      name: cleanName,
      mobileNumber: cleanMobile,
      email: cleanEmail,
      state: cleanState,
      ...(data.customData !== undefined ? { customData: data.customData } : {})
    };

    if (existingLead.paymentStatus === 'PART_PAYMENT') {
      dataToUpdate.partPaymentAmount = numAmount;
      const oldPartPay = existingLead.partPaymentAmount || 0;
      const salesAdded = Math.max(0, existingLead.totalPayment - oldPartPay);
      dataToUpdate.totalPayment = numAmount + salesAdded;
    } else if (existingLead.paymentStatus === 'FULL_PAYMENT') {
      dataToUpdate.fullPaymentAmount = numAmount;
      dataToUpdate.totalPayment = numAmount;
    } else {
      dataToUpdate.totalPayment = numAmount;
    }

    if (data.paymentDate !== undefined) {
      dataToUpdate.paymentDate = parsedPaymentDate;
    }

    if (data.webinarId !== undefined) {
      if (cleanWebinar) {
        const webinarRecord = await prisma.webinarMaster.findUnique({ where: { id: cleanWebinar } });
        if (webinarRecord) {
          dataToUpdate.webinar = { connect: { id: cleanWebinar } };
          dataToUpdate.webinarName = null;
        } else {
          dataToUpdate.webinar = { disconnect: true };
          dataToUpdate.webinarName = cleanWebinar;
        }
      } else {
        dataToUpdate.webinar = { disconnect: true };
        dataToUpdate.webinarName = null;
      }
    }

    // Log audit changes
    const changes: { field: string; oldVal: string; newVal: string }[] = [];
    if (existingLead.name !== cleanName) {
      changes.push({ field: 'Name', oldVal: existingLead.name || '-', newVal: cleanName });
    }
    if (existingLead.mobileNumber !== cleanMobile) {
      changes.push({ field: 'Mobile Number', oldVal: existingLead.mobileNumber || '-', newVal: cleanMobile });
    }
    if ((existingLead.email || '') !== (cleanEmail || '')) {
      changes.push({ field: 'Email', oldVal: existingLead.email || '-', newVal: cleanEmail || '-' });
    }
    if ((existingLead.state || '') !== (cleanState || '')) {
      changes.push({ field: 'State', oldVal: existingLead.state || '-', newVal: cleanState || '-' });
    }
    if (existingLead.totalPayment !== numAmount) {
      changes.push({ field: 'Payment Amount', oldVal: String(existingLead.totalPayment), newVal: String(numAmount) });
    }
    if (data.paymentDate !== undefined) {
      const oldDate = existingLead.paymentDate ? new Date(existingLead.paymentDate).toISOString().split('T')[0] : '';
      const newDate = parsedPaymentDate ? parsedPaymentDate.toISOString().split('T')[0] : '';
      if (oldDate !== newDate) {
        changes.push({ field: 'Payment Date', oldVal: oldDate || '-', newVal: newDate || '-' });
      }
    }

    if (changes.length > 0) {
      await logAuditChanges(data.id, changes);
    }

    const updated = await prisma.lead.update({
      where: { id: data.id },
      data: dataToUpdate,
      select: {
        id: true,
        uniqueId: true,
        name: true,
        mobileNumber: true,
        email: true,
        state: true,
        totalPayment: true,
        partPaymentAmount: true,
        fullPaymentAmount: true,
        partPaymentId: true,
        fullPaymentId: true,
        webinarId: true,
        webinarName: true,
        paymentDate: true,
        paymentStatus: true,
        customData: true,
      }
    });

    revalidatePath('/part-payment');
    revalidatePath('/full-payment');
    revalidatePath('/sales');
    revalidatePath('/recovery');
    revalidatePath('/');

    return { success: true, lead: updated };
  });
}

export async function deleteLeadAction(leadId: string) {
  return withLeadTransaction(async () => {

  await requireLeadAccess(leadId, true);

  await prisma.actionLog.deleteMany({ where: { leadId } })
  await prisma.assignment.deleteMany({ where: { leadId } })
  
  await prisma.lead.delete({
    where: { id: leadId }
  })

  revalidatePath('/')
  revalidatePath('/part-payment')
  revalidatePath('/full-payment')
  revalidatePath('/sales')
  revalidatePath('/recovery')
  revalidatePath('/technical')

  });
}

export async function bulkDeleteLeadsAction(leadIds: string[]) {
  return withLeadTransaction(async () => {

  await requireSales(true); for (const id of leadIds) await requireLeadAccess(id, true);

  if (!leadIds || leadIds.length === 0) return;
  
  await prisma.actionLog.deleteMany({ where: { leadId: { in: leadIds } } })
  await prisma.assignment.deleteMany({ where: { leadId: { in: leadIds } } })
  
  await prisma.lead.deleteMany({
    where: { id: { in: leadIds } }
  })

  revalidatePath('/')
  revalidatePath('/part-payment')
  revalidatePath('/full-payment')
  revalidatePath('/sales')
  revalidatePath('/recovery')
  revalidatePath('/technical')

  });
}

export async function removeLeadFromSheetAction(leadId: string, sheetName: string) {
  return withLeadTransaction(async () => {

  await requireLeadAccess(leadId, true);

  if (sheetName === 'PART_PAYMENT') {
    await prisma.lead.update({
      where: { id: leadId },
      data: { 
        paymentStatus: 'NO_PAYMENT',
        partPaymentAmount: 0,
        totalPayment: 0,
        paymentDate: null
      }
    })
  } else if (sheetName === 'FULL_PAYMENT') {
    await prisma.lead.update({
      where: { id: leadId },
      data: { 
        paymentStatus: 'NO_PAYMENT',
        fullPaymentAmount: 0,
        totalPayment: 0,
        paymentDate: null
      }
    })
  } else if (sheetName === 'SALES' || sheetName === 'RECOVERY') {
    await prisma.lead.update({
      where: { id: leadId },
      data: {
        amount1: null,
        amount2: null,
        amount3: null,
        discount: null,
        totalPayment: 0,
        nextFollowUpDate: null,
        remark1: null,
        remark2: null,
        paymentDate: null,
        salesAmount: sheetName === 'SALES' ? 0 : undefined,
        recoveryAmount: sheetName === 'RECOVERY' ? 0 : undefined,
      }
    })

    const assignments = await prisma.assignment.findMany({
      where: { leadId },
      include: { user: true }
    })
    for (const a of assignments) {
      if (a.user.department === sheetName) {
        await prisma.assignment.delete({
          where: { id: a.id }
        })
      }
    }
  }

  revalidatePath('/')
  revalidatePath('/part-payment')
  revalidatePath('/full-payment')
  revalidatePath('/sales')
  revalidatePath('/recovery')

  });
}

export async function updateLeadAmountsAction(leadId: string, amount1: number | null, amount2: number | null, amount3: number | null, discount: number | null, totalPayment: number, updaterDepartment: string = '', nextFollowUpDate: Date | null = null, remark1: string | null = null, remark2: string | null = null) {
  return withLeadTransaction(async () => {

  await requireLeadAccess(leadId, false);

  const actor = await requireLeadAccess(leadId);
  if (actor.role === 'EXEC' && updaterDepartment && updaterDepartment !== actor.department) throw new Error('Forbidden');
  if ([amount1, amount2, amount3, discount, totalPayment].some(n => n != null && (!Number.isFinite(n) || n < 0))) throw new Error('Invalid amount');

  const existingLead = await prisma.lead.findUnique({ 
    where: { id: leadId },
    include: { assignments: { include: { user: true } } }
  });
  if (!existingLead) throw new Error('Lead not found');

  const enteredAmounts = (Number(amount1) || 0) + (Number(amount2) || 0) + (Number(amount3) || 0);
  let dept = updaterDepartment;
  if (!dept || dept === 'ADMIN' || dept === 'TL') {
    const hasRecoveryAssignee = existingLead.assignments?.some(a => a.user?.department === 'RECOVERY');
    const hasSalesAssignee = existingLead.assignments?.some(a => a.user?.department === 'SALES');
    if (hasRecoveryAssignee) dept = 'RECOVERY';
    else if (hasSalesAssignee) dept = 'SALES';
    else if ((existingLead.partPaymentAmount || 0) > 0) dept = 'RECOVERY';
    else dept = 'SALES';
  }

  const dataToUpdate: import('@prisma/client').Prisma.LeadUncheckedUpdateInput = {
    amount1,
    amount2,
    amount3,
    discount,
    nextFollowUpDate,
    remark1,
    remark2
  }

  if (dept === 'RECOVERY') {
    dataToUpdate.recoveryAmount = enteredAmounts;
    dataToUpdate.totalPayment = (existingLead.partPaymentAmount || 0) + (existingLead.fullPaymentAmount || 0) + (existingLead.salesAmount || 0) + enteredAmounts;
  } else if (dept === 'SALES') {
    dataToUpdate.salesAmount = enteredAmounts;
    dataToUpdate.totalPayment = (existingLead.partPaymentAmount || 0) + (existingLead.fullPaymentAmount || 0) + enteredAmounts + (existingLead.recoveryAmount || 0);
  } else {
    dataToUpdate.totalPayment = (existingLead.partPaymentAmount || 0) + (existingLead.fullPaymentAmount || 0) + enteredAmounts;
  }

  if (existingLead.totalPayment !== dataToUpdate.totalPayment) {
    dataToUpdate.updateStatusDate = new Date();
  }
  const finalTotal = dataToUpdate.totalPayment as number;
  if (finalTotal + (discount || 0) >= 15999) {
    if (!existingLead.frozenLeadStatus) {
      dataToUpdate.frozenLeadStatus = calculateLeadStatus(existingLead.paymentDate, null);
    }
    if (!existingLead.frozenLeadLogStatus) {
      dataToUpdate.frozenLeadLogStatus = calculateLeadLogStatus(existingLead.recoveryAssignedAt);
    }
  }
  
  const changes = []
  const fieldMap: Record<string,string> = {
    amount1: 'Amount 1',
    amount2: 'Amount 2',
    amount3: 'Amount 3',
    discount: 'Discount',
    totalPayment: 'Total Payment',
    nextFollowUpDate: 'Next Follow Up',
    remark1: 'Remark 1',
    remark2: 'Remark 2'
  }
  
  if (existingLead) {
    for (const [key, label] of Object.entries(fieldMap)) {
      if (dataToUpdate[key as keyof typeof dataToUpdate] !== undefined) {
        let oldV = existingLead[key as keyof typeof existingLead]
        let newV = dataToUpdate[key as keyof typeof dataToUpdate]
        
        if (oldV instanceof Date) oldV = oldV.toISOString().split('T')[0]
        if (newV instanceof Date) newV = newV.toISOString().split('T')[0]
        
        oldV = oldV !== null && oldV !== undefined ? String(oldV) : ''
        newV = newV !== null && newV !== undefined ? String(newV) : ''
        
        if (oldV !== newV) {
          changes.push({ field: label as string, oldVal: oldV || '-', newVal: newV || '-' })
        }
      }
    }
    if (changes.length > 0) {
      await logAuditChanges(leadId, changes)
    }
  }

  await prisma.lead.update({
    where: { id: leadId },
    data: dataToUpdate
  })

  revalidatePath('/sales')
  revalidatePath('/recovery')
  revalidatePath('/')

  });
}

export async function assignLeadAction(leadId: string, rawUserId: string, stage: string) {
  return withLeadTransaction(async () => {

  await requireLeadAccess(leadId, true);

  const [userId, targetDept] = rawUserId.split('__');
  // Fetch the new user to check their department
  const newUser = await prisma.user.findUnique({
    where: { id: userId }
  })

  if (!newUser || !newUser.isActive) throw new Error('Invalid assignee');
  const actor = await requireSales(true);
  if (actor.role !== 'ADMIN' && newUser.mainDepartment !== actor.mainDepartment) throw new Error('Forbidden');
  if (!['FRESH_LOG','NEXT_LOG','OLD_LOG','COMPLETED','IN_PROGRESS','EXTRA_DIALER'].includes(stage)) throw new Error('Invalid stage');

  let oldOwner = 'Unassigned'
  // Remove any existing assignments that belong to the same mainDepartment (e.g. Sales replacing Sales)
  const existingAssignments = await prisma.assignment.findMany({
    where: { leadId },
    include: { user: true }
  })
  
  const sameDeptAssignments = existingAssignments.filter(a => a.user.mainDepartment === newUser.mainDepartment)
  if (sameDeptAssignments.length > 0) {
    oldOwner = sameDeptAssignments.map(a => a.user.name).join(', ')
  }
  
  for (const assignment of existingAssignments) {
    // If it's a generic unassign or matches the new user's main department
    if (assignment.user.mainDepartment === newUser.mainDepartment || assignment.user.department === 'SALES' || assignment.user.department === 'RECOVERY') {
      await prisma.assignment.delete({
        where: { id: assignment.id }
      })
    }
  }

  if (oldOwner !== newUser.name) {
    await logAuditChanges(leadId, [{ field: 'Lead Owner', oldVal: oldOwner, newVal: newUser.name }])
  }

  // Create the new assignment
  await prisma.assignment.create({
    data: {
      leadId,
      userId,
      stage
    }
  })

  const isRecovery = targetDept === 'RECOVERY' || (!targetDept && newUser.department === 'RECOVERY');
  const isSales = targetDept === 'SALES' || (!targetDept && newUser.department === 'SALES');

  if (isRecovery) {
    await prisma.lead.update({
      where: { id: leadId },
      data: { recoveryAssignedAt: new Date(), frozenLeadLogStatus: null }
    })
  } else if (isSales) {
    await prisma.lead.update({
      where: { id: leadId },
      data: { recoveryAssignedAt: null }
    })
  }

  revalidatePath('/')
  revalidatePath('/sales')
  revalidatePath('/recovery')

  });
}

export async function unassignLeadAction(leadId: string) {
  return withLeadTransaction(async () => {

  await requireLeadAccess(leadId, true);

  // Remove non-technical assignments from the lead (e.g. Sales/Recovery/Custom departments)
  const existingAssignments = await prisma.assignment.findMany({
    where: { leadId },
    include: { user: true }
  })
  
  for (const assignment of existingAssignments) {
    if (assignment.user.department !== 'TECHNICAL' && assignment.user.mainDepartment !== 'Technical Department') {
      await prisma.assignment.delete({
        where: { id: assignment.id }
      })
    }
  }

  revalidatePath('/')
  revalidatePath('/sales')
  revalidatePath('/recovery')

  });
}

export async function bulkAssignLeadsAction(leadIds: string[], rawUserId: string, stage: string) {
  return withLeadTransaction(async () => {

  await requireSales(true); for (const id of leadIds) await requireLeadAccess(id, true);

  const [userId, targetDept] = rawUserId.split('__');
  const newUser = await prisma.user.findUnique({
    where: { id: userId }
  })

  if (!newUser || !newUser.isActive) throw new Error('Invalid assignee');
  const actor = await requireSales(true);
  if (actor.role !== 'ADMIN' && newUser.mainDepartment !== actor.mainDepartment) throw new Error('Forbidden');
  if (!['FRESH_LOG','NEXT_LOG','OLD_LOG','COMPLETED','IN_PROGRESS','EXTRA_DIALER'].includes(stage)) throw new Error('Invalid stage');

  const isRecovery = targetDept === 'RECOVERY' || (!targetDept && newUser.department === 'RECOVERY');
  const isSales = targetDept === 'SALES' || (!targetDept && newUser.department === 'SALES');

  for (const leadId of leadIds) {
    const existingAssignments = await prisma.assignment.findMany({
      where: { leadId },
      include: { user: true }
    })
    
    let oldOwner = 'Unassigned'
    const sameDeptAssignments = existingAssignments.filter(a => a.user.mainDepartment === newUser.mainDepartment)
    if (sameDeptAssignments.length > 0) {
      oldOwner = sameDeptAssignments.map(a => a.user.name).join(', ')
    }
    if (oldOwner !== newUser.name) {
      await logAuditChanges(leadId, [{ field: 'Lead Owner', oldVal: oldOwner, newVal: newUser.name }])
    }
    
    for (const assignment of existingAssignments) {
      if (assignment.user.mainDepartment === newUser.mainDepartment || assignment.user.department === 'SALES' || assignment.user.department === 'RECOVERY') {
        await prisma.assignment.delete({
          where: { id: assignment.id }
        })
      }
    }

    await prisma.assignment.create({
      data: {
        leadId,
        userId,
        stage
      }
    })

    if (isRecovery) {
      await prisma.lead.update({
        where: { id: leadId },
        data: { recoveryAssignedAt: new Date(), frozenLeadLogStatus: null }
      })
    } else if (isSales) {
      await prisma.lead.update({
        where: { id: leadId },
        data: { recoveryAssignedAt: null }
      })
    }
  }

  revalidatePath('/')
  revalidatePath('/sales')
  revalidatePath('/recovery')

  });
}

export async function updateTechnicalStageAction(leadId: string, actionType: 'WHATSAPP' | 'LMS' | 'WELCOME') {
  return withLeadTransaction(async () => {

  await requireTechnicalLeadAccess(leadId);

  const data: import('@prisma/client').Prisma.LeadUncheckedUpdateInput = {}
  
  if (actionType === 'WHATSAPP') data.whatsappJoined = true
  if (actionType === 'LMS') data.lmsAccessGranted = true
  if (actionType === 'WELCOME') data.enrollmentCompleted = true

  await prisma.lead.update({
    where: { id: leadId },
    data
  })

  revalidatePath('/technical')
  revalidatePath('/technical')
  revalidatePath('/')

  });
}

export async function updateWhatsAppStatusAction(leadId: string, joined: boolean) {
  return withLeadTransaction(async () => {

  await requireTechnicalLeadAccess(leadId);

  await prisma.lead.update({
    where: { id: leadId },
    data: { whatsappJoined: joined }
  })
  
  revalidatePath('/technical')
  revalidatePath('/')

  });
}

export async function updateAccessDetailsAction(leadId: string, accessStatus: string, accessType: string | null, accessRemark?: string | null) {
  return withLeadTransaction(async () => {

  await requireTechnicalLeadAccess(leadId);

  const cleanRemark = accessRemark !== undefined ? (accessRemark ? accessRemark.trim() : null) : undefined;
  if (cleanRemark && cleanRemark.split(/\s+/).filter(Boolean).length > 20) {
    throw new Error('Remark cannot exceed 20 words');
  }

  await prisma.lead.update({
    where: { id: leadId },
    data: {
      accessStatus,
      accessType,
      ...(cleanRemark !== undefined ? { accessRemark: cleanRemark } : {}),
    }
  })
  
  revalidatePath('/technical')
  revalidatePath('/')

  });
}

export async function updateUpsellAccessTypeAction(leadId: string, upsellId: string, accessType: string) {
  return withLeadTransaction(async () => {
    await requireTechnicalLeadAccess(leadId);
    await prisma.leadUpsell.update({
      where: { id: upsellId, leadId },
      data: { accessType: accessType || null }
    });
    revalidatePath('/technical');
    revalidatePath('/');
  });
}

function getWebinarTrack(wId?: string | null, wName?: string | null): 'VASTU' | 'ASTRO' | null {
  const idUpper = (wId || '').toUpperCase()
  const nameLower = (wName || '').toLowerCase()
  if (idUpper.startsWith('VST') || nameLower.includes('vastu')) return 'VASTU'
  if (idUpper.startsWith('AST') || nameLower.includes('astro')) return 'ASTRO'
  return null
}

function isSameWebinarTrack(
  prev: { webinarId: string | null; webinarName: string | null },
  currentWebinarId?: string | null,
  currentWebinarName?: string | null
) {
  const currentTrack = getWebinarTrack(currentWebinarId, currentWebinarName)
  const prevTrack = getWebinarTrack(prev.webinarId, prev.webinarName)
  if (currentTrack && prevTrack) return currentTrack === prevTrack
  if (currentTrack || prevTrack) return false
  return true
}

export async function createLeadAction(formData: FormData) {
  return withLeadTransaction(async () => {

  await requireSales(true);

  const name = formData.get('name') as string
  const rawMobileNumber = (formData.get('mobileNumber') as string || '').trim()
  
  if (!rawMobileNumber) {
    throw new Error('Mobile number is required')
  }

  let mobileStr = rawMobileNumber
  if (/^\d+(\.\d+)?[eE]\+\d+$/.test(mobileStr)) {
    const n = Number(mobileStr)
    if (!isNaN(n)) mobileStr = BigInt(Math.round(n)).toString()
  }
  if (/^\d+\.0+$/.test(mobileStr)) {
    mobileStr = mobileStr.split('.')[0]
  }

  const hasLetters = /[a-zA-Z]/.test(mobileStr)
  const isValidPhone = /^\+?[0-9\s\-]+$/.test(mobileStr)
  const digits = mobileStr.replace(/\D/g, '')

  if (hasLetters || !isValidPhone || digits.length < 7) {
    throw new Error(`Invalid Mobile Number: Mobile number must contain only numbers (minimum 7 digits), text is not allowed (got: "${rawMobileNumber}").`)
  }

  const mobileNumber = mobileStr.replace(/[\s\-]/g, '')
  const email = formData.get('email') as string
  const paymentStatus = formData.get('paymentStatus') as string || 'NO_PAYMENT'
  if (!['NO_PAYMENT', 'PART_PAYMENT', 'FULL_PAYMENT'].includes(paymentStatus)) throw new Error('Invalid payment status')
  const state = formData.get('state') as string || null
  const customData = formData.get('customData') as string || "{}"
  
  const rawPayment = formData.get('totalPayment') as string
  let totalPayment = rawPayment ? Number(rawPayment) : 0
  if (!totalPayment && paymentStatus === 'FULL_PAYMENT') {
    totalPayment = 15999
  }
  
  if (!Number.isFinite(totalPayment) || totalPayment < 0) throw new Error('Invalid payment amount')
  let webinarName = formData.get('webinarName') as string || null
  let webinarId = formData.get('webinarId') as string || null
  if (webinarId) webinarId = webinarId.trim()
  if (webinarName) webinarName = webinarName.trim()

  if (webinarId) {
    const webinarExists = await prisma.webinarMaster.findFirst({
      where: { id: { equals: webinarId, mode: 'insensitive' } }
    })
    if (!webinarExists) {
      throw new Error(`Webinar ID "${webinarId}" does not exist. Please check and try again.`)
    }
    webinarId = webinarExists.id
    if (!webinarName) {
      webinarName = webinarExists.name
    }
  } else if (webinarName) {
    const webinarExists = await prisma.webinarMaster.findFirst({
      where: { name: { equals: webinarName, mode: 'insensitive' } }
    })
    if (webinarExists) {
      webinarId = webinarExists.id
      webinarName = webinarExists.name
    }
  }

  let oldLeadDataToCopy: import('@prisma/client').Prisma.LeadGetPayload<{include:{assignments:true}}> | null = null;

  if (email || mobileNumber) {
    const OR: import('@prisma/client').Prisma.LeadWhereInput[] = []
    if (email) {
      OR.push({ email: email })
      OR.push({ mobileNumber: email })
    }
    if (mobileNumber) {
      OR.push({ mobileNumber: mobileNumber })
      OR.push({ email: mobileNumber })
    }

    // Check if lead already exists in THIS current webinar
    const leadInThisWebinar = await prisma.lead.findFirst({
      where: {
        AND: [
          { OR },
          {
            OR: [
              ...(webinarId ? [{ webinarId }] : []),
              ...(webinarName ? [{ webinarName }] : [])
            ]
          }
        ]
      },
      include: { assignments: true },
      orderBy: { createdAt: 'desc' }
    })
    
    if (leadInThisWebinar) {
      if (paymentStatus === 'FULL_PAYMENT' && leadInThisWebinar.paymentStatus === 'FULL_PAYMENT') {
        throw new Error("Duplicate Error: This lead already exists in the Full Payment sheet.");
      }
      if (paymentStatus === 'PART_PAYMENT' || paymentStatus === 'FULL_PAYMENT') {
        const currentPart = leadInThisWebinar.partPaymentAmount || 0;
        const currentFull = leadInThisWebinar.fullPaymentAmount || 0;
        const currentTotal = leadInThisWebinar.totalPayment || 0;
        await prisma.lead.update({
          where: { id: leadInThisWebinar.id },
          data: {
            partPaymentAmount: paymentStatus === 'PART_PAYMENT' ? currentPart + totalPayment : currentPart,
            fullPaymentAmount: paymentStatus === 'FULL_PAYMENT' ? currentFull + totalPayment : currentFull,
            totalPayment: currentTotal + totalPayment,
            paymentStatus: leadInThisWebinar.paymentStatus === 'FULL_PAYMENT' ? 'FULL_PAYMENT' : paymentStatus,
            leadStatus: leadInThisWebinar.leadStatus?.startsWith('CLOSED') ? 'Fresh Lead' : leadInThisWebinar.leadStatus,
            partPaymentId: (paymentStatus === 'PART_PAYMENT' && !leadInThisWebinar.partPaymentId) ? await generateNextPartPaymentId() : leadInThisWebinar.partPaymentId,
            fullPaymentId: (paymentStatus === 'FULL_PAYMENT' && !leadInThisWebinar.fullPaymentId) ? await generateNextFullPaymentId() : leadInThisWebinar.fullPaymentId,
            ...(shouldResetAccessStatus(leadInThisWebinar, currentTotal + totalPayment) ? { accessStatus: 'Pending' } : {}),
            updateStatusDate: totalPayment > 0 ? new Date() : leadInThisWebinar.updateStatusDate
          }
        })
        revalidatePath('/')
        revalidatePath('/part-payment')
        revalidatePath('/full-payment')
        return
      } else {
        throw new Error("Duplicate Error: This lead already exists in the selected webinar.");
      }
    } else {
      // Lead does NOT exist in this webinar ("es webinar me vo lead nhi h")!
      // Find all earlier leads in previous webinars ("sale master sheet me vo phle ke webinar me h")
      const previousLeads = await prisma.lead.findMany({
        where: {
          AND: [
            { OR },
            {
              OR: [
                { webinarId: { not: webinarId } },
                { webinarId: null }
              ]
            }
          ]
        },
        include: { assignments: true },
        orderBy: { createdAt: 'desc' }
      })

      const matchingPreviousLeads = previousLeads.filter(l => isSameWebinarTrack(l, webinarId, webinarName))

      if (matchingPreviousLeads.length > 0) {
        // Close all earlier leads from previous webinars of the same track ("vo phle vali lead close ho jaye gi")
        await prisma.lead.updateMany({
          where: { id: { in: matchingPreviousLeads.map(l => l.id) } },
          data: { leadStatus: 'CLOSED' }
        })
        oldLeadDataToCopy = matchingPreviousLeads[0];
      }
      // Now proceed to create this lead in THIS webinar ("and es webinar me vo create hogi and usme hi rhye gi")!
    }
  }

  let newLead;
  let attempts = 0;
  const maxAttempts = 3;

  while (attempts < maxAttempts) {
    try {
      const uniqueId = await nextLeadId(webinarId || null, webinarName || null)

      newLead = await prisma.lead.create({
        data: {
          uniqueId,
          name,
          mobileNumber,
          email: email || null,
          webinarName,
          webinarId,
          state,
          paymentStatus,
          totalPayment: totalPayment,
          partPaymentAmount: paymentStatus === 'PART_PAYMENT' ? totalPayment : 0,
          fullPaymentAmount: paymentStatus === 'FULL_PAYMENT' ? totalPayment : 0,
          partPaymentId: paymentStatus === 'PART_PAYMENT' ? await generateNextPartPaymentId() : null,
          fullPaymentId: paymentStatus === 'FULL_PAYMENT' ? await generateNextFullPaymentId() : null,
          customData,
          leadStatus: 'Fresh Lead',
          callStatus: 'UNTOUCHED',
          updateStatusDate: totalPayment > 0 ? new Date() : null,
          frozenLeadStatus: totalPayment >= 15999 ? 'Fresh Lead' : null,
          frozenLeadLogStatus: totalPayment >= 15999 ? 'Fresh Log' : null,
          remark1: oldLeadDataToCopy?.remark1,
          remark2: oldLeadDataToCopy?.remark2,
          amount1: oldLeadDataToCopy?.amount1,
          amount2: oldLeadDataToCopy?.amount2,
          amount3: oldLeadDataToCopy?.amount3,
          discount: oldLeadDataToCopy?.discount,
          salesAmount: oldLeadDataToCopy?.salesAmount,
          recoveryAmount: oldLeadDataToCopy?.recoveryAmount,
          nextFollowUpDate: oldLeadDataToCopy?.nextFollowUpDate
        }
      })
      break; // Success! Break out of the retry loop.
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002' && attempts < maxAttempts - 1) {
        attempts++;
        continue;
      }
      throw error;
    }
  }

  if (!newLead) {
    throw new Error('Failed to create lead after multiple attempts');
  }

  if (oldLeadDataToCopy?.assignments && oldLeadDataToCopy.assignments.length > 0) {
    await prisma.assignment.createMany({
      data: oldLeadDataToCopy.assignments.map((a) => ({
        leadId: newLead.id,
        userId: a.userId,
        stage: a.stage
      }))
    });
  } else {
    // Auto assign to technical team only if no old assignments were copied
    const techUser = await prisma.user.findFirst({
      where: { department: 'TECHNICAL', isActive: true, role: 'EXEC' }
    })

    if (techUser) {
      await prisma.assignment.create({
        data: {
          leadId: newLead.id,
          userId: techUser.id,
          stage: 'FRESH_LOG'
        }
      })
    }
  }

  revalidatePath('/')
  revalidatePath('/part-payment')
  revalidatePath('/full-payment')

  });
}

export async function bulkUploadLeadsAction(formData: FormData) {
  await requireSales(true);
  const file = formData.get('file') as File;
  if (!file || file.size > 100 * 1024 * 1024) throw new Error('Choose a CSV file smaller than 100 MB');
  const parsed = Papa.parse<Record<string, string>>(await file.text(), { header: true, skipEmptyLines: true, transformHeader: h => h.trim().toLowerCase() });
  if (parsed.errors.length) throw new Error('Invalid CSV file');
  return bulkUploadChunkAction(parsed.data, String(formData.get('paymentStatus') || 'NO_PAYMENT'), String(formData.get('expectedColumns') || '[]'));
}

export async function updateLeadStatusAction(id: string, status: string) {
  return withLeadTransaction(async () => {

  const actor = await requireLeadAccess(id);

  const existingLead = await prisma.lead.findUnique({ where: { id } })
  if (!existingLead) throw new Error('Lead not found')
  if (actor.role === 'EXEC') {
    const isClosedOrFull = existingLead.leadStatus?.startsWith('CLOSED') || (existingLead.paymentStatus === 'FULL_PAYMENT' && existingLead.leadStatus !== 'IN_PROGRESS')
    if (isClosedOrFull) {
      throw new Error('Edit access is restricted for executives on closed or full payment leads')
    }
  }

  if (existingLead.leadStatus !== status) {
    await logAuditChanges(id, [{ field: 'Lead Status', oldVal: existingLead.leadStatus, newVal: status }])
  }
  await prisma.lead.update({
    where: { id },
    data: { leadStatus: status }
  })
  revalidatePath('/')

  });
}

export async function updateLeadCallStatusAction(id: string, callStatus: string) {
  return withLeadTransaction(async () => {

  const actor = await requireLeadAccess(id);

  const existingLead = await prisma.lead.findUnique({ where: { id } })
  if (!existingLead) throw new Error('Lead not found')
  if (actor.role === 'EXEC') {
    const isClosedOrFull = existingLead.leadStatus?.startsWith('CLOSED') || (existingLead.paymentStatus === 'FULL_PAYMENT' && existingLead.leadStatus !== 'IN_PROGRESS')
    if (isClosedOrFull) {
      throw new Error('Edit access is restricted for executives on closed or full payment leads')
    }
  }

  if (existingLead.callStatus !== callStatus) {
    await logAuditChanges(id, [{ field: 'Call Status', oldVal: existingLead.callStatus, newVal: callStatus }])
  }
  await prisma.lead.update({
    where: { id },
    data: { callStatus }
  })
  revalidatePath('/')
  revalidatePath('/sales')

  });
}

export async function updateLeadCompleteAction(
  leadId: string,
  data: {
    name?: string
    mobileNumber?: string
    email?: string | null
    state?: string | null
    callStatus?: string
    nextFollowUpDate?: Date | null
    remark1?: string | null
    remark2?: string | null
    amount1?: number | null
    amount2?: number | null
    amount3?: number | null
    discount?: number | null
    courseType?: string | null
    manualAccessType?: string | null
    upsells?: { id?: string; paymentFor: string; courseType?: string | null; amount: number; amount1?: number | null; amount2?: number | null; amount3?: number | null; discount?: number | null; manualAccessType?: string | null; note?: string | null }[]
    totalPayment?: number
    updaterDepartment: string
    leadStatus?: string
    whatsappTemplate?: string | null
  }
) {
  return withLeadTransaction(async () => {

  await requireLeadAccess(leadId, false);

  const actor = await requireLeadAccess(leadId);
  const existingLead = await prisma.lead.findUnique({ 
    where: { id: leadId },
    include: { assignments: { include: { user: true } }, upsells: { orderBy: { createdAt: 'asc' } } }
  })
  if (!existingLead) throw new Error('Lead not found')

  if (actor.role === 'EXEC') {
    if (data.updaterDepartment !== actor.department) throw new Error('Forbidden');
    const isClosedOrFull = existingLead.leadStatus?.startsWith('CLOSED') || (existingLead.paymentStatus === 'FULL_PAYMENT' && existingLead.leadStatus !== 'IN_PROGRESS')
    if (isClosedOrFull) {
      throw new Error('Edit access is restricted for executives on closed or full payment leads')
    }
  }

  // Only Admin and Sales TL can edit basic lead details (name, mobile, email, state)
  const isEditingDetails = data.name !== undefined || data.mobileNumber !== undefined || data.email !== undefined || data.state !== undefined;
  if (isEditingDetails) {
    const isSalesTL = (actor.role === 'TL' || actor.role === 'MANAGER') && (actor.department === 'SALES' || actor.mainDepartment === 'Sales Department');
    const isAdmin = actor.role === 'ADMIN';
    if (!isAdmin && !isSalesTL) {
      throw new Error('Only Admin and Sales TL can edit lead details');
    }
  }

  if (data.name !== undefined && !data.name.trim()) throw new Error('Lead name cannot be empty');
  if (data.mobileNumber !== undefined && !data.mobileNumber.trim()) throw new Error('Mobile number cannot be empty');

  if ([data.amount1, data.amount2, data.amount3, data.discount, data.totalPayment].some(n => n != null && (!Number.isFinite(n) || n < 0))) throw new Error('Invalid amount');
  const isSuperAdmin = actor.role === 'ADMIN';
  const resolveSlot = (
    label: string,
    incoming: number | null | undefined,
    existing: number | null | undefined,
    existingDate: Date | null | undefined,
    existingById: string | null | undefined,
    existingByName: string | null | undefined,
    isAdminUser: boolean
  ) => {
    const oldNum = Number(existing) || 0;
    const newNum = Number(incoming) || 0;
    if (oldNum > 0 && newNum !== oldNum && !isAdminUser) {
      throw new Error(`Forbidden: ${label} is locked. Only Admin can edit or delete it.`);
    }
    if (newNum <= 0) {
      return { value: null, date: null, byId: null, byName: null };
    }
    const isChanged = newNum !== oldNum;
    return {
      value: newNum,
      date: isChanged ? new Date() : (existingDate || new Date()),
      byId: isChanged ? actor.id : (existingById || actor.id),
      byName: isChanged ? actor.name : (existingByName || actor.name),
    };
  };

  const amountSlots = [
    { key: 'amount1' as const, dateKey: 'amount1Date' as const, byIdKey: 'amount1ById' as const, byNameKey: 'amount1ByName' as const, label: 'Amount 1', incoming: data.amount1, existing: existingLead.amount1, existingDate: existingLead.amount1Date, existingById: existingLead.amount1ById, existingByName: existingLead.amount1ByName },
    { key: 'amount2' as const, dateKey: 'amount2Date' as const, byIdKey: 'amount2ById' as const, byNameKey: 'amount2ByName' as const, label: 'Amount 2', incoming: data.amount2, existing: existingLead.amount2, existingDate: existingLead.amount2Date, existingById: existingLead.amount2ById, existingByName: existingLead.amount2ByName },
    { key: 'amount3' as const, dateKey: 'amount3Date' as const, byIdKey: 'amount3ById' as const, byNameKey: 'amount3ByName' as const, label: 'Amount 3', incoming: data.amount3, existing: existingLead.amount3, existingDate: existingLead.amount3Date, existingById: existingLead.amount3ById, existingByName: existingLead.amount3ByName },
  ];
  const resolvedAmounts: Partial<Record<'amount1' | 'amount2' | 'amount3', number | null>> = {};
  const resolvedDates: Partial<Record<'amount1Date' | 'amount2Date' | 'amount3Date', Date | null>> = {};
  const resolvedAttribution: Partial<Record<'amount1ById' | 'amount1ByName' | 'amount2ById' | 'amount2ByName' | 'amount3ById' | 'amount3ByName', string | null>> = {};
  for (const slot of amountSlots) {
    if (slot.incoming === undefined) continue;
    const res = resolveSlot(slot.label, slot.incoming, slot.existing, slot.existingDate, slot.existingById, slot.existingByName, isSuperAdmin);
    resolvedAmounts[slot.key] = res.value;
    resolvedDates[slot.dateKey] = res.date;
    resolvedAttribution[slot.byIdKey] = res.byId;
    resolvedAttribution[slot.byNameKey] = res.byName;
  }
  if (data.courseType && !['ASTRO', 'VASTU'].includes(data.courseType)) throw new Error('Invalid course type');
  if (data.manualAccessType && !['HALF', 'FULL'].includes(data.manualAccessType)) throw new Error('Invalid manual access type');
  const validPaymentFor = ['COURSE', 'CONSULTANCY', 'MALYAM_PRODUCT', 'VASTU_REPORT'];
  const existingUpsellsById = new Map(existingLead.upsells.map(u => [u.id, u]));
  const normalizedUpsells = data.upsells?.map(u => {
    if (!validPaymentFor.includes(u.paymentFor)) throw new Error('Invalid upsell payment type');
    const prevUpsell = u.id ? existingUpsellsById.get(u.id) : undefined;
    const cType = u.paymentFor === 'COURSE' && u.courseType ? u.courseType : null;
    if (cType && !['ASTRO', 'VASTU'].includes(cType)) throw new Error('Invalid upsell course type');

    if (u.paymentFor === 'COURSE') {
      const a1 = resolveSlot('Upsell Amount 1', u.amount1, prevUpsell?.amount1, prevUpsell?.amount1Date, prevUpsell?.amount1ById, prevUpsell?.amount1ByName, isSuperAdmin);
      const a2 = resolveSlot('Upsell Amount 2', u.amount2, prevUpsell?.amount2, prevUpsell?.amount2Date, prevUpsell?.amount2ById, prevUpsell?.amount2ByName, isSuperAdmin);
      const a3 = resolveSlot('Upsell Amount 3', u.amount3, prevUpsell?.amount3, prevUpsell?.amount3Date, prevUpsell?.amount3ById, prevUpsell?.amount3ByName, isSuperAdmin);
      const disc = Number(u.discount || 0);
      if ([a1.value, a2.value, a3.value, disc].some(n => n != null && (!Number.isFinite(n) || n < 0))) throw new Error('Invalid upsell amount');
      const totalCourseAmt = Math.round(((a1.value || 0) + (a2.value || 0) + (a3.value || 0)) * 100) / 100;
      if (u.manualAccessType && !['HALF', 'FULL'].includes(u.manualAccessType)) throw new Error('Invalid upsell manual access type');
      const upsellFullThreshold = (cType || 'ASTRO') === 'ASTRO' ? 19500 : 15999;
      if (u.manualAccessType === 'FULL' && totalCourseAmt + disc < upsellFullThreshold) {
        throw new Error('Amount is not match with full payment');
      }
      return {
        ...(u.id && prevUpsell ? { id: u.id } : {}),
        leadId,
        paymentFor: u.paymentFor,
        courseType: cType,
        amount: totalCourseAmt,
        amount1: a1.value,
        amount2: a2.value,
        amount3: a3.value,
        amount1Date: a1.date,
        amount2Date: a2.date,
        amount3Date: a3.date,
        amount1ById: a1.byId,
        amount1ByName: a1.byName,
        amount2ById: a2.byId,
        amount2ByName: a2.byName,
        amount3ById: a3.byId,
        amount3ByName: a3.byName,
        discount: disc > 0 ? disc : null,
        accessType: prevUpsell?.accessType || null,
        manualAccessType: u.manualAccessType || null,
        manualAccessSentAt: u.manualAccessType ? ((u.manualAccessType || null) !== (prevUpsell?.manualAccessType || null) ? new Date() : (prevUpsell?.manualAccessSentAt || new Date())) : null,
        manualAccessByName: u.manualAccessType ? ((u.manualAccessType || null) !== (prevUpsell?.manualAccessType || null) ? actor.name : (prevUpsell?.manualAccessByName || actor.name)) : null,
        note: u.note ? u.note.trim() : null,
        createdBy: prevUpsell?.createdBy || actor.id,
      };
    }

    const amt = Number(u.amount || 0);
    if (!Number.isFinite(amt) || amt < 0) throw new Error('Invalid upsell amount');
    return {
      ...(u.id && prevUpsell ? { id: u.id } : {}),
      leadId,
      paymentFor: u.paymentFor,
      courseType: null,
      amount: Math.round(amt * 100) / 100,
      amount1: null,
      amount2: null,
      amount3: null,
      amount1Date: null,
      amount2Date: null,
      amount3Date: null,
      amount1ById: null,
      amount1ByName: null,
      amount2ById: null,
      amount2ByName: null,
      amount3ById: null,
      amount3ByName: null,
      discount: null,
      manualAccessType: null,
      manualAccessSentAt: null,
      manualAccessByName: null,
      note: u.note ? u.note.trim() : null,
      createdBy: prevUpsell?.createdBy || actor.id,
    };
  });
  if (data.nextFollowUpDate && !Number.isFinite(data.nextFollowUpDate.getTime())) throw new Error('Invalid follow-up date');

  const dataToUpdate: import('@prisma/client').Prisma.LeadUncheckedUpdateInput = {
    ...(data.name !== undefined ? { name: data.name.trim() } : {}),
    ...(data.mobileNumber !== undefined ? { mobileNumber: data.mobileNumber.trim() } : {}),
    ...(data.email !== undefined ? { email: data.email ? data.email.trim() : null } : {}),
    ...(data.state !== undefined ? { state: data.state ? data.state.trim() : null } : {}),
    callStatus: data.callStatus,
    nextFollowUpDate: data.nextFollowUpDate,
    remark1: data.remark1,
    remark2: data.remark2,
    amount1: resolvedAmounts.amount1 !== undefined ? resolvedAmounts.amount1 : data.amount1,
    amount2: resolvedAmounts.amount2 !== undefined ? resolvedAmounts.amount2 : data.amount2,
    amount3: resolvedAmounts.amount3 !== undefined ? resolvedAmounts.amount3 : data.amount3,
    ...resolvedDates,
    ...resolvedAttribution,
    discount: data.discount,
    ...(data.courseType !== undefined ? { courseType: data.courseType || null } : {}),
    leadStatus: data.leadStatus,
    ...(data.whatsappTemplate !== undefined ? { whatsappTemplate: data.whatsappTemplate } : {})
  }

  // Payment Logic
  const newAmount1 = data.amount1 !== undefined ? (Number(data.amount1) || 0) : (existingLead.amount1 || 0);
  const newAmount2 = data.amount2 !== undefined ? (Number(data.amount2) || 0) : (existingLead.amount2 || 0);
  const newAmount3 = data.amount3 !== undefined ? (Number(data.amount3) || 0) : (existingLead.amount3 || 0);
  const enteredAmounts = newAmount1 + newAmount2 + newAmount3;
  const effectiveDiscount = data.discount !== undefined ? (Number(data.discount) || 0) : (existingLead.discount || 0);
  const resolvedCourseType = data.courseType !== undefined ? data.courseType : existingLead.courseType;
  const primaryIsAstro = resolvedCourseType === 'ASTRO' || (!resolvedCourseType && !((existingLead.webinarId || '').toUpperCase().startsWith('VST') || (existingLead.webinarName || '').toLowerCase().includes('vastu')));
  const primaryFullThreshold = primaryIsAstro ? 19500 : 15999;
  const upsellsTotalForCheck = normalizedUpsells !== undefined
    ? normalizedUpsells.reduce((sum, u) => sum + u.amount, 0)
    : existingLead.upsells.reduce((sum, u) => sum + (u.amount || 0), 0);
  const currentOtherDept = data.updaterDepartment === 'RECOVERY'
    ? (existingLead.salesAmount || 0)
    : (data.updaterDepartment === 'SALES' ? (existingLead.recoveryAmount || 0) : 0);
  const primaryCourseTotal = (existingLead.partPaymentAmount || 0) + (existingLead.fullPaymentAmount || 0) + currentOtherDept + enteredAmounts;
  if (data.manualAccessType === 'FULL' && primaryCourseTotal + effectiveDiscount < primaryFullThreshold && (existingLead.totalPayment - upsellsTotalForCheck) + effectiveDiscount < primaryFullThreshold) {
    throw new Error('Amount is not match with full payment');
  }
  if (data.manualAccessType !== undefined) {
    dataToUpdate.manualAccessType = data.manualAccessType || null;
  }
  const isAmountsEdited = data.amount1 !== undefined || data.amount2 !== undefined || data.amount3 !== undefined;
  const upsellsTotal = normalizedUpsells !== undefined
    ? normalizedUpsells.reduce((sum, u) => sum + u.amount, 0)
    : existingLead.upsells.reduce((sum, u) => sum + (u.amount || 0), 0);

  let dept = data.updaterDepartment;
  if (!dept || dept === 'ADMIN' || dept === 'TL') {
    const hasRecoveryAssignee = existingLead.assignments?.some(a => a.user.department === 'RECOVERY');
    const hasSalesAssignee = existingLead.assignments?.some(a => a.user.department === 'SALES');
    if (hasRecoveryAssignee) dept = 'RECOVERY';
    else if (hasSalesAssignee) dept = 'SALES';
    else if ((existingLead.partPaymentAmount || 0) > 0) dept = 'RECOVERY';
    else dept = 'SALES';
  }

  if (dept === 'RECOVERY') {
    if (isAmountsEdited) {
      dataToUpdate.recoveryAmount = enteredAmounts;
    } else if ((existingLead.recoveryAmount || 0) > 0 && enteredAmounts === 0 && (existingLead.partPaymentAmount || 0) > 0 && (existingLead.recoveryAmount || 0) === existingLead.totalPayment) {
      // Fix historical bug where recoveryAmount was erroneously set to totalPayment
      dataToUpdate.recoveryAmount = 0;
    }
    const currentRecovery = dataToUpdate.recoveryAmount !== undefined ? (dataToUpdate.recoveryAmount as number) : (existingLead.recoveryAmount || 0);
    const newTotal = (existingLead.partPaymentAmount || 0) + (existingLead.fullPaymentAmount || 0) + (existingLead.salesAmount || 0) + currentRecovery + upsellsTotal;
    dataToUpdate.totalPayment = newTotal;
  } else if (dept === 'SALES') {
    if (isAmountsEdited) {
      dataToUpdate.salesAmount = enteredAmounts;
    }
    const currentSales = dataToUpdate.salesAmount !== undefined ? (dataToUpdate.salesAmount as number) : (existingLead.salesAmount || 0);
    const newTotal = (existingLead.partPaymentAmount || 0) + (existingLead.fullPaymentAmount || 0) + currentSales + (existingLead.recoveryAmount || 0) + upsellsTotal;
    dataToUpdate.totalPayment = newTotal;
  } else {
    if (data.totalPayment !== undefined) {
      dataToUpdate.totalPayment = data.totalPayment;
    }
  }

  const manualAccessChanged =
    (data.manualAccessType !== undefined && (data.manualAccessType || null) !== existingLead.manualAccessType) ||
    (normalizedUpsells !== undefined && normalizedUpsells.some(u => {
      const prev = u.id ? existingUpsellsById.get(u.id) : undefined;
      return (u.manualAccessType || null) !== (prev?.manualAccessType || null);
    }));
  if ((dataToUpdate.totalPayment !== undefined && existingLead.totalPayment !== dataToUpdate.totalPayment) || manualAccessChanged) {
    dataToUpdate.updateStatusDate = new Date();
  }
  if (manualAccessChanged) {
    const hasPrimaryManual = Boolean(data.manualAccessType !== undefined ? data.manualAccessType : existingLead.manualAccessType);
    const hasUpsellManual = normalizedUpsells !== undefined
      ? normalizedUpsells.some(u => Boolean(u.manualAccessType))
      : existingLead.upsells.some(u => Boolean(u.manualAccessType));
    dataToUpdate.manualAccessSentAt = (hasPrimaryManual || hasUpsellManual) ? new Date() : null;
    dataToUpdate.manualAccessByName = (hasPrimaryManual || hasUpsellManual) ? actor.name : null;
  }

  const prevQualifiedUpsellCount = existingLead.upsells.filter(u =>
    u.paymentFor === 'COURSE' && Boolean(u.manualAccessType)
  ).length;
  const nextQualifiedUpsellCount = normalizedUpsells
    ? normalizedUpsells.filter(u =>
        u.paymentFor === 'COURSE' && Boolean(u.manualAccessType)
      ).length
    : prevQualifiedUpsellCount;
  const finalTotal = dataToUpdate.totalPayment !== undefined ? (dataToUpdate.totalPayment as number) : existingLead.totalPayment;
  if (
    shouldResetAccessStatus(existingLead, finalTotal, nextQualifiedUpsellCount > prevQualifiedUpsellCount) ||
    (data.manualAccessType && data.manualAccessType !== existingLead.manualAccessType && existingLead.accessStatus === 'Done')
  ) {
    dataToUpdate.accessStatus = 'Pending';
  }
  if (finalTotal + (data.discount !== undefined ? (Number(data.discount) || 0) : (existingLead.discount || 0)) >= 15999) {
    if (!existingLead.frozenLeadStatus) {
      dataToUpdate.frozenLeadStatus = calculateLeadStatus(existingLead.paymentDate, null);
    }
    if (!existingLead.frozenLeadLogStatus) {
      dataToUpdate.frozenLeadLogStatus = calculateLeadLogStatus(existingLead.recoveryAssignedAt);
    }
  }

  // Compute diffs for history
  const changes = []
  const fieldMap: Record<string,string> = {
    name: 'Name',
    mobileNumber: 'Mobile Number',
    email: 'Email',
    state: 'State',
    callStatus: 'Call Status',
    nextFollowUpDate: 'Next Follow Up',
    remark1: 'Remark 1',
    remark2: 'Remark 2',
    amount1: 'Amount 1',
    amount2: 'Amount 2',
    amount3: 'Amount 3',
    discount: 'Discount',
    courseType: 'Course Type',
    manualAccessType: 'Manual Access',
    totalPayment: 'Total Payment',
    leadStatus: 'Lead Status'
  }
  
  for (const [key, label] of Object.entries(fieldMap)) {
    if (dataToUpdate[key as keyof typeof dataToUpdate] !== undefined) {
      let oldV = existingLead[key as keyof typeof existingLead]
      let newV = dataToUpdate[key as keyof typeof dataToUpdate]
      
      if (oldV instanceof Date) oldV = oldV.toISOString().split('T')[0]
      if (newV instanceof Date) newV = newV.toISOString().split('T')[0]
      
      oldV = oldV !== null && oldV !== undefined ? String(oldV) : ''
      newV = newV !== null && newV !== undefined ? String(newV) : ''
      
      if (oldV !== newV) {
        changes.push({ field: label as string, oldVal: oldV || '-', newVal: newV || '-' })
      }
    }
  }

  if (normalizedUpsells !== undefined) {
    const oldUpsellsSummary = existingLead.upsells.map(u => `${u.paymentFor}${u.courseType ? `(${u.courseType})` : ''}:${u.amount}`).join(', ') || '-';
    const newUpsellsSummary = normalizedUpsells.map(u => `${u.paymentFor}${u.courseType ? `(${u.courseType})` : ''}:${u.amount}`).join(', ') || '-';
    if (oldUpsellsSummary !== newUpsellsSummary) {
      changes.push({ field: 'Upsells', oldVal: oldUpsellsSummary, newVal: newUpsellsSummary });
    }
    await prisma.leadUpsell.deleteMany({ where: { leadId } });
    if (normalizedUpsells.length > 0) {
      await prisma.leadUpsell.createMany({ data: normalizedUpsells });
    }
  }

  if (changes.length > 0) {
    await logAuditChanges(leadId, changes)
  }

  const savedLead = await prisma.lead.update({
    where: { id: leadId },
    data: dataToUpdate,
    select: { 
      id: true, 
      name: true,
      mobileNumber: true,
      email: true,
      state: true,
      callStatus: true, 
      nextFollowUpDate: true, 
      remark1: true, 
      remark2: true, 
      amount1: true, 
      amount2: true, 
      amount3: true, 
      amount1Date: true,
      amount2Date: true,
      amount3Date: true,
      amount1ById: true,
      amount1ByName: true,
      amount2ById: true,
      amount2ByName: true,
      amount3ById: true,
      amount3ByName: true,
      discount: true,
      courseType: true,
      upsells: { orderBy: { createdAt: 'asc' } },
      totalPayment: true, 
      salesAmount: true, 
      recoveryAmount: true, 
      leadStatus: true, 
      whatsappTemplate: true, 
      whatsappSentAt: true, 
      updatedAt: true 
    }
  })

  revalidatePath('/')
  revalidatePath('/sales')
  revalidatePath('/recovery')

  return savedLead

  });
}



export async function bulkUploadChunkAction(rows: Record<string, string>[], defaultPaymentStatus: string, expectedColumnsStr: string) {
  await requireSales(true);

  if (!Array.isArray(rows) || rows.length > 500) throw new Error('Upload at most 500 rows per chunk');
  if (!['NO_PAYMENT', 'PART_PAYMENT', 'FULL_PAYMENT'].includes(defaultPaymentStatus)) throw new Error('Invalid payment status');
  let successCount = 0;
  let duplicateCount = 0;
  let errorCount = 0;

  const techUser = await prisma.user.findFirst({
    where: { department: 'TECHNICAL', isActive: true, role: 'EXEC' }
  });

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    try {
      const outcome = await withLeadTransaction(async () => {
      const name = row['name'];
      const rawMobile = row['mobile'] || row['mobilenumber'] || row['mobile number'] || row['phone'];
      
      if (!name || !rawMobile || rawMobile.trim() === '') {
        return 'error';
      }

      let mobileStr = rawMobile.trim();
      if (/^\d+(\.\d+)?[eE]\+\d+$/.test(mobileStr)) {
        const n = Number(mobileStr);
        if (!isNaN(n)) mobileStr = BigInt(Math.round(n)).toString();
      }
      if (/^\d+\.0+$/.test(mobileStr)) {
        mobileStr = mobileStr.split('.')[0];
      }

      const hasLetters = /[a-zA-Z]/.test(mobileStr);
      const isValidPhone = /^\+?[0-9\s\-]+$/.test(mobileStr);
      const digits = mobileStr.replace(/\D/g, '');

      if (hasLetters || !isValidPhone || digits.length < 7) {
        return 'error';
      }

      const mobileNumber = mobileStr.replace(/[\s\-]/g, '');
      const email = row['email'] || null;
      let webinarName = row['webinar name'] || row['webinarname'] || row['webinar'] || null;
      let webinarId = row['webinar id'] || row['webinarid'] || null;
      if (webinarId) webinarId = webinarId.trim();
      if (webinarName) webinarName = webinarName.trim();

      if (webinarId && !webinarName) {
        const wm = await prisma.webinarMaster.findFirst({
          where: { id: { equals: webinarId, mode: 'insensitive' } }
        });
        if (wm) {
          webinarId = wm.id;
          webinarName = wm.name;
        }
      } else if (webinarName && !webinarId) {
        const wm = await prisma.webinarMaster.findFirst({
          where: { name: { equals: webinarName, mode: 'insensitive' } }
        });
        if (wm) {
          webinarId = wm.id;
          webinarName = wm.name;
        }
      }
      const state = row['state'] || null;
      
      let rawPayment = row['total paid'] || row['totalpayment'] || row['total'];
      if (defaultPaymentStatus === 'PART_PAYMENT') rawPayment = rawPayment || row['part payment'] || row['partpayment'];
      if (defaultPaymentStatus === 'FULL_PAYMENT') rawPayment = rawPayment || row['full payment'] || row['fullpayment'];
      let totalPayment = rawPayment ? parseFloat(rawPayment) : 0;
      if (!totalPayment && defaultPaymentStatus === 'FULL_PAYMENT') {
        totalPayment = 15999;
      }
      
      if (!Number.isFinite(totalPayment) || totalPayment < 0) throw new Error('Invalid payment amount');
      totalPayment = Math.round(totalPayment * 100) / 100;
      const receipt = createHash('sha256').update(JSON.stringify([defaultPaymentStatus, mobileNumber, webinarId, webinarName, totalPayment, Object.entries(row).map(([k,v]) => [k.trim().toLowerCase(), String(v).trim()]).sort(([a], [b]) => a.localeCompare(b))])).digest('hex');
      if (defaultPaymentStatus !== 'NO_PAYMENT' && defaultPaymentStatus !== 'PART_PAYMENT') {
        if (await prisma.paymentImport.findUnique({ where: { fingerprint: receipt } })) return 'duplicate';
      }
      const partPayment = Number(row['part payment'] || 0);
      const fullPayment = Number(row['full payment'] || 0);
      const discount = Number(row['discount'] || 0);
      
      const rawPaymentDate = row['payment date'] || row['paymentdate'] || row['payment_date'];
      let parsedPaymentDate: Date | null = null;
      if (rawPaymentDate && rawPaymentDate.trim() !== '') {
        const parts = rawPaymentDate.trim().split('-');
        if (parts.length === 3) {
          const isoDateStr = `${parts[2]}-${parts[1]}-${parts[0]}`;
          parsedPaymentDate = new Date(isoDateStr);
          if (isNaN(parsedPaymentDate.getTime())) parsedPaymentDate = null;
        }
      }

      if (rawPaymentDate && (!/^\d{2}-\d{2}-\d{4}$/.test(rawPaymentDate.trim()) || !parsedPaymentDate || parsedPaymentDate.getUTCDate() !== Number(rawPaymentDate.slice(0,2)) || parsedPaymentDate.getUTCMonth() + 1 !== Number(rawPaymentDate.slice(3,5)))) throw new Error('Invalid payment date');
      if ([partPayment, fullPayment, discount].some(n => !Number.isFinite(n) || n < 0)) throw new Error('Invalid amount');
      if (webinarId && !await prisma.webinarMaster.findUnique({ where: { id: webinarId } })) throw new Error('Unknown webinar');
      if (defaultPaymentStatus !== 'NO_PAYMENT' && defaultPaymentStatus !== 'PART_PAYMENT') await prisma.paymentImport.create({ data: { fingerprint: receipt } });
      const customDataObj: Record<string, string> = {};
      if (expectedColumnsStr) {
        const allExpected = JSON.parse(expectedColumnsStr);
        const explicitBase = ['name', 'mobile', 'email', 'webinar name', 'webinar id', 'state', 'part payment', 'full payment', 'discount', 'total paid', 'payment date'];
        for (const expectedCol of allExpected) {
          if (!explicitBase.includes(expectedCol.trim().toLowerCase())) {
            customDataObj[expectedCol] = row[expectedCol.trim().toLowerCase()] || '';
          }
        }
      }
      const customDataStr = Object.keys(customDataObj).length > 0 ? JSON.stringify(customDataObj) : "{}";

      let oldLeadDataToCopy: import('@prisma/client').Prisma.LeadGetPayload<{include:{assignments:true}}> | null = null;

      if (email || mobileNumber) {
        const OR: import('@prisma/client').Prisma.LeadWhereInput[] = [];
        if (email) {
          OR.push({ email: email });
          OR.push({ mobileNumber: email });
        }
        if (mobileNumber) {
          OR.push({ mobileNumber: mobileNumber });
          OR.push({ email: mobileNumber });
        }

        const webinarConditions: import('@prisma/client').Prisma.LeadWhereInput[] = [];
        if (webinarId) {
          webinarConditions.push({ webinarId: { equals: webinarId, mode: 'insensitive' } });
          webinarConditions.push({ webinarName: { equals: webinarId, mode: 'insensitive' } });
        }
        if (webinarName) {
          webinarConditions.push({ webinarName: { equals: webinarName, mode: 'insensitive' } });
          webinarConditions.push({ webinarId: { equals: webinarName, mode: 'insensitive' } });
        }

        // Check if lead already exists in THIS current webinar
        const leadInThisWebinar = await prisma.lead.findFirst({
          where: {
            AND: [
              { OR },
              ...(webinarConditions.length > 0 ? [{ OR: webinarConditions }] : [])
            ]
          },
          include: { assignments: true },
          orderBy: { createdAt: 'desc' }
        });
        
        if (leadInThisWebinar) {
          if (defaultPaymentStatus === 'FULL_PAYMENT') {
            if (leadInThisWebinar.paymentStatus === 'FULL_PAYMENT') {
              return 'duplicate';
            }
            const newTotalPayment = (leadInThisWebinar.totalPayment || 0) + totalPayment;
            await prisma.lead.update({
              where: { id: leadInThisWebinar.id },
              data: {
                fullPaymentAmount: (leadInThisWebinar.fullPaymentAmount || 0) + totalPayment,
                totalPayment: newTotalPayment,
                discount: discount || leadInThisWebinar.discount,
                paymentDate: parsedPaymentDate || leadInThisWebinar.paymentDate,
                paymentStatus: 'FULL_PAYMENT',
                leadStatus: leadInThisWebinar.leadStatus?.startsWith('CLOSED') ? 'Fresh Lead' : leadInThisWebinar.leadStatus,
                fullPaymentId: !leadInThisWebinar.fullPaymentId ? await generateNextFullPaymentId() : leadInThisWebinar.fullPaymentId,
                customData: customDataStr !== "{}" ? customDataStr : leadInThisWebinar.customData,
                ...(shouldResetAccessStatus(leadInThisWebinar, newTotalPayment) ? { accessStatus: 'Pending' } : {}),
                updateStatusDate: totalPayment > 0 ? new Date() : leadInThisWebinar.updateStatusDate,
                frozenLeadStatus: (!leadInThisWebinar.frozenLeadStatus && newTotalPayment >= 15999) ? calculateLeadStatus(parsedPaymentDate || leadInThisWebinar.paymentDate, null) : leadInThisWebinar.frozenLeadStatus,
                frozenLeadLogStatus: (!leadInThisWebinar.frozenLeadLogStatus && newTotalPayment >= 15999) ? calculateLeadLogStatus(leadInThisWebinar.recoveryAssignedAt) : leadInThisWebinar.frozenLeadLogStatus
              }
            });
            return 'success';
          }
          // In Part Payment sheet: duplicate lead's amount is summed when in the same webinar
          if (defaultPaymentStatus === 'PART_PAYMENT') {
            const currentPartPayment = leadInThisWebinar.partPaymentAmount || 0;
            const currentTotalPayment = leadInThisWebinar.totalPayment || 0;
            const newPartPayment = currentPartPayment + totalPayment;
            const newTotalPayment = currentTotalPayment + totalPayment;

            await prisma.lead.update({
              where: { id: leadInThisWebinar.id },
              data: {
                partPaymentAmount: newPartPayment,
                totalPayment: newTotalPayment,
                discount: discount || leadInThisWebinar.discount,
                paymentDate: parsedPaymentDate || leadInThisWebinar.paymentDate,
                paymentStatus: leadInThisWebinar.paymentStatus === 'FULL_PAYMENT' ? 'FULL_PAYMENT' : 'PART_PAYMENT',
                leadStatus: leadInThisWebinar.leadStatus?.startsWith('CLOSED') ? 'Fresh Lead' : leadInThisWebinar.leadStatus,
                partPaymentId: !leadInThisWebinar.partPaymentId ? await generateNextPartPaymentId() : leadInThisWebinar.partPaymentId,
                customData: customDataStr !== "{}" ? customDataStr : leadInThisWebinar.customData,
                ...(shouldResetAccessStatus(leadInThisWebinar, newTotalPayment) ? { accessStatus: 'Pending' } : {}),
                updateStatusDate: totalPayment > 0 ? new Date() : leadInThisWebinar.updateStatusDate,
                frozenLeadStatus: (!leadInThisWebinar.frozenLeadStatus && newTotalPayment >= 15999) ? calculateLeadStatus(parsedPaymentDate || leadInThisWebinar.paymentDate, null) : leadInThisWebinar.frozenLeadStatus,
                frozenLeadLogStatus: (!leadInThisWebinar.frozenLeadLogStatus && newTotalPayment >= 15999) ? calculateLeadLogStatus(leadInThisWebinar.recoveryAssignedAt) : leadInThisWebinar.frozenLeadLogStatus
              }
            });
          }
          return 'duplicate';
        } else {
          // Lead does NOT exist in this webinar ("es webinar me vo lead nhi h")!
          // Find all earlier leads in previous webinars ("sale master sheet me vo phle ke webinar me h")
          const previousLeads = await prisma.lead.findMany({
            where: {
              AND: [
                { OR },
                {
                  OR: [
                    { webinarId: { not: webinarId } },
                    { webinarId: null }
                  ]
                }
              ]
            },
            include: { assignments: true },
            orderBy: { createdAt: 'desc' }
          });

          const matchingPreviousLeads = previousLeads.filter(l => isSameWebinarTrack(l, webinarId, webinarName))

          if (matchingPreviousLeads.length > 0) {
            // Close all earlier leads from previous webinars of the same track ("vo phle vali lead close ho jaye gi")
            await prisma.lead.updateMany({
              where: { id: { in: matchingPreviousLeads.map(l => l.id) } },
              data: { leadStatus: 'CLOSED' }
            });
            oldLeadDataToCopy = matchingPreviousLeads[0];
          }
          // Now proceed to create this lead in THIS webinar ("and es webinar me vo create hogi and usme hi rhye gi")!
        }
      }

      const uniqueId = await nextLeadId(webinarId || null, webinarName || null)

      const initialStatus = calculateLeadStatus(parsedPaymentDate || new Date(), null)

      const newLead = await prisma.lead.create({
        data: {
          uniqueId,
          name,
          mobileNumber,
          email,
          webinarName,
          webinarId,
          state,
          paymentStatus: defaultPaymentStatus,
          totalPayment: totalPayment,
          discount: discount,
          paymentDate: parsedPaymentDate,
          partPaymentAmount: defaultPaymentStatus === 'PART_PAYMENT' ? totalPayment : (defaultPaymentStatus === 'FULL_PAYMENT' ? 0 : partPayment),
          fullPaymentAmount: defaultPaymentStatus === 'FULL_PAYMENT' ? totalPayment : fullPayment,
          partPaymentId: defaultPaymentStatus === 'PART_PAYMENT' ? await generateNextPartPaymentId() : null,
          fullPaymentId: defaultPaymentStatus === 'FULL_PAYMENT' ? await generateNextFullPaymentId() : null,
          customData: customDataStr,
          leadStatus: initialStatus,
          callStatus: 'UNTOUCHED',
          updateStatusDate: totalPayment > 0 ? new Date() : null,
          frozenLeadStatus: totalPayment >= 15999 ? initialStatus : null,
          frozenLeadLogStatus: totalPayment >= 15999 ? 'Fresh Log' : null,
          remark1: oldLeadDataToCopy?.remark1,
          remark2: oldLeadDataToCopy?.remark2,
          nextFollowUpDate: oldLeadDataToCopy?.nextFollowUpDate,
          whatsappSentAt: oldLeadDataToCopy?.whatsappSentAt
        }
      });

      if (oldLeadDataToCopy?.assignments && oldLeadDataToCopy.assignments.length > 0) {
        await prisma.assignment.createMany({
          data: oldLeadDataToCopy.assignments.map((a) => ({
            leadId: newLead.id,
            userId: a.userId,
            stage: a.stage
          }))
        });
      } else if (techUser) {
        await prisma.assignment.create({
          data: {
            leadId: newLead.id,
            userId: techUser.id,
            stage: 'FRESH_LOG'
          }
        });
      }

      return 'success';
      });
      if (outcome === 'success') successCount++;
      else if (outcome === 'duplicate') duplicateCount++;
      else errorCount++;
    } catch (err) {
      console.error(err);
      errorCount++;
    }
  }

  // Avoid doing revalidatePath in every chunk if it's too slow, but doing it here ensures the UI updates eventually.
  // Next.js tags the cache for invalidation, which shouldn't block severely.
  revalidatePath('/');
  revalidatePath('/sales');
  revalidatePath('/part-payment');
  revalidatePath('/full-payment');

  return { successCount, duplicateCount, errorCount };
}

export async function transferLeadWebinarAction(leadId: string, newWebinarId: string) {
  return withLeadTransaction(async () => {
    await requireLeadAccess(leadId, false);
    try {
      const oldLead = await prisma.lead.findUnique({ where: { id: leadId } })
      if (!oldLead) return { success: false, error: 'Lead not found' }
      if (oldLead.isTransferred) return { success: false, error: 'This lead has already been transferred' }
      const newWebinar = await prisma.webinarMaster.findUnique({ where: { id: newWebinarId } })
      if (!newWebinar) return { success: false, error: 'Select a valid webinar' }
      if (oldLead.webinarId === newWebinar.id || (!oldLead.webinarId && oldLead.webinarName === newWebinar.name)) {
        return { success: false, error: 'Select a different webinar' }
      }
      const uniqueId = await nextLeadId(newWebinar.id, newWebinar.name)
      await prisma.lead.create({
        data: {
          uniqueId,
          name: oldLead.name,
          mobileNumber: oldLead.mobileNumber,
          email: oldLead.email,
          webinarId: newWebinar.id,
          webinarName: newWebinar.name,
          whatsappJoined: oldLead.whatsappJoined,
          state: oldLead.state,
          paymentStatus: oldLead.paymentStatus || 'NO_PAYMENT',
          leadStatus: 'UNASSIGNED',
          callStatus: 'UNTOUCHED'
        }
      })
      await prisma.lead.update({ where: { id: leadId }, data: { leadStatus: 'CLOSED', isTransferred: true } })
      revalidatePath('/')
      revalidatePath('/sales')
      revalidatePath('/recovery')
      revalidatePath('/webinars')
      return { success: true }
    } catch (error) {
      console.error('Failed to transfer lead to new webinar:', error)
      return { success: false, error: 'Failed to transfer lead. Please try again.' }
    }
  });
}

export async function createSalesExecutiveLeadAction(input: {
  name: string
  mobileNumber: string
  email?: string
  webinarId?: string
  state?: string
}) {
  return withLeadTransaction(async () => {
    const actor = await requireSales()
    const name = (input.name || '').trim()
    const rawMobile = (input.mobileNumber || '').trim()
    const email = (input.email || '').trim() || null
    const state = (input.state || '').trim() || null

    if (!name) return { error: 'Lead name is required' }
    if (!rawMobile) return { error: 'Mobile number is required' }

    const hasLetters = /[a-zA-Z]/.test(rawMobile)
    const isValidPhone = /^\+?[0-9\s\-]+$/.test(rawMobile)
    const digits = rawMobile.replace(/\D/g, '')
    if (hasLetters || !isValidPhone || digits.length < 7) {
      return { error: 'Invalid Mobile Number: must contain at least 7 digits.' }
    }
    const mobileNumber = rawMobile.replace(/[\s\-]/g, '')

    const matchOR: import('@prisma/client').Prisma.LeadWhereInput[] = [
      { mobileNumber },
      { email: mobileNumber },
    ]
    if (email) {
      matchOR.push({ email: { equals: email, mode: 'insensitive' } })
      matchOR.push({ mobileNumber: email })
    }

    const existing = await prisma.lead.findFirst({
      where: {
        AND: [
          { OR: [{ currentModuleId: null }, { currentModuleId: { not: 'EXTRA_DIALER' } }] },
          { OR: matchOR }
        ]
      },
      include: {
        assignments: {
          include: {
            user: { select: { name: true, department: true } }
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    })

    if (existing) {
      const assignedNames = existing.assignments
        .map(a => a.user?.name)
        .filter((n): n is string => Boolean(n))
      return {
        duplicate: true as const,
        leadUniqueId: existing.uniqueId,
        webinarId: existing.webinarId || existing.webinarName || '-',
        assignedTo: assignedNames.length > 0 ? assignedNames.join(', ') : 'Unassigned'
      }
    }

    let resolvedWebinarId: string | null = (input.webinarId || '').trim() || null
    let resolvedWebinarName: string | null = null
    if (resolvedWebinarId) {
      const w = await prisma.webinarMaster.findFirst({
        where: { id: { equals: resolvedWebinarId, mode: 'insensitive' } }
      })
      if (!w) return { error: `Webinar ID "${resolvedWebinarId}" does not exist.` }
      resolvedWebinarId = w.id
      resolvedWebinarName = w.name
    }

    const uniqueId = await nextLeadId(resolvedWebinarId, resolvedWebinarName)
    const createdLead = await prisma.lead.create({
      data: {
        uniqueId,
        name,
        mobileNumber,
        email,
        webinarId: resolvedWebinarId,
        webinarName: resolvedWebinarName,
        state,
        paymentStatus: 'NO_PAYMENT',
        leadStatus: 'Fresh Lead',
        callStatus: 'UNTOUCHED',
        assignments: {
          create: {
            userId: actor.id,
            stage: 'FRESH_LOG'
          }
        }
      },
      include: {
        assignments: { include: { user: { select: { id: true, name: true, department: true, subTeam: true, mainDepartment: true } } } },
        callRecords: { orderBy: { createdAt: 'desc' }, take: 1 },
        upsells: { orderBy: { createdAt: 'asc' } }
      }
    })

    revalidatePath('/sales')
    revalidatePath('/')
    return { duplicate: false as const, lead: createdLead }
  })
}
