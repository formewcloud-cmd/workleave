export type LeaveType = 'annual' | 'personal' | 'sick';

export type EmployeeRole = 'employee' | 'approver' | 'hr' | 'admin';

export type EmploymentType = 'monthly' | 'daily';

export type LeaveStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface EmployeePublic {
  id: string;
  fullName: string;
  position: string;
  department: string;
  role: EmployeeRole;
  employmentType: EmploymentType;
  email: string;
  lineUserId: string;
  annualQuotaHours: number;
  personalQuotaHours: number;
  sickQuotaHours: number;
  active: boolean;
  createdAt: string;
}

export interface LeaveBalanceItem {
  type: LeaveType;
  label: string;
  quotaHours: number;
  usedHours: number;
  pendingHours: number;
  remainingHours: number;
  overQuotaHours: number;
  usedOverQuotaHours: number;
}

export interface ApprovalStep {
  stepOrder: number;
  approverId: string;
  approverName: string;
  approverPosition: string;
  approverEmail: string;
  label: string;
}

export interface ApprovalChain {
  id: string;
  name: string;
  scopeType: 'default' | 'department' | 'position' | 'employee';
  scopeValue: string;
  steps: ApprovalStep[];
  updatedAt: string;
}

export interface WorkSettings {
  companyName: string;
  workStart: string;
  workEnd: string;
  breakStart: string;
  breakEnd: string;
  hoursPerDay: number;
  workingDays: number[];
  saturdayHalfDayEnabled: boolean;
  saturdayWorkStart: string;
  saturdayWorkEnd: string;
  defaultAnnualDays: number;
  defaultPersonalDays: number;
  defaultSickDays: number;
  allowOverQuotaPersonal: boolean;
  sheetsSpreadsheetId: string;
  sheetsSpreadsheetTitle: string;
  sheetsAutoSync: boolean;
  sheetsLastSyncedAt: string | null;
  lineEnabled: boolean;
  lineChannelToken: string;
  lineDefaultTargetId: string;
  lineWebhookUrl: string;
  emailEnabled: boolean;
  emailSenderLabel: string;
  departmentCodes: string[];
}

export interface Holiday {
  id: string;
  date: string;
  name: string;
}

export interface ApprovalLog {
  id: string;
  requestId: string;
  stepOrder: number;
  approverId: string;
  approverName: string;
  action: 'submitted' | 'approved' | 'rejected' | 'cancelled' | 'edited';
  comment: string;
  actedAt: string;
}

export interface LeaveAttachmentMeta {
  id: string;
  fileName: string;
  mimeType: string;
  createdAt: string;
}

export interface LeaveRequestRecord {
  id: string;
  employeeId: string;
  employeeName: string;
  employeePosition: string;
  employeeDepartment: string;
  employmentType?: EmploymentType;
  leaveType: LeaveType;
  startDatetime: string;
  endDatetime: string;
  totalHours: number;
  totalDays: number;
  reason: string;
  attachmentName: string | null;
  attachmentMime: string | null;
  hasAttachment: boolean;
  attachments: LeaveAttachmentMeta[];
  status: LeaveStatus;
  currentStep: number;
  totalSteps: number;
  chainSnapshot: ApprovalStep[];
  logs: ApprovalLog[];
  requesterPersonalBalance?: LeaveBalanceItem | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationLogRecord {
  id: string;
  requestId: string;
  channel: 'line' | 'email' | 'in_app';
  recipientId: string;
  recipientTarget: string;
  subject: string;
  messagePreview: string;
  status: 'sent' | 'queued_needs_google_auth' | 'simulated_no_token' | 'failed';
  errorMessage: string | null;
  createdAt: string;
}

export interface SyncQueueStatus {
  pendingCount: number;
  lastSyncedAt: string | null;
  recentItems: Array<{
    id: string;
    eventType: string;
    status: string;
    createdAt: string;
    syncedAt: string | null;
    errorMessage: string | null;
  }>;
}

export const LEAVE_TYPE_META: Record<
  LeaveType,
  { label: string; shortLabel: string; color: string; bg: string; border: string }
> = {
  annual: {
    label: 'ลาพักร้อน',
    shortLabel: 'พักร้อน',
    color: 'text-blue-700',
    bg: 'bg-blue-50',
    border: 'border-blue-200',
  },
  personal: {
    label: 'ลากิจ',
    shortLabel: 'ลากิจ',
    color: 'text-amber-700',
    bg: 'bg-amber-50',
    border: 'border-amber-200',
  },
  sick: {
    label: 'ลาป่วย',
    shortLabel: 'ลาป่วย',
    color: 'text-emerald-700',
    bg: 'bg-emerald-50',
    border: 'border-emerald-200',
  },
};

export const LEAVE_STATUS_META: Record<
  LeaveStatus,
  { label: string; textClass: string; dotClass: string }
> = {
  pending: {
    label: 'รออนุมัติ',
    textClass: 'text-amber-700',
    dotClass: 'bg-amber-500',
  },
  approved: {
    label: 'อนุมัติแล้ว',
    textClass: 'text-emerald-700',
    dotClass: 'bg-emerald-600',
  },
  rejected: {
    label: 'ไม่อนุมัติ',
    textClass: 'text-red-700',
    dotClass: 'bg-red-600',
  },
  cancelled: {
    label: 'ยกเลิกแล้ว',
    textClass: 'text-slate-500',
    dotClass: 'bg-slate-400',
  },
};

export const ROLE_LABELS: Record<EmployeeRole, string> = {
  employee: 'พนักงาน',
  approver: 'หัวหน้างาน / ผู้อนุมัติ',
  hr: 'ฝ่ายบุคคล (HR)',
  admin: 'ผู้ดูแลระบบ (Admin)',
};

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  monthly: 'รายเดือน',
  daily: 'รายวัน',
};

export const DEFAULT_DEPARTMENT_CODES: string[] = [
  'EN',
  'FG',
  'FM',
  'HR',
  'IT',
  'LAB',
  'MD',
  'MT',
  'PD',
  'PKG-1',
  'PKG-2',
  'QC',
  'RM',
  'SF',
  'TR',
];

export function normalizeDepartmentCodes(list: Array<string | null | undefined>): string[] {
  const seen = new Map<string, string>();
  for (const raw of list) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, clean);
    }
  }
  return Array.from(seen.values()).sort((a, b) =>
    a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' })
  );
}

