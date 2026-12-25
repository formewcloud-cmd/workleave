import {
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Filter,
  RefreshCw,
  Search,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api.ts';
import { formatHoursAsDays, formatThaiDateTime } from '../shared/leaveCalculator.ts';
import {
  EMPLOYMENT_TYPE_LABELS,
  LEAVE_STATUS_META,
  LEAVE_TYPE_META,
  type EmployeePublic,
  type EmploymentType,
  type LeaveBalanceItem,
  type LeaveRequestRecord,
  type LeaveStatus,
  type WorkSettings,
} from '../shared/leaveTypes.ts';

interface HRDashboardProps {
  settings: WorkSettings;
  onToast: (msg: string, tone?: 'success' | 'error') => void;
}

interface PendingApproverSummary {
  approverId: string;
  approverName: string;
  approverPosition: string;
  approverEmail: string;
  pendingCount: number;
  totalPendingHours: number;
  oldestCreatedAt: string;
  requestIds: string[];
}

interface EnrichedLeaveRequest extends LeaveRequestRecord {
  periodHours: number;
  currentApproverId: string | null;
  currentApproverName: string | null;
  currentApproverPosition: string | null;
  currentApproverEmail: string | null;
  primaryApproverId?: string | null;
  primaryApproverName?: string | null;
  latestActionAt?: string | null;
  latestActionComment?: string;
  pendingElapsedHours: number;
}

interface EmployeePeriodApproved {
  annualHours: number;
  personalHours: number;
  sickHours: number;
  totalHours: number;
}

interface HRApproverOption {
  id: string;
  name: string;
  pendingCount: number;
}

interface HROverviewResponse {
  period: {
    employmentType: 'all' | EmploymentType;
    dateFrom: string | null;
    dateTo: string | null;
    hasDateFilter: boolean;
  };
  summary: {
    totalEmployees: number;
    monthlyCount: number;
    dailyCount: number;
    pendingCount: number;
    approvedCount: number;
    rejectedCount: number;
    totalApprovedHours: number;
    overQuotaEmployeeCount?: number;
    totalPersonalOverQuotaHours?: number;
  };
  departments?: string[];
  approvers?: HRApproverOption[];
  pendingByApprover: PendingApproverSummary[];
  requests: EnrichedLeaveRequest[];
  employeeSummaries: Array<{
    employee: EmployeePublic;
    balances: LeaveBalanceItem[];
    periodApproved: EmployeePeriodApproved;
  }>;
}

function formatDateInput(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatElapsedThai(hours: number): string {
  if (hours < 24) return `รอ ${hours} ชม.`;
  const days = Math.floor(hours / 24);
  const rem = hours % 24;
  return rem > 0 ? `รอ ${days} วัน ${rem} ชม.` : `รอ ${days} วัน`;
}

function downloadCsvFile(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const esc = (v: string | number) => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function HRDashboard({ settings, onToast }: HRDashboardProps) {
  const [data, setData] = useState<HROverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [viewSection, setViewSection] = useState<'tracking' | 'balances'>('tracking');

  const [employmentTypeFilter, setEmploymentTypeFilter] = useState<'all' | EmploymentType>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [statusFilter, setStatusFilter] = useState<'pending' | 'all' | LeaveStatus>('pending');
  const [approverFilter, setApproverFilter] = useState<string>('all');
  const [deptFilter, setDeptFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyOverQuota, setOnlyOverQuota] = useState(false);

  const [attachmentPreview, setAttachmentPreview] = useState<{
    fileName: string;
    mimeType: string;
    dataUrl: string;
  } | null>(null);

  const loadOverview = async (
    nextType = employmentTypeFilter,
    nextFrom = dateFrom,
    nextTo = dateTo
  ) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (nextType !== 'all') params.set('employmentType', nextType);
      if (nextFrom) params.set('dateFrom', nextFrom);
      if (nextTo) params.set('dateTo', nextTo);
      const qs = params.toString();
      const res = await apiFetch<HROverviewResponse>(`/api/hr/overview${qs ? `?${qs}` : ''}`);
      setData(res);
    } catch (err: any) {
      onToast(err?.message || 'โหลดข้อมูลภาพรวม HR ไม่สำเร็จ', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview(employmentTypeFilter, dateFrom, dateTo);
  }, [employmentTypeFilter, dateFrom, dateTo]);

  const applyPreset = (preset: 'all' | 'this_month' | 'last_month' | 'cutoff_26_25' | 'this_year') => {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();

    if (preset === 'all') {
      setDateFrom('');
      setDateTo('');
      return;
    }
    if (preset === 'this_month') {
      setDateFrom(formatDateInput(new Date(y, m, 1)));
      setDateTo(formatDateInput(new Date(y, m + 1, 0)));
      return;
    }
    if (preset === 'last_month') {
      setDateFrom(formatDateInput(new Date(y, m - 1, 1)));
      setDateTo(formatDateInput(new Date(y, m, 0)));
      return;
    }
    if (preset === 'cutoff_26_25') {
      // Standard Thai daily payroll cycle: 26th of previous month to 25th of current month
      const endDate = now.getDate() >= 26 ? new Date(y, m + 1, 25) : new Date(y, m, 25);
      const startDate = new Date(endDate.getFullYear(), endDate.getMonth() - 1, 26);
      setDateFrom(formatDateInput(startDate));
      setDateTo(formatDateInput(endDate));
      return;
    }
    if (preset === 'this_year') {
      setDateFrom(`${y}-01-01`);
      setDateTo(`${y}-12-31`);
    }
  };

  const handleOpenAttachment = async (reqId: string, attachmentId?: string) => {
    try {
      const qs = attachmentId ? `?attachmentId=${encodeURIComponent(attachmentId)}` : '';
      const att = await apiFetch<{ fileName: string; mimeType: string; dataUrl: string }>(
        `/api/leaves/${reqId}/attachment${qs}`
      );
      setAttachmentPreview(att);
    } catch (err: any) {
      onToast(err?.message || 'ไม่สามารถเปิดไฟล์แนบได้', 'error');
    }
  };

  const buildFileSuffix = () => {
    const groupSlug = employmentTypeFilter === 'all' ? 'all' : employmentTypeFilter;
    const deptSlug = deptFilter === 'all' ? '' : `-${deptFilter}`;
    const rangeSlug =
      dateFrom || dateTo
        ? `${dateFrom || 'start'}_to_${dateTo || 'now'}`
        : `asof-${new Date().toISOString().slice(0, 10)}`;
    return `${groupSlug}${deptSlug}-${rangeSlug}`;
  };

  const toDays = (hours: number) =>
    Math.round((hours / Math.max(1, settings.hoursPerDay || 8)) * 100) / 100;

  const filterRequestsList = (list: EnrichedLeaveRequest[]) =>
    list.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (deptFilter !== 'all' && r.employeeDepartment !== deptFilter) return false;
      if (approverFilter !== 'all') {
        const hitApprover =
          r.currentApproverId === approverFilter ||
          r.primaryApproverId === approverFilter ||
          (r.logs || []).some(
            (l) =>
              (l.action === 'approved' || l.action === 'rejected') &&
              l.approverId === approverFilter
          );
        if (!hitApprover) return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hit =
          r.id.toLowerCase().includes(q) ||
          r.employeeId.toLowerCase().includes(q) ||
          r.employeeName.toLowerCase().includes(q) ||
          r.employeeDepartment.toLowerCase().includes(q) ||
          (r.currentApproverName || r.primaryApproverName || '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });

  const filterEmployeeSummariesList = (list: HROverviewResponse['employeeSummaries']) =>
    list.filter(({ employee: emp, balances }) => {
      if (deptFilter !== 'all' && emp.department !== deptFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hit =
          emp.id.toLowerCase().includes(q) ||
          emp.fullName.toLowerCase().includes(q) ||
          emp.department.toLowerCase().includes(q) ||
          emp.position.toLowerCase().includes(q);
        if (!hit) return false;
      }
      if (onlyOverQuota) {
        const p = balances.find((b) => b.type === 'personal');
        return Boolean(p && (p.remainingHours < 0 || p.usedOverQuotaHours > 0));
      }
      return true;
    });

  const handleExportSummaryCsv = () => {
    if (!data) return;
    const rowsToExport = filterEmployeeSummariesList(data.employeeSummaries);
    if (rowsToExport.length === 0) {
      onToast('ไม่มีข้อมูลพนักงานสำหรับส่งออกตามตัวกรองปัจจุบัน', 'error');
      return;
    }

    const headers = [
      'รหัสพนักงาน',
      'ชื่อ-นามสกุล',
      'ประเภทพนักงาน',
      'แผนก',
      'ตำแหน่ง',
      'ลาพักร้อน_อนุมัติในช่วงที่เลือก(ชม.)',
      'ลาพักร้อน_อนุมัติในช่วงที่เลือก(วัน)',
      'ลากิจ_อนุมัติในช่วงที่เลือก(ชม.)',
      'ลากิจ_อนุมัติในช่วงที่เลือก(วัน)',
      'ลาป่วย_อนุมัติในช่วงที่เลือก(ชม.)',
      'ลาป่วย_อนุมัติในช่วงที่เลือก(วัน)',
      'รวมลาอนุมัติในช่วงที่เลือก(ชม.)',
      'รวมลาอนุมัติในช่วงที่เลือก(วัน)',
      'พักร้อน_สิทธิ์ทั้งปี(ชม.)',
      'พักร้อน_คงเหลือ(ชม.)',
      'ลากิจ_สิทธิ์ทั้งปี(ชม.)',
      'ลากิจ_คงเหลือ(ชม.)',
      'ลากิจเกินโควตา_หักค่าจ้าง(ชม.)',
      'ลาป่วย_สิทธิ์ทั้งปี(ชม.)',
      'ลาป่วย_คงเหลือ(ชม.)',
    ];

    const rows = rowsToExport.map(({ employee: emp, balances, periodApproved }) => {
      const ann = balances.find((b) => b.type === 'annual')!;
      const per = balances.find((b) => b.type === 'personal')!;
      const sck = balances.find((b) => b.type === 'sick')!;
      const empType: EmploymentType = emp.employmentType === 'daily' ? 'daily' : 'monthly';
      return [
        emp.id,
        emp.fullName,
        EMPLOYMENT_TYPE_LABELS[empType],
        emp.department,
        emp.position,
        periodApproved.annualHours,
        toDays(periodApproved.annualHours),
        periodApproved.personalHours,
        toDays(periodApproved.personalHours),
        periodApproved.sickHours,
        toDays(periodApproved.sickHours),
        periodApproved.totalHours,
        toDays(periodApproved.totalHours),
        ann.quotaHours,
        ann.remainingHours,
        per.quotaHours,
        per.remainingHours,
        per.usedOverQuotaHours,
        sck.quotaHours,
        sck.remainingHours,
      ];
    });

    const filename = `workleave-summary-${buildFileSuffix()}.csv`;
    downloadCsvFile(filename, headers, rows);
    onToast(`ส่งออกไฟล์ CSV สรุปรายคน (${rowsToExport.length} คน) เรียบร้อยแล้ว`);
  };

  const handleExportRequestsCsv = () => {
    if (!data) return;
    const rowsToExport = filterRequestsList(data.requests);

    if (rowsToExport.length === 0) {
      onToast('ไม่มีรายการใบลาสำหรับส่งออกตามตัวกรองปัจจุบัน', 'error');
      return;
    }

    const headers = [
      'รหัสใบลา',
      'รหัสพนักงาน',
      'ชื่อ-นามสกุล',
      'ประเภทพนักงาน',
      'แผนก',
      'ตำแหน่ง',
      'ประเภทการลา',
      'วันเวลาเริ่ม',
      'วันเวลาสิ้นสุด',
      'ชั่วโมงเต็มใบลา',
      'ชั่วโมงในช่วงที่เลือก',
      'จำนวนวันในช่วงที่เลือก',
      'จำนวนวันเต็มใบลา',
      'สถานะ',
      'ผู้อนุมัติ',
      'วันที่ส่งคำขอ',
      'วันที่ดำเนินการล่าสุด',
      'หมายเหตุผู้อนุมัติ',
      'เหตุผล',
    ];

    const rows = rowsToExport.map((r) => {
      const empType: EmploymentType = r.employmentType === 'daily' ? 'daily' : 'monthly';
      return [
        r.id,
        r.employeeId,
        r.employeeName,
        EMPLOYMENT_TYPE_LABELS[empType],
        r.employeeDepartment,
        r.employeePosition,
        LEAVE_TYPE_META[r.leaveType].label,
        r.startDatetime,
        r.endDatetime,
        r.totalHours,
        r.periodHours,
        toDays(r.periodHours),
        r.totalDays,
        LEAVE_STATUS_META[r.status].label,
        r.currentApproverName || r.primaryApproverName || r.chainSnapshot[0]?.approverName || '-',
        r.createdAt ? formatThaiDateTime(r.createdAt) : '-',
        r.latestActionAt ? formatThaiDateTime(r.latestActionAt) : '-',
        r.latestActionComment || '',
        r.reason,
      ];
    });

    const filename = `workleave-requests-${buildFileSuffix()}.csv`;
    downloadCsvFile(filename, headers, rows);
    onToast(`ส่งออกไฟล์ CSV รายการใบลา (${rowsToExport.length} รายการ) เรียบร้อยแล้ว`);
  };

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <div className="h-20 animate-pulse rounded-xl bg-slate-200/70" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl bg-slate-200/70" />
          ))}
        </div>
        <div className="h-72 animate-pulse rounded-xl bg-slate-200/70" />
      </div>
    );
  }

  if (!data) return null;

  const hasDateFilter = Boolean(dateFrom || dateTo);

  const filteredRequests = filterRequestsList(data.requests);
  const filteredSummaries = filterEmployeeSummariesList(data.employeeSummaries);
  const deptOptions =
    data.departments && data.departments.length > 0
      ? data.departments
      : Array.from(new Set(data.employeeSummaries.map((s) => s.employee.department))).sort((a, b) =>
          a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' })
        );
  const approverOptions: HRApproverOption[] =
    data.approvers && data.approvers.length > 0
      ? data.approvers
      : data.pendingByApprover.map((a) => ({
          id: a.approverId,
          name: a.approverName,
          pendingCount: a.pendingCount,
        }));

  const periodLabel = hasDateFilter
    ? `${dateFrom || 'เริ่มต้น'} ถึง ${dateTo || 'ปัจจุบัน'}`
    : 'ทั้งปี / ข้อมูลทั้งหมด';

  return (
    <div className="space-y-6">
      {/* 0. Global HR Group & Date Range Filter Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          {/* Employment Type Selector */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              กลุ่มพนักงาน (Employment Type)
            </div>
            <div className="inline-flex rounded-lg bg-slate-100 p-1">
              {(
                [
                  { id: 'all', label: `ทั้งหมด (${data.summary.monthlyCount + data.summary.dailyCount})` },
                  { id: 'monthly', label: `รายเดือน (${data.summary.monthlyCount})` },
                  { id: 'daily', label: `รายวัน (${data.summary.dailyCount})` },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setEmploymentTypeFilter(opt.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    employmentTypeFilter === opt.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Date Range + Quick Presets */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <Calendar className="h-3.5 w-3.5 text-blue-700" />
                <span>ช่วงเวลาดึงข้อมูล / Export CSV (ตัดเฉพาะชั่วโมงทำงานในช่วงที่เลือก)</span>
              </span>
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    { id: 'all', label: 'ทั้งหมด' },
                    { id: 'this_month', label: 'เดือนนี้' },
                    { id: 'last_month', label: 'เดือนที่แล้ว' },
                    { id: 'cutoff_26_25', label: 'รอบ 26–25' },
                    { id: 'this_year', label: 'ทั้งปี' },
                  ] as const
                ).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyPreset(p.id)}
                    className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                aria-label="ตั้งแต่วันที่"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
              />
              <span className="text-xs text-slate-400">ถึง</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                aria-label="ถึงวันที่"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
              />
              {hasDateFilter && (
                <button
                  type="button"
                  onClick={() => applyPreset('all')}
                  className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
                >
                  ล้างช่วงวัน
                </button>
              )}
              <button
                type="button"
                onClick={handleExportSummaryCsv}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                <span>CSV สรุปรายคน</span>
              </button>
              <button
                type="button"
                onClick={handleExportRequestsCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                <span>CSV รายการใบลา</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 1. Organization KPI Overview */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">รายการค้างอนุมัติ</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-3xl font-semibold text-amber-600 tabular-nums">
              {data.summary.pendingCount}
            </span>
            <span className="text-xs text-slate-500">ใบลาในช่วงที่เลือก</span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">อนุมัติแล้ว ({hasDateFilter ? 'ช่วงที่เลือก' : 'ทั้งหมด'})</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-3xl font-semibold text-emerald-700 tabular-nums">
              {data.summary.approvedCount}
            </span>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              ({data.summary.totalApprovedHours} ชม.)
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">ไม่อนุมัติ</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-3xl font-semibold text-slate-900 tabular-nums">
              {data.summary.rejectedCount}
            </span>
            <span className="text-xs text-slate-500">รายการ</span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">
            บุคลากร ({employmentTypeFilter === 'all' ? 'ทั้งหมด' : EMPLOYMENT_TYPE_LABELS[employmentTypeFilter]})
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-3xl font-semibold text-slate-900 tabular-nums">
              {data.summary.totalEmployees}
            </span>
            <span className="text-xs text-slate-500">คน</span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            setViewSection('balances');
            setOnlyOverQuota(true);
          }}
          className={`rounded-xl border p-5 text-left transition-colors ${
            (data.summary.overQuotaEmployeeCount || 0) > 0
              ? 'border-rose-200 bg-rose-50/40 hover:bg-rose-50'
              : 'border-slate-200 bg-white hover:bg-slate-50'
          }`}
        >
          <div className="text-xs font-medium text-slate-600">ลากิจเกินโควตา (ทั้งปี)</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              className={`font-mono text-3xl font-semibold tabular-nums ${
                (data.summary.overQuotaEmployeeCount || 0) > 0 ? 'text-rose-700' : 'text-slate-900'
              }`}
            >
              {data.summary.overQuotaEmployeeCount ?? 0}
            </span>
            <span className="font-mono text-xs text-rose-700 tabular-nums">
              คน ({data.summary.totalPersonalOverQuotaHours ?? 0} ชม.)
            </span>
          </div>
        </button>
      </div>

      {/* 2. Pending By Approver Follow-up Panel */}
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
              <UserCheck className="h-4 w-4 text-blue-700" />
              <span>สรุปรายการค้างอนุมัติแยกตามผู้อนุมัติ</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              HR ใช้ติดตามว่าผู้อนุมัติท่านใดมีใบลาค้างพิจารณาอยู่ ({periodLabel})
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>อัปเดตข้อมูล</span>
          </button>
        </div>

        {data.pendingByApprover.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-emerald-700">
            <CheckCircle2 className="h-4 w-4" />
            <span>ไม่มีรายการค้างอนุมัติตามตัวกรองที่เลือกในขณะนี้</span>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
            {data.pendingByApprover.map((app) => {
              const isSelected = approverFilter === app.approverId;
              return (
                <div
                  key={app.approverId}
                  className={`flex flex-col justify-between rounded-lg border p-4 transition-colors ${
                    isSelected ? 'border-blue-600 bg-blue-50/40' : 'border-slate-200 bg-slate-50/50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="font-mono text-xs font-semibold text-blue-700">
                        {app.approverId} · {app.approverPosition}
                      </div>
                      <div className="mt-0.5 text-sm font-semibold text-slate-900">
                        {app.approverName}
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="font-mono text-2xl font-semibold text-amber-600 tabular-nums">
                        {app.pendingCount}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        ค้างอนุมัติ ({app.totalPendingHours} ชม.)
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-3">
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                      ใบลาที่ค้าง: {app.requestIds.join(', ')}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setViewSection('tracking');
                        setStatusFilter('pending');
                        setApproverFilter(isSelected ? 'all' : app.approverId);
                      }}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                        isSelected
                          ? 'border-blue-700 bg-blue-700 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {isSelected ? 'แสดงทั้งหมด' : 'ดูรายการที่ค้าง'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. Section Switcher: Leave Follow-up Table vs Employee Summary */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setViewSection('tracking')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                viewSection === 'tracking'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              <span>ติดตามรายการใบลา ({data.requests.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setViewSection('balances')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                viewSection === 'balances'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              <span>สรุปวันลาคงเหลือรายบุคคล ({data.employeeSummaries.length})</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ค้นหารหัส ชื่อ แผนก..."
                className="rounded-lg border border-slate-200 py-1.5 pl-8 pr-3 text-xs focus:border-blue-600 focus:outline-none"
              />
            </div>

            <select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              aria-label="กรองตามแผนก"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">แผนกทั้งหมด</option>
              {deptOptions.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>

            {viewSection === 'tracking' ? (
              <>
                <div className="relative flex items-center">
                  <Filter className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400" />
                  <select
                    value={approverFilter}
                    onChange={(e) => setApproverFilter(e.target.value)}
                    aria-label="กรองตามผู้อนุมัติ"
                    className="rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-7 text-xs text-slate-700"
                  >
                    <option value="all">ผู้อนุมัติทั้งหมด</option>
                    {approverOptions.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                        {a.pendingCount > 0 ? ` (ค้าง ${a.pendingCount})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                  {(
                    [
                      { id: 'pending', label: 'ค้างอนุมัติ' },
                      { id: 'all', label: 'ทั้งหมด' },
                      { id: 'approved', label: 'อนุมัติแล้ว' },
                      { id: 'rejected', label: 'ไม่อนุมัติ' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setStatusFilter(tab.id)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                        statusFilter === tab.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setOnlyOverQuota((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  onlyOverQuota
                    ? 'border-rose-600 bg-rose-600 text-white'
                    : 'border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100'
                }`}
              >
                <Filter className="h-3.5 w-3.5" />
                <span>
                  เฉพาะผู้ลากิจเกินโควตา (หักค่าจ้าง) ·{' '}
                  {
                    data.employeeSummaries.filter((item) => {
                      const p = item.balances.find((b) => b.type === 'personal');
                      return Boolean(p && (p.remainingHours < 0 || p.usedOverQuotaHours > 0));
                    }).length
                  }{' '}
                  คน
                </span>
              </button>
            )}
          </div>
        </div>

        {viewSection === 'tracking' ? (
          filteredRequests.length === 0 ? (
            <div className="px-6 py-12 text-center text-xs text-slate-500">
              ไม่พบรายการใบลาตามตัวกรองที่เลือก
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <th className="px-5 py-3">รหัสใบลา</th>
                    <th className="px-4 py-3">พนักงานผู้ขอลา</th>
                    <th className="px-4 py-3">กลุ่ม</th>
                    <th className="px-4 py-3">ประเภท</th>
                    <th className="px-4 py-3">ช่วงวันและเวลา</th>
                    <th className="px-4 py-3 text-right">
                      {hasDateFilter ? 'ชม.ในช่วงนี้ (เต็มใบ)' : 'ระยะเวลา'}
                    </th>
                    <th className="px-4 py-3">ผู้อนุมัติที่รับผิดชอบ</th>
                    <th className="px-5 py-3">สถานะ / ระยะเวลาค้าง</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredRequests.map((r) => {
                    const tMeta = LEAVE_TYPE_META[r.leaveType];
                    const sMeta = LEAVE_STATUS_META[r.status];
                    const approverStep = r.chainSnapshot[0];
                    const empType: EmploymentType = r.employmentType === 'daily' ? 'daily' : 'monthly';
                    const isProrated = hasDateFilter && r.periodHours !== r.totalHours;
                    return (
                      <tr key={r.id} className="hover:bg-slate-50">
                        <td className="px-5 py-3 font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          <div>{r.id}</div>
                          {r.hasAttachment && (
                            <div className="mt-1 flex flex-col items-start gap-0.5">
                              {r.attachments && r.attachments.length > 0 ? (
                                r.attachments.map((att, idx) => (
                                  <button
                                    key={att.id}
                                    type="button"
                                    onClick={() => void handleOpenAttachment(r.id, att.id)}
                                    className="inline-flex items-center gap-1 text-[11px] font-normal text-blue-700 hover:underline"
                                  >
                                    <FileText className="h-3 w-3" />
                                    {r.attachments.length > 1 ? `ไฟล์ ${idx + 1}: ${att.fileName}` : 'ดูไฟล์แนบ'}
                                  </button>
                                ))
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => void handleOpenAttachment(r.id)}
                                  className="inline-flex items-center gap-1 text-[11px] font-normal text-blue-700 hover:underline"
                                >
                                  <FileText className="h-3 w-3" /> ดูไฟล์แนบ
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">{r.employeeName}</div>
                          <div className="text-slate-500">
                            {r.employeeId} · {r.employeeDepartment}
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`inline-flex rounded px-2 py-0.5 text-[11px] font-medium ${
                              empType === 'daily'
                                ? 'bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200'
                                : 'bg-blue-50 text-blue-800 ring-1 ring-inset ring-blue-200'
                            }`}
                          >
                            {EMPLOYMENT_TYPE_LABELS[empType]}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className={`font-semibold ${tMeta.color}`}>{tMeta.label}</span>
                          {r.leaveType === 'personal' &&
                            r.requesterPersonalBalance &&
                            r.requesterPersonalBalance.remainingHours < 0 && (
                              <div className="mt-0.5 font-mono text-[11px] font-medium text-rose-700 tabular-nums">
                                เกินโควตา ({r.requesterPersonalBalance.remainingHours} ชม.)
                              </div>
                            )}
                        </td>
                        <td className="px-4 py-3 text-slate-700 tabular-nums">
                          <div>{formatThaiDateTime(r.startDatetime)}</div>
                          <div className="text-slate-400">ถึง {formatThaiDateTime(r.endDatetime)}</div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-slate-900 tabular-nums whitespace-nowrap">
                          <div className="font-semibold">
                            {hasDateFilter ? `${r.periodHours} ชม.` : `${r.totalHours} ชม.`}
                          </div>
                          <div className="text-slate-400">
                            {isProrated ? `(เต็มใบ ${r.totalHours} ชม.)` : `${r.totalDays} วัน`}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          {r.currentApproverName ? (
                            <div>
                              <div className="font-medium text-slate-900">{r.currentApproverName}</div>
                              <div className="font-mono text-[11px] text-slate-500">
                                {r.currentApproverId} · {r.currentApproverPosition}
                              </div>
                            </div>
                          ) : approverStep ? (
                            <span className="text-slate-500">{approverStep.approverName}</span>
                          ) : (
                            '-'
                          )}
                        </td>
                        <td className="px-5 py-3 whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1.5 font-semibold ${sMeta.textClass}`}>
                            <span className={`h-1.5 w-1.5 rounded-full ${sMeta.dotClass}`} />
                            {sMeta.label}
                          </span>
                          {r.status === 'pending' && (
                            <div className="mt-0.5 font-mono text-[11px] text-amber-700 tabular-nums">
                              {formatElapsedThai(r.pendingElapsedHours)}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="px-5 py-3">รหัส</th>
                  <th className="px-4 py-3">ชื่อ-นามสกุล</th>
                  <th className="px-4 py-3">กลุ่ม</th>
                  <th className="px-4 py-3">แผนก / ตำแหน่ง</th>
                  {hasDateFilter && (
                    <th className="px-4 py-3 text-right">อนุมัติในช่วงที่เลือก</th>
                  )}
                  <th className="px-4 py-3 text-right">ลาพักร้อน (ใช้ / คงเหลือ)</th>
                  <th className="px-4 py-3 text-right">ลากิจ (ใช้ / คงเหลือ)</th>
                  <th className="px-4 py-3 text-right">ลาป่วย (ใช้ / คงเหลือ)</th>
                  <th className="px-5 py-3 text-right">ลากิจเกินโควตา (หักค่าจ้าง)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(() => {
                  const rows = filteredSummaries;
                  if (rows.length === 0) {
                    return (
                      <tr>
                        <td colSpan={hasDateFilter ? 9 : 8} className="px-5 py-10 text-center text-xs text-slate-500">
                          ไม่พบข้อมูลพนักงานตามตัวกรองที่เลือก
                        </td>
                      </tr>
                    );
                  }
                  return rows.map(({ employee: emp, balances, periodApproved }) => {
                    const ann = balances.find((b) => b.type === 'annual')!;
                    const per = balances.find((b) => b.type === 'personal')!;
                    const sck = balances.find((b) => b.type === 'sick')!;
                    const empType: EmploymentType = emp.employmentType === 'daily' ? 'daily' : 'monthly';
                    const pendingOverOnly = Math.max(
                      0,
                      Math.round((per.overQuotaHours - per.usedOverQuotaHours) * 100) / 100
                    );
                    return (
                      <tr key={emp.id} className="hover:bg-slate-50">
                        <td className="px-5 py-3 font-mono font-semibold text-slate-900">{emp.id}</td>
                        <td className="px-4 py-3 font-medium text-slate-900">{emp.fullName}</td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`inline-flex rounded px-2 py-0.5 text-[11px] font-medium ${
                              empType === 'daily'
                                ? 'bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200'
                                : 'bg-blue-50 text-blue-800 ring-1 ring-inset ring-blue-200'
                            }`}
                          >
                            {EMPLOYMENT_TYPE_LABELS[empType]}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {emp.department} · {emp.position}
                        </td>
                        {hasDateFilter && (
                          <td className="px-4 py-3 text-right font-mono tabular-nums">
                            <div className="font-semibold text-slate-900">
                              {periodApproved.totalHours}h
                            </div>
                            <div className="text-[11px] text-slate-500">
                              พ:{periodApproved.annualHours} · ก:{periodApproved.personalHours} · ป:{periodApproved.sickHours}
                            </div>
                          </td>
                        )}
                        <td className="px-4 py-3 text-right font-mono tabular-nums">
                          <span className="text-slate-600">{ann.usedHours}h</span>
                          <span className="mx-1 text-slate-300">/</span>
                          <span className="font-semibold text-blue-700">
                            {ann.remainingHours}h ({formatHoursAsDays(ann.remainingHours, settings.hoursPerDay)})
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">
                          <span className="text-slate-600">{per.usedHours}h</span>
                          <span className="mx-1 text-slate-300">/</span>
                          <span
                            className={`font-semibold ${
                              per.remainingHours < 0 ? 'text-rose-700' : 'text-amber-700'
                            }`}
                          >
                            {per.remainingHours}h ({formatHoursAsDays(per.remainingHours, settings.hoursPerDay)})
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">
                          <span className="text-slate-600">{sck.usedHours}h</span>
                          <span className="mx-1 text-slate-300">/</span>
                          <span className="font-semibold text-emerald-700">
                            {sck.remainingHours}h ({formatHoursAsDays(sck.remainingHours, settings.hoursPerDay)})
                          </span>
                        </td>
                        <td className="px-5 py-3 text-right font-mono tabular-nums">
                          {per.usedOverQuotaHours > 0 ? (
                            <div>
                              <div className="font-semibold text-rose-700">
                                เกิน {per.usedOverQuotaHours}h (
                                {formatHoursAsDays(per.usedOverQuotaHours, settings.hoursPerDay)})
                              </div>
                              {pendingOverOnly > 0 && (
                                <div className="text-[11px] text-amber-700">
                                  รออนุมัติเพิ่ม {pendingOverOnly}h
                                </div>
                              )}
                            </div>
                          ) : per.overQuotaHours > 0 ? (
                            <span className="font-medium text-amber-700">
                              รออนุมัติเกิน {per.overQuotaHours}h
                            </span>
                          ) : (
                            <span className="text-slate-400">ปกติ</span>
                          )}
                        </td>
                      </tr>
                    );
                  });
                })()}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Attachment Preview Lightbox */}
      {attachmentPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-3xl rounded-xl border border-slate-200 bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <span className="truncate text-sm font-semibold text-slate-900">
                เอกสารแนบ: {attachmentPreview.fileName}
              </span>
              <button
                type="button"
                onClick={() => setAttachmentPreview(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 flex max-h-[70vh] items-center justify-center overflow-auto rounded-lg bg-slate-100 p-3">
              {attachmentPreview.mimeType.startsWith('image/') ? (
                <img
                  src={attachmentPreview.dataUrl}
                  alt={attachmentPreview.fileName}
                  className="max-h-[65vh] rounded object-contain"
                />
              ) : (
                <iframe
                  src={attachmentPreview.dataUrl}
                  title={attachmentPreview.fileName}
                  className="h-[65vh] w-full rounded bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
