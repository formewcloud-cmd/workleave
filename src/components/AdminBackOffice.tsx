import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  ExternalLink,
  FileSpreadsheet,
  GitBranch,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { apiFetch } from '../lib/api.ts';
import {
  getGoogleAccessToken,
  googleLogout,
  googleSignIn,
} from '../lib/googleAuth.ts';
import { downloadEmployeeCsvTemplate, parseEmployeeCsvText } from '../shared/csvImport.ts';
import {
  DEFAULT_DEPARTMENT_CODES,
  EMPLOYMENT_TYPE_LABELS,
  ROLE_LABELS,
  normalizeDepartmentCodes,
  type ApprovalChain,
  type EmployeePublic,
  type EmployeeRole,
  type EmploymentType,
  type Holiday,
  type SyncQueueStatus,
  type WorkSettings,
} from '../shared/leaveTypes.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { SetupWizardModal } from './SetupWizardModal.tsx';

interface AdminBackOfficeProps {
  currentAdmin: EmployeePublic;
  settings: WorkSettings;
  holidays: Holiday[];
  chains: ApprovalChain[];
  departments: string[];
  syncStatus: SyncQueueStatus;
  googleUserEmail: string | null;
  onGoogleConnected: (email: string | null) => void;
  onRefreshBootstrap: () => Promise<void>;
  onCurrentAdminUpdated?: (emp: EmployeePublic) => void;
  onToast: (msg: string, tone?: 'success' | 'error') => void;
}

const WEEKDAY_NAMES = [
  { id: 1, label: 'จ.' },
  { id: 2, label: 'อ.' },
  { id: 3, label: 'พ.' },
  { id: 4, label: 'พฤ.' },
  { id: 5, label: 'ศ.' },
  { id: 6, label: 'ส.' },
  { id: 0, label: 'อา.' },
];

export function AdminBackOffice({
  currentAdmin,
  settings,
  holidays,
  chains,
  departments,
  syncStatus,
  googleUserEmail,
  onGoogleConnected,
  onRefreshBootstrap,
  onCurrentAdminUpdated,
  onToast,
}: AdminBackOfficeProps) {
  const [activeTab, setActiveTab] = useState<'employees' | 'chains' | 'rules' | 'integrations'>(
    'employees'
  );
  const [wizardOpen, setWizardOpen] = useState(false);

  // ---------- TAB 1: EMPLOYEES DIRECTORY ----------
  const [empList, setEmpList] = useState<EmployeePublic[]>([]);
  const [empTotal, setEmpTotal] = useState(0);
  const [empPage, setEmpPage] = useState(1);
  const [empTotalPages, setEmpTotalPages] = useState(1);
  const [nextEmployeeId, setNextEmployeeId] = useState('EMP001');
  const [knownEmpIds, setKnownEmpIds] = useState<Set<string>>(new Set());
  const [empQuery, setEmpQuery] = useState('');
  const [empDept, setEmpDept] = useState('all');
  const [empRole, setEmpRole] = useState('all');
  const [empType, setEmpType] = useState<'all' | EmploymentType>('all');
  const [loadingEmps, setLoadingEmps] = useState(false);

  const [editingEmp, setEditingEmp] = useState<
    | (Partial<EmployeePublic> & {
        isNew?: boolean;
        originalId?: string;
        pin?: string;
        approverId?: string;
        initialApproverId?: string;
      })
    | null
  >(null);
  const [deletingEmp, setDeletingEmp] = useState<EmployeePublic | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importCsvText, setImportCsvText] = useState(
    'EMP101,ศศิธร แสงสว่าง,Officer,FM,employee,รายเดือน,80,48,240,EMP004\nEMP102,เอกชัย ทำงานดี,Operator,PKG-1,employee,รายวัน,48,24,240,EMP005'
  );
  const [newDeptCode, setNewDeptCode] = useState('');
  const [holidayBulkOpen, setHolidayBulkOpen] = useState(false);
  const [holidayBulkText, setHolidayBulkText] = useState('');

  const loadEmployees = async (page = empPage) => {
    setLoadingEmps(true);
    try {
      const params = new URLSearchParams({
        q: empQuery,
        dept: empDept,
        role: empRole,
        employmentType: empType,
        page: String(page),
        limit: '25',
      });
      const res = await apiFetch<{
        items: EmployeePublic[];
        total: number;
        page: number;
        totalPages: number;
        nextEmployeeId?: string;
        positions?: string[];
      }>(`/api/employees/directory?${params.toString()}`);
      setEmpList(res.items);
      setEmpTotal(res.total);
      setEmpPage(res.page);
      setEmpTotalPages(res.totalPages);
      if (res.nextEmployeeId) setNextEmployeeId(res.nextEmployeeId);
    } catch (err: any) {
      onToast(err?.message || 'โหลดรายชื่อพนักงานไม่สำเร็จ', 'error');
    } finally {
      setLoadingEmps(false);
    }
  };

  useEffect(() => {
    void loadEmployees(1);
  }, [empQuery, empDept, empRole, empType]);

  const handleSaveEmployee = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingEmp) return;
    try {
      if (editingEmp.isNew) {
        await apiFetch('/api/admin/employees', {
          method: 'POST',
          body: JSON.stringify(editingEmp),
        });
        onToast(`เพิ่มพนักงาน ${editingEmp.id} เรียบร้อยแล้ว`);
      } else {
        const targetId = editingEmp.originalId || editingEmp.id || '';
        const nextId = (editingEmp.id || '').trim().toUpperCase();
        const payload: Record<string, unknown> = {
          ...editingEmp,
          newId: nextId,
          resetPin: editingEmp.pin || undefined,
        };
        if ((editingEmp.approverId || '') === (editingEmp.initialApproverId || '')) {
          delete payload.approverId;
        }
        delete payload.initialApproverId;
        delete payload.originalId;
        const res = await apiFetch<{ employee: EmployeePublic; renamedFrom?: string }>(
          `/api/admin/employees/${encodeURIComponent(targetId)}`,
          {
            method: 'PUT',
            body: JSON.stringify(payload),
          }
        );
        if (targetId === currentAdmin.id && onCurrentAdminUpdated) {
          onCurrentAdminUpdated(res.employee);
        }
        onToast(
          res.renamedFrom
            ? `เปลี่ยนรหัสพนักงาน ${res.renamedFrom} เป็น ${res.employee.id} และอัปเดตข้อมูลที่ผูกไว้ทั้งหมดแล้ว`
            : `อัปเดตข้อมูล ${res.employee.id} เรียบร้อยแล้ว`
        );
      }
      setEditingEmp(null);
      await loadEmployees(empPage);
      await onRefreshBootstrap();
      // Refresh approver list in case a new approver role was added/changed/removed
      apiFetch<{ items: EmployeePublic[] }>('/api/employees/approvers')
        .then((res) => setApproverCandidates(res.items))
        .catch(() => {});
    } catch (err: any) {
      onToast(err?.message || 'บันทึกข้อมูลพนักงานไม่สำเร็จ', 'error');
    }
  };

  const handleDeleteEmployee = async () => {
    if (!deletingEmp) return;
    setDeletingBusy(true);
    try {
      await apiFetch(`/api/admin/employees/${deletingEmp.id}`, {
        method: 'DELETE',
      });
      if (editingEmp?.id === deletingEmp.id) {
        setEditingEmp(null);
      }
      const nextPage = empList.length === 1 && empPage > 1 ? empPage - 1 : empPage;
      onToast(`ลบพนักงาน ${deletingEmp.id} (${deletingEmp.fullName}) ออกจากระบบเรียบร้อยแล้ว`);
      setDeletingEmp(null);
      await loadEmployees(nextPage);
      await onRefreshBootstrap();
    } catch (err: any) {
      onToast(err?.message || 'ลบพนักงานไม่สำเร็จ', 'error');
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleCsvFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImportCsvText(reader.result);
      }
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const handleOpenImportModal = async () => {
    setImportModalOpen(true);
    try {
      const res = await apiFetch<{ items: Array<{ id: string }> }>('/api/admin/employees/export');
      setKnownEmpIds(new Set(res.items.map((x) => x.id.toUpperCase())));
    } catch {
      setKnownEmpIds(new Set(empList.map((x) => x.id.toUpperCase())));
    }
  };

  const handleExportEmployeesCsv = async () => {
    try {
      const res = await apiFetch<{
        items: Array<
          EmployeePublic & {
            directApproverId?: string;
            effectiveApproverId?: string;
            effectiveApproverName?: string;
          }
        >;
      }>('/api/admin/employees/export');
      if (res.items.length === 0) {
        onToast('ไม่มีข้อมูลพนักงานสำหรับส่งออก', 'error');
        return;
      }
      const esc = (v: string | number) => {
        const s = String(v ?? '');
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const headers = [
        'รหัสพนักงาน',
        'ชื่อ-นามสกุล',
        'ตำแหน่ง',
        'แผนก',
        'สิทธิ์(employee/approver/hr/admin)',
        'ประเภทพนักงาน(รายเดือน/รายวัน)',
        'โควตาพักร้อน(ชม.)',
        'โควตาลากิจ(ชม.)',
        'โควตาลาป่วย(ชม.)',
        'รหัสผู้อนุมัติ(เฉพาะบุคคล)',
        'ผู้อนุมัติที่มีผลปัจจุบัน',
        'สถานะบัญชี',
      ];
      const rows = res.items.map((e) => [
        e.id,
        e.fullName,
        e.position,
        e.department,
        e.role,
        EMPLOYMENT_TYPE_LABELS[e.employmentType === 'daily' ? 'daily' : 'monthly'],
        e.annualQuotaHours,
        e.personalQuotaHours,
        e.sickQuotaHours,
        e.directApproverId || '',
        e.effectiveApproverName || '',
        e.active ? 'ใช้งาน' : 'ระงับ',
      ]);
      const csv = '\uFEFF' + [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\r\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `workleave-employees-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      onToast(`ส่งออกรายชื่อพนักงาน (${res.items.length} คน) เป็น CSV เรียบร้อยแล้ว`);
    } catch (err: any) {
      onToast(err?.message || 'ส่งออกรายชื่อพนักงานไม่สำเร็จ', 'error');
    }
  };

  const handleBulkImport = async () => {
    const { rows } = parseEmployeeCsvText(importCsvText);
    if (rows.length === 0) {
      onToast('ไม่พบข้อมูลสำหรับนำเข้า กรุณาตรวจสอบรูปแบบ CSV', 'error');
      return;
    }
    try {
      const res = await apiFetch<{ imported: number; linkedApprovers?: number }>(
        '/api/admin/employees/import',
        {
          method: 'POST',
          body: JSON.stringify({ rows }),
        }
      );
      const approverNote =
        res.linkedApprovers && res.linkedApprovers > 0
          ? ` (ผูกผู้อนุมัติ ${res.linkedApprovers} คน)`
          : '';
      onToast(`นำเข้าพนักงานสำเร็จ ${res.imported} รายการ${approverNote}`);
      setImportModalOpen(false);
      await loadEmployees(1);
      await onRefreshBootstrap();
      loadApproverCandidates();
    } catch (err: any) {
      onToast(err?.message || 'นำเข้าข้อมูลไม่สำเร็จ', 'error');
    }
  };

  // ---------- TAB 2: APPROVAL CHAINS ----------
  const [approverCandidates, setApproverCandidates] = useState<EmployeePublic[]>([]);
  const [chainForm, setChainForm] = useState<{
    id?: string;
    name: string;
    scopeType: 'default' | 'department' | 'position' | 'employee';
    scopeValue: string;
    steps: Array<{ approverId: string; label: string }>;
  } | null>(null);

  const loadApproverCandidates = () => {
    apiFetch<{ items: EmployeePublic[] }>('/api/employees/approvers')
      .then((res) => setApproverCandidates(res.items))
      .catch(() => {});
  };

  useEffect(() => {
    if ((activeTab === 'chains' || activeTab === 'employees') && approverCandidates.length === 0) {
      loadApproverCandidates();
    }
  }, [activeTab]);

  const handleSaveChain = async (e: FormEvent) => {
    e.preventDefault();
    if (!chainForm) return;
    try {
      await apiFetch('/api/admin/chains', {
        method: 'POST',
        body: JSON.stringify(chainForm),
      });
      onToast(`บันทึกสายการอนุมัติ "${chainForm.name}" เรียบร้อยแล้ว`);
      setChainForm(null);
      await onRefreshBootstrap();
    } catch (err: any) {
      onToast(err?.message || 'บันทึกสายอนุมัติไม่สำเร็จ', 'error');
    }
  };

  const handleDeleteChain = async (id: string) => {
    try {
      await apiFetch(`/api/admin/chains/${id}`, { method: 'DELETE' });
      onToast('ลบสายการอนุมัติเรียบร้อยแล้ว');
      await onRefreshBootstrap();
    } catch (err: any) {
      onToast(err?.message || 'ลบสายอนุมัติไม่สำเร็จ', 'error');
    }
  };

  // ---------- TAB 3: WORK SETTINGS & HOLIDAYS ----------
  const [formSettings, setFormSettings] = useState<WorkSettings>(settings);
  const [newHolidayDate, setNewHolidayDate] = useState('');
  const [newHolidayName, setNewHolidayName] = useState('');
  const [resetQuotasToDefault, setResetQuotasToDefault] = useState(true);
  const [yearResetConfirmOpen, setYearResetConfirmOpen] = useState(false);
  const [yearResetBusy, setYearResetBusy] = useState(false);

  const handleYearReset = async () => {
    setYearResetBusy(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        deletedRequestsCount: number;
        quotasReset: boolean;
      }>('/api/admin/setup/year-reset', {
        method: 'POST',
        body: JSON.stringify({ resetQuotasToDefault }),
      });
      setYearResetConfirmOpen(false);
      onToast(
        `เริ่มรอบปีใหม่เรียบร้อยแล้ว (ล้างประวัติใบลา ${res.deletedRequestsCount} รายการ${
          res.quotasReset ? ' และรีเซ็ตโควตาพนักงานทุกคนเป็นค่าเริ่มต้น' : ''
        })`
      );
      await Promise.all([loadEmployees(empPage), onRefreshBootstrap()]);
    } catch (err: any) {
      onToast(err?.message || 'รีเซ็ตขึ้นรอบปีใหม่ไม่สำเร็จ', 'error');
    } finally {
      setYearResetBusy(false);
    }
  };

  useEffect(() => {
    setFormSettings(settings);
  }, [settings]);

  const handleSaveSettings = async (override?: Partial<WorkSettings>) => {
    const payload = { ...formSettings, ...(override || {}) };
    try {
      await apiFetch('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      onToast('บันทึกการตั้งค่าเรียบร้อยแล้ว');
      await onRefreshBootstrap();
    } catch (err: any) {
      onToast(err?.message || 'บันทึกการตั้งค่าไม่สำเร็จ', 'error');
    }
  };

  const handleAddHoliday = async (e: FormEvent) => {
    e.preventDefault();
    if (!newHolidayDate || !newHolidayName.trim()) return;
    try {
      await apiFetch('/api/admin/holidays', {
        method: 'POST',
        body: JSON.stringify({ date: newHolidayDate, name: newHolidayName }),
      });
      setNewHolidayDate('');
      setNewHolidayName('');
      onToast('เพิ่มวันหยุดบริษัทเรียบร้อยแล้ว');
      await onRefreshBootstrap();
    } catch (err: any) {
      onToast(err?.message || 'เพิ่มวันหยุดไม่สำเร็จ', 'error');
    }
  };

  const handleDeleteHoliday = async (id: string) => {
    try {
      await apiFetch(`/api/admin/holidays/${id}`, { method: 'DELETE' });
      onToast('ลบวันหยุดเรียบร้อยแล้ว');
      await onRefreshBootstrap();
    } catch (err: any) {
      onToast(err?.message || 'ลบวันหยุดไม่สำเร็จ', 'error');
    }
  };

  const handleBulkImportHolidays = async () => {
    const lines = holidayBulkText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const items = lines
      .map((line) => {
        const idx = line.indexOf(',');
        if (idx < 0) return null;
        return {
          date: line.slice(0, idx).trim(),
          name: line.slice(idx + 1).trim(),
        };
      })
      .filter((x): x is { date: string; name: string } =>
        Boolean(x && /^\d{4}-\d{2}-\d{2}$/.test(x.date) && x.name)
      );

    if (items.length === 0) {
      onToast('ไม่พบรูปแบบวันหยุดที่ถูกต้อง (ตัวอย่าง: 2027-01-01,วันขึ้นปีใหม่)', 'error');
      return;
    }

    try {
      const res = await apiFetch<{ imported: number }>('/api/admin/holidays/bulk', {
        method: 'POST',
        body: JSON.stringify({ items }),
      });
      setHolidayBulkText('');
      setHolidayBulkOpen(false);
      onToast(`นำเข้าวันหยุดบริษัทเรียบร้อยแล้ว ${res.imported} วัน`);
      await onRefreshBootstrap();
    } catch (err: any) {
      onToast(err?.message || 'นำเข้าวันหยุดไม่สำเร็จ', 'error');
    }
  };

  const handleAddDepartmentCode = async () => {
    const code = newDeptCode.trim();
    if (!code) return;
    const currentCodes = formSettings.departmentCodes || DEFAULT_DEPARTMENT_CODES;
    const nextCodes = normalizeDepartmentCodes([...currentCodes, code]);
    setNewDeptCode('');
    setFormSettings({ ...formSettings, departmentCodes: nextCodes });
    await handleSaveSettings({ departmentCodes: nextCodes });
  };

  const handleRemoveDepartmentCode = async (code: string) => {
    const currentCodes = formSettings.departmentCodes || DEFAULT_DEPARTMENT_CODES;
    const nextCodes = currentCodes.filter((c) => c !== code);
    setFormSettings({ ...formSettings, departmentCodes: nextCodes });
    await handleSaveSettings({ departmentCodes: nextCodes });
  };

  const departmentCodeOptions = normalizeDepartmentCodes(
    formSettings.departmentCodes || DEFAULT_DEPARTMENT_CODES
  );

  // ---------- TAB 4: GOOGLE SHEETS INTEGRATION ----------
  const [syncingSheets, setSyncingSheets] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    | null
    | { type: 'create_sheet'; title: string }
    | { type: 'sync_sheet'; spreadsheetId: string }
  >(null);

  const handleConnectGoogle = async () => {
    try {
      const res = await googleSignIn();
      onGoogleConnected(res.user.email || 'Google Connected');
      onToast(`เชื่อมต่อบัญชี ${res.user.email} สำหรับ Google Sheets แล้ว`);
    } catch (err: any) {
      onToast(err?.message || 'เชื่อมต่อ Google ไม่สำเร็จ', 'error');
    }
  };

  const handleDisconnectGoogle = async () => {
    await googleLogout();
    onGoogleConnected(null);
    onToast('ตัดการเชื่อมต่อบัญชี Google แล้ว');
  };

  const executeConfirmedWorkspaceAction = async () => {
    if (!confirmAction) return;
    const token = getGoogleAccessToken();
    if (!token) {
      setConfirmAction(null);
      onToast('กรุณาเชื่อมต่อ Google Account ก่อนดำเนินการ', 'error');
      return;
    }

    setSyncingSheets(true);
    try {
      if (confirmAction.type === 'create_sheet') {
        const res = await apiFetch<{
          spreadsheetId: string;
          spreadsheetUrl: string;
          title: string;
        }>('/api/sheets/create', {
          method: 'POST',
          bearerGoogleToken: token,
          body: JSON.stringify({ title: confirmAction.title }),
        });
        onToast(`สร้างและซิงค์ Google Sheet "${res.title}" สำเร็จ`);
        await onRefreshBootstrap();
      } else if (confirmAction.type === 'sync_sheet') {
        const res = await apiFetch<{ syncedRequests: number; syncedEmployees: number }>(
          '/api/sheets/sync',
          {
            method: 'POST',
            bearerGoogleToken: token,
            body: JSON.stringify({ spreadsheetId: confirmAction.spreadsheetId }),
          }
        );
        onToast(
          `ซิงค์ข้อมูลสำเร็จ (${res.syncedRequests} ใบลา · ${res.syncedEmployees} พนักงาน)`
        );
        await onRefreshBootstrap();
      }
    } catch (err: any) {
      onToast(err?.message || 'ดำเนินการ Google Sheets ไม่สำเร็จ', 'error');
    } finally {
      setSyncingSheets(false);
      setConfirmAction(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Sub-navigation bar + Setup Wizard Launch */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveTab('employees')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === 'employees'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <Users className="h-4 w-4" />
            <span>พนักงานและสิทธิ์ ({empTotal})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('chains')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === 'chains'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <GitBranch className="h-4 w-4" />
            <span>สายการบังคับบัญชา ({chains.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('rules')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === 'rules'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <Clock className="h-4 w-4" />
            <span>เวลาทำงานและวันหยุด</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('integrations')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === 'integrations'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <FileSpreadsheet className="h-4 w-4" />
            <span>Google Sheets</span>
            {syncStatus.pendingCount > 0 && (
              <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white">
                {syncStatus.pendingCount}
              </span>
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={() => setWizardOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-800 ring-1 ring-inset ring-blue-200 transition-colors hover:bg-blue-100 whitespace-nowrap"
        >
          <Rocket className="h-3.5 w-3.5 text-blue-700" />
          <span>Setup Wizard (ส่งต่อองค์กร)</span>
        </button>
      </div>

      {/* TAB 1: EMPLOYEES & ROLES */}
      {activeTab === 'employees' && (
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                ฐานข้อมูลพนักงานและกำหนดสิทธิ์ ({empTotal} คน)
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                รองรับพนักงาน 400+ คน กำหนดรหัสพนักงาน ตำแหน่ง บทบาท (พนักงาน/ผู้อนุมัติ/HR/Admin) และโควตาวันลา
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleExportEmployeesCsv()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-800 hover:bg-blue-100 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export CSV</span>
              </button>
              <button
                type="button"
                onClick={() => void handleOpenImportModal()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>นำเข้าเป็นชุด (CSV)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  loadApproverCandidates();
                  setEditingEmp({
                    isNew: true,
                    id: nextEmployeeId,
                    fullName: '',
                    position: '',
                    department: '',
                    role: 'employee',
                    employmentType: 'monthly',
                    email: '',
                    lineUserId: '',
                    annualQuotaHours: settings.defaultAnnualDays * settings.hoursPerDay,
                    personalQuotaHours: settings.defaultPersonalDays * settings.hoursPerDay,
                    sickQuotaHours: settings.defaultSickDays * settings.hoursPerDay,
                    pin: '1234',
                    approverId: '',
                  });
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>เพิ่มพนักงานใหม่</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 bg-slate-50/60 px-5 py-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={empQuery}
                onChange={(e) => setEmpQuery(e.target.value)}
                placeholder="ค้นหาด้วยรหัสพนักงาน ชื่อ หรือตำแหน่ง..."
                className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-9 pr-3 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <select
              value={empDept}
              onChange={(e) => setEmpDept(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700"
            >
              <option value="all">ทุกแผนก</option>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <select
              value={empRole}
              onChange={(e) => setEmpRole(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700"
            >
              <option value="all">ทุกบทบาท</option>
              <option value="employee">พนักงาน</option>
              <option value="approver">หัวหน้างาน / ผู้อนุมัติ</option>
              <option value="hr">ฝ่ายบุคคล (HR)</option>
              <option value="admin">ผู้ดูแลระบบ (Admin)</option>
            </select>
            <select
              value={empType}
              onChange={(e) => setEmpType(e.target.value as 'all' | EmploymentType)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700"
            >
              <option value="all">ทุกประเภทจ้าง</option>
              <option value="monthly">รายเดือน</option>
              <option value="daily">รายวัน</option>
            </select>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="px-5 py-2.5">รหัส</th>
                  <th className="px-4 py-2.5">ชื่อ-นามสกุล</th>
                  <th className="px-4 py-2.5">แผนก / ตำแหน่ง</th>
                  <th className="px-4 py-2.5">ประเภท</th>
                  <th className="px-4 py-2.5">สิทธิ์ในระบบ</th>
                  <th className="px-4 py-2.5 text-right">โควตา (พักร้อน/กิจ/ป่วย)</th>
                  <th className="px-5 py-2.5 text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loadingEmps ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-8 text-center text-slate-400">
                      กำลังโหลดรายชื่อพนักงาน...
                    </td>
                  </tr>
                ) : (
                  empList.map((e) => {
                    const isSelf = e.id === currentAdmin.id;
                    const eType: EmploymentType = e.employmentType === 'daily' ? 'daily' : 'monthly';
                    const matchedChain =
                      chains.find((c) => c.scopeType === 'employee' && c.scopeValue === e.id) ||
                      chains.find((c) => c.scopeType === 'position' && c.scopeValue === e.position) ||
                      chains.find((c) => c.scopeType === 'department' && c.scopeValue === e.department) ||
                      chains.find((c) => c.scopeType === 'default');
                    const empDirectChain = chains.find(
                      (c) => c.scopeType === 'employee' && c.scopeValue === e.id
                    );
                    const primaryApproverName = matchedChain?.steps?.[0]?.approverName;
                    return (
                      <tr key={e.id} className="hover:bg-slate-50">
                        <td className="px-5 py-2.5 font-mono font-semibold text-slate-900 tabular-nums">
                          {e.id}
                        </td>
                        <td className="px-4 py-2.5 font-medium text-slate-900">
                          {e.fullName}
                          {!e.active && <span className="ml-1.5 text-red-600">(ระงับ)</span>}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">
                          <div>
                            {e.department} · {e.position}
                          </div>
                          {primaryApproverName && (
                            <div
                              className={`mt-0.5 text-[11px] ${
                                empDirectChain ? 'font-medium text-blue-700' : 'text-slate-400'
                              }`}
                            >
                              อนุมัติ: {primaryApproverName}
                              {empDirectChain ? ' (ระบุเฉพาะคน)' : ''}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`inline-flex rounded px-2 py-0.5 text-[11px] font-medium ${
                              eType === 'daily'
                                ? 'bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200'
                                : 'bg-blue-50 text-blue-800 ring-1 ring-inset ring-blue-200'
                            }`}
                          >
                            {EMPLOYMENT_TYPE_LABELS[eType]}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 font-medium text-slate-800">
                          {ROLE_LABELS[e.role]}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-slate-700 tabular-nums">
                          {e.annualQuotaHours}h / {e.personalQuotaHours}h / {e.sickQuotaHours}h
                        </td>
                        <td className="px-5 py-2.5 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                loadApproverCandidates();
                                const initApproverId = empDirectChain?.steps?.[0]?.approverId || '';
                                setEditingEmp({
                                  ...e,
                                  isNew: false,
                                  originalId: e.id,
                                  pin: '',
                                  approverId: initApproverId,
                                  initialApproverId: initApproverId,
                                });
                              }}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                            >
                              <Edit3 className="h-3 w-3" />
                              <span>จัดการ</span>
                            </button>
                            <button
                              type="button"
                              disabled={isSelf}
                              onClick={() => setDeletingEmp(e)}
                              title={
                                isSelf
                                  ? 'ไม่สามารถลบบัญชีที่กำลังใช้งานอยู่ได้'
                                  : `ลบพนักงาน ${e.id}`
                              }
                              className="inline-flex items-center gap-1 rounded border border-red-200 px-2 py-1 text-[11px] font-medium text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>ลบ</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between border-t border-slate-200 px-5 py-3 text-xs text-slate-600">
            <span className="tabular-nums">
              หน้า {empPage} จาก {empTotalPages} (ทั้งหมด {empTotal} คน)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={empPage <= 1}
                onClick={() => void loadEmployees(empPage - 1)}
                className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> ก่อนหน้า
              </button>
              <button
                type="button"
                disabled={empPage >= empTotalPages}
                onClick={() => void loadEmployees(empPage + 1)}
                className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40"
              >
                ถัดไป <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: APPROVAL CHAINS */}
      {activeTab === 'chains' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                ตั้งค่าสายการบังคับบัญชา (Approval Hierarchy)
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                กำหนดได้ทั้ง 1 ระดับ (ผู้อนุมัติโดยตรง) หรือหลายระดับ แยกตามแผนก ตำแหน่ง หรือรายบุคคล
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                setChainForm({
                  name: '',
                  scopeType: 'department',
                  scopeValue: departments[0] || 'Engineering',
                  steps: [{ approverId: approverCandidates[0]?.id || 'EMP004', label: 'ผู้อนุมัติ' }],
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>เพิ่มสายการอนุมัติใหม่</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {chains.map((chain) => (
              <div
                key={chain.id}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="font-mono text-[11px] font-semibold text-blue-700">
                        {chain.scopeType === 'default'
                          ? 'ค่ามาตรฐานทั้งองค์กร'
                          : `${chain.scopeType.toUpperCase()} · ${chain.scopeValue}`}
                      </div>
                      <h4 className="mt-1 text-sm font-semibold text-slate-900">{chain.name}</h4>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setChainForm({
                            id: chain.id,
                            name: chain.name,
                            scopeType: chain.scopeType,
                            scopeValue: chain.scopeValue,
                            steps: chain.steps.map((s) => ({
                              approverId: s.approverId,
                              label: s.label,
                            })),
                          })
                        }
                        className="rounded border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        แก้ไข
                      </button>
                      {chain.id !== 'CHAIN-DEFAULT' && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteChain(chain.id)}
                          className="rounded border border-red-200 p-1 text-red-600 hover:bg-red-50"
                          title="ลบสายอนุมัติ"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 space-y-2">
                    {chain.steps.map((s) => (
                      <div
                        key={s.stepOrder}
                        className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs"
                      >
                        <div className="flex items-center gap-2.5">
                          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-900 font-mono text-[10px] font-semibold text-white">
                            {s.stepOrder}
                          </span>
                          <span className="font-medium text-slate-900">{s.approverName}</span>
                          <span className="text-slate-400">({s.approverId})</span>
                        </div>
                        <span className="text-slate-500">{s.label}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: WORK RULES & HOLIDAYS */}
      {activeTab === 'rules' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-6">
            <div className="border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">
                ข้อมูลองค์กรและเกณฑ์เวลาทำงาน
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                ระบบคำนวณวันและชั่วโมงลาให้พนักงานโดยอ้างอิงจากเวลาเข้า-ออกงานและพักกลางวันนี้ทันที
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                ชื่อองค์กร / บริษัท (Company Name)
              </label>
              <input
                type="text"
                value={formSettings.companyName}
                onChange={(e) => setFormSettings({ ...formSettings, companyName: e.target.value })}
                placeholder="WorkLeave Enterprise"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700">เวลาเริ่มงาน</label>
                <input
                  type="time"
                  value={formSettings.workStart}
                  onChange={(e) => setFormSettings({ ...formSettings, workStart: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">เวลาเลิกงาน</label>
                <input
                  type="time"
                  value={formSettings.workEnd}
                  onChange={(e) => setFormSettings({ ...formSettings, workEnd: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">เริ่มพักกลางวัน</label>
                <input
                  type="time"
                  value={formSettings.breakStart}
                  onChange={(e) => setFormSettings({ ...formSettings, breakStart: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">สิ้นสุดพักกลางวัน</label>
                <input
                  type="time"
                  value={formSettings.breakEnd}
                  onChange={(e) => setFormSettings({ ...formSettings, breakEnd: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                จำนวนชั่วโมงทำงานมาตรฐานต่อวัน (ใช้แปลงชั่วโมงเป็นวัน)
              </label>
              <input
                type="number"
                min={1}
                max={24}
                step={0.5}
                value={formSettings.hoursPerDay}
                onChange={(e) =>
                  setFormSettings({ ...formSettings, hoursPerDay: Number(e.target.value) })
                }
                className="mt-1 w-32 rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">วันทำงานประจำสัปดาห์</label>
              <div className="mt-2 flex flex-wrap gap-2">
                {WEEKDAY_NAMES.map((wd) => {
                  const active = formSettings.workingDays.includes(wd.id);
                  return (
                    <button
                      key={wd.id}
                      type="button"
                      onClick={() => {
                        const next = active
                          ? formSettings.workingDays.filter((x) => x !== wd.id)
                          : [...formSettings.workingDays, wd.id];
                        setFormSettings({ ...formSettings, workingDays: next });
                      }}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                        active
                          ? 'border-blue-600 bg-blue-50 text-blue-800'
                          : 'border-slate-200 bg-white text-slate-500'
                      }`}
                    >
                      {wd.label}
                    </button>
                  );
                })}
              </div>

              {formSettings.workingDays.includes(6) && (
                <div className="mt-3 space-y-2.5 rounded-lg border border-blue-200 bg-blue-50/50 p-3 text-xs">
                  <label className="flex items-center gap-2 font-medium text-blue-950">
                    <input
                      type="checkbox"
                      checked={Boolean(formSettings.saturdayHalfDayEnabled)}
                      onChange={(e) =>
                        setFormSettings({
                          ...formSettings,
                          saturdayHalfDayEnabled: e.target.checked,
                        })
                      }
                      className="h-4 w-4 rounded border-blue-400 text-blue-700"
                    />
                    <span>วันเสาร์ทำงานครึ่งวัน (ไม่มีพักกลางวัน · แบบ 5.5 วัน)</span>
                  </label>
                  {formSettings.saturdayHalfDayEnabled && (
                    <div className="grid grid-cols-2 gap-3 pt-1">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-700">
                          เวลาเริ่มงานวันเสาร์
                        </label>
                        <input
                          type="time"
                          value={formSettings.saturdayWorkStart || '08:00'}
                          onChange={(e) =>
                            setFormSettings({ ...formSettings, saturdayWorkStart: e.target.value })
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-700">
                          เวลาเลิกงานวันเสาร์
                        </label>
                        <input
                          type="time"
                          value={formSettings.saturdayWorkEnd || '12:00'}
                          onChange={(e) =>
                            setFormSettings({ ...formSettings, saturdayWorkEnd: e.target.value })
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-3 gap-3 border-t border-slate-100 pt-4">
              <div>
                <label className="block text-xs font-medium text-slate-700">พักร้อนเริ่มต้น (วัน)</label>
                <input
                  type="number"
                  value={formSettings.defaultAnnualDays}
                  onChange={(e) =>
                    setFormSettings({ ...formSettings, defaultAnnualDays: Number(e.target.value) })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">ลากิจเริ่มต้น (วัน)</label>
                <input
                  type="number"
                  value={formSettings.defaultPersonalDays}
                  onChange={(e) =>
                    setFormSettings({ ...formSettings, defaultPersonalDays: Number(e.target.value) })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">ลาป่วยเริ่มต้น (วัน)</label>
                <input
                  type="number"
                  value={formSettings.defaultSickDays}
                  onChange={(e) =>
                    setFormSettings({ ...formSettings, defaultSickDays: Number(e.target.value) })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
            </div>

            <label className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-3 text-xs text-amber-950">
              <input
                type="checkbox"
                checked={formSettings.allowOverQuotaPersonal}
                onChange={(e) =>
                  setFormSettings({ ...formSettings, allowOverQuotaPersonal: e.target.checked })
                }
                className="mt-0.5 h-4 w-4 rounded border-amber-400 text-amber-700"
              />
              <span>
                <strong>อนุญาตให้พนักงาน "ลากิจเกินโควตา" ได้ (ยอดวันลาติดลบ)</strong>
                <span className="mt-0.5 block text-[11px] text-amber-900">
                  กรณีมีเหตุจำเป็นเร่งด่วน พนักงานสามารถยื่นลากิจเกินสิทธิ์คงเหลือได้ โดยระบบจะบันทึกยอดติดลบให้ HR พิจารณาหักค่าจ้างต่อไป
                </span>
              </span>
            </label>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => void handleSaveSettings()}
                className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800"
              >
                บันทึกเวลาทำงานและเกณฑ์วันลา
              </button>
            </div>
          </div>

          {/* Holidays Calendar */}
          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-6">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 className="flex items-center gap-2 text-base font-semibold text-slate-900">
                  <CalendarDays className="h-4 w-4 text-blue-700" />
                  <span>ปฏิทินวันหยุดประจำปี ({holidays.length} วัน)</span>
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  วันหยุดเหล่านี้จะถูกหักออกอัตโนมัติหากพนักงานลาคร่อมวันหยุดบริษัท
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHolidayBulkOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[11px] font-medium text-blue-800 hover:bg-blue-100"
              >
                <Upload className="h-3 w-3" />
                <span>{holidayBulkOpen ? 'ซ่อนนำเข้าหลายวัน' : 'นำเข้าหลายวัน (CSV)'}</span>
              </button>
            </div>

            {holidayBulkOpen && (
              <div className="space-y-2 rounded-lg border border-blue-100 bg-blue-50/50 p-3">
                <div className="text-[11px] text-slate-700">
                  วางรายการบรรทัดละ 1 วันหยุด รูปแบบ <code className="font-mono">YYYY-MM-DD,ชื่อวันหยุด</code>
                </div>
                <textarea
                  rows={4}
                  value={holidayBulkText}
                  onChange={(e) => setHolidayBulkText(e.target.value)}
                  placeholder={'2027-01-01,วันขึ้นปีใหม่\n2027-04-13,วันสงกรานต์\n2027-04-14,วันสงกรานต์'}
                  className="w-full rounded-lg border border-slate-300 bg-white p-2 font-mono text-xs"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setHolidayBulkOpen(false)}
                    className="rounded-md border border-slate-200 bg-white px-3 py-1 text-xs text-slate-600"
                  >
                    ยกเลิก
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleBulkImportHolidays()}
                    className="rounded-md bg-blue-700 px-3 py-1 text-xs font-medium text-white hover:bg-blue-800"
                  >
                    นำเข้าวันหยุดทั้งหมด
                  </button>
                </div>
              </div>
            )}

            <form onSubmit={handleAddHoliday} className="flex flex-wrap gap-2">
              <input
                type="date"
                required
                value={newHolidayDate}
                onChange={(e) => setNewHolidayDate(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs"
              />
              <input
                type="text"
                required
                value={newHolidayName}
                onChange={(e) => setNewHolidayName(e.target.value)}
                placeholder="ชื่อวันหยุด เช่น วันสงกรานต์"
                className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
              />
              <button
                type="submit"
                className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
              >
                + เพิ่มวันหยุด
              </button>
            </form>

            <div className="max-h-96 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
              {holidays.map((h) => (
                <div key={h.id} className="flex items-center justify-between px-3.5 py-2.5 text-xs">
                  <div className="flex items-center gap-3">
                    <span className="font-mono font-medium text-slate-700 tabular-nums">{h.date}</span>
                    <span className="text-slate-900">{h.name}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteHoliday(h.id)}
                    className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                    title="ลบวันหยุด"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Department Code Guide Card (Sorted A-Z) */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-12">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  รายการตัวย่อแผนกแนะนำ (Guide สำหรับช่องแผนก · เรียง A–Z)
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  ใช้เป็นตัวเลือกช่วยพิมพ์ตอนเพิ่ม/แก้ไขพนักงานเท่านั้น — ยังสามารถพิมพ์ชื่อแผนกใหม่หรือเปลี่ยนชื่อได้อย่างอิสระ
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={newDeptCode}
                  onChange={(e) => setNewDeptCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddDepartmentCode();
                    }
                  }}
                  placeholder="เช่น WH, QA, PKG-3"
                  className="w-40 rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => void handleAddDepartmentCode()}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>เพิ่มตัวย่อแผนก</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {normalizeDepartmentCodes(formSettings.departmentCodes || DEFAULT_DEPARTMENT_CODES).map(
                (code) => (
                  <span
                    key={code}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-xs font-medium text-slate-800"
                  >
                    <span>{code}</span>
                    <button
                      type="button"
                      onClick={() => void handleRemoveDepartmentCode(code)}
                      className="rounded text-slate-400 hover:text-red-600"
                      title={`นำ ${code} ออกจากรายการแนะนำ`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                )
              )}
            </div>
          </div>

          {/* Year-End Leave Reset Card */}
          <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-6 lg:col-span-12">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="max-w-3xl space-y-2">
                <h3 className="flex items-center gap-2 text-base font-semibold text-amber-950">
                  <RotateCcw className="h-4 w-4 text-amber-700" />
                  <span>ปิดรอบบัญชีวันลาและขึ้นรอบปีใหม่ (Year-End Reset)</span>
                </h3>
                <p className="text-xs leading-relaxed text-amber-900">
                  ใช้เมื่อครบ 1 ปีและต้องการเริ่มต้นประวัติการลาสำหรับปีใหม่ ระบบจะล้างรายการใบลาทั้งหมดและประวัติการอนุมัติเดิมออก{' '}
                  <strong>โดยคงรายชื่อพนักงาน รหัส PIN แผนก สายอนุมัติ และเกณฑ์เวลาทำงานทั้งหมดไว้เหมือนเดิม</strong>
                </p>
                <p className="text-[11px] text-amber-800">
                  สถานะสำรองข้อมูล Google Sheets ล่าสุด:{' '}
                  <span className="font-mono font-semibold">
                    {syncStatus.lastSyncedAt
                      ? new Date(syncStatus.lastSyncedAt).toLocaleString('th-TH')
                      : 'ยังไม่เคยซิงค์ (แนะนำให้ซิงค์ลง Google Sheets หรือดาวน์โหลด CSV จากหน้า HR สำรองไว้ก่อน)'}
                  </span>
                </p>

                <label className="mt-2 flex items-center gap-2 text-xs font-medium text-amber-950">
                  <input
                    type="checkbox"
                    checked={resetQuotasToDefault}
                    onChange={(e) => setResetQuotasToDefault(e.target.checked)}
                    className="h-4 w-4 rounded border-amber-400 text-amber-700"
                  />
                  <span>
                    รีเซ็ตโควตาวันลาของพนักงานทุกคนกลับเป็นค่าเริ่มต้นขององค์กร (พักร้อน{' '}
                    {formSettings.defaultAnnualDays} วัน · ลากิจ {formSettings.defaultPersonalDays} วัน · ลาป่วย{' '}
                    {formSettings.defaultSickDays} วัน)
                  </span>
                </label>
              </div>

              <button
                type="button"
                onClick={() => setYearResetConfirmOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-white px-4 py-2.5 text-xs font-semibold text-red-700 hover:bg-red-50 whitespace-nowrap"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>ล้างประวัติใบลาและเริ่มรอบปีใหม่</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: GOOGLE SHEETS */}
      {activeTab === 'integrations' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Google Sheets Workspace Connection */}
            <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-6">
              <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                  <h3 className="flex items-center gap-2 text-base font-semibold text-slate-900">
                    <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
                    <span>เชื่อมต่อ Google Sheets</span>
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    ซิงค์ข้อมูลใบลา 3 แท็บอัตโนมัติ (Leave_Requests, Employee_Summary, Approval_Audit_Log)
                  </p>
                </div>

                {!googleUserEmail ? (
                  <button
                    type="button"
                    onClick={() => void handleConnectGoogle()}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 shadow-xs transition-colors hover:bg-slate-50 whitespace-nowrap"
                  >
                    <svg className="h-4 w-4" viewBox="0 0 48 48">
                      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                    </svg>
                    <span>Sign in with Google</span>
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-emerald-700">{googleUserEmail}</span>
                    <button
                      type="button"
                      onClick={() => void handleDisconnectGoogle()}
                      className="rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50"
                    >
                      ออกจาก Google
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Google Spreadsheet ID
                </label>
                <div className="mt-1.5 flex gap-2">
                  <input
                    type="text"
                    value={formSettings.sheetsSpreadsheetId}
                    onChange={(e) =>
                      setFormSettings({ ...formSettings, sheetsSpreadsheetId: e.target.value })
                    }
                    placeholder="วาง Spreadsheet ID หรือกดสร้างชีตใหม่อัตโนมัติ"
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveSettings()}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
                  >
                    บันทึก ID
                  </button>
                </div>
                {formSettings.sheetsSpreadsheetId && (
                  <a
                    href={`https://docs.google.com/spreadsheets/d/${formSettings.sheetsSpreadsheetId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
                  >
                    <span>เปิดไฟล์ใน Google Sheets</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>

              <label className="flex items-center gap-2.5 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={formSettings.sheetsAutoSync}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setFormSettings({ ...formSettings, sheetsAutoSync: checked });
                    void handleSaveSettings({ sheetsAutoSync: checked });
                  }}
                  className="h-4 w-4 rounded border-slate-300 text-blue-700"
                />
                <span>ซิงค์ลง Google Sheets อัตโนมัติทันทีที่มีการยื่นหรืออนุมัติใบลา</span>
              </label>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-600">คิวรอซิงค์:</span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {syncStatus.pendingCount} รายการ
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between">
                  <span className="text-slate-600">ซิงค์ล่าสุด:</span>
                  <span className="font-mono text-slate-700 tabular-nums">
                    {syncStatus.lastSyncedAt
                      ? new Date(syncStatus.lastSyncedAt).toLocaleString('th-TH')
                      : 'ยังไม่เคยซิงค์'}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={!googleUserEmail || syncingSheets}
                  onClick={() =>
                    setConfirmAction({
                      type: 'create_sheet',
                      title: 'WorkLeave Enterprise — ระบบลางานองค์กร',
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>สร้าง Google Sheet ใหม่พร้อมซิงค์</span>
                </button>
                <button
                  type="button"
                  disabled={!googleUserEmail || !formSettings.sheetsSpreadsheetId || syncingSheets}
                  onClick={() =>
                    setConfirmAction({
                      type: 'sync_sheet',
                      spreadsheetId: formSettings.sheetsSpreadsheetId,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncingSheets ? 'animate-spin' : ''}`} />
                  <span>ซิงค์ข้อมูลทันที</span>
                </button>
              </div>
            </div>

            {/* Google Sheets Structure Guide */}
            <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-6">
              <div className="border-b border-slate-100 pb-4">
                <h3 className="text-base font-semibold text-slate-900">
                  โครงสร้างข้อมูลที่เก็บลง Google Sheets (แยก 5 แท็บ)
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  ระบบแยกแท็บพนักงานรายเดือนและรายวันให้อัตโนมัติ เพื่อให้ง่ายต่อการตรวจใบลาและคำนวณค่าแรง / เงินเดือน
                </p>
              </div>
              <div className="space-y-2.5 text-xs">
                <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3">
                  <div className="font-mono font-semibold text-blue-950">
                    1. Leave_Requests_Monthly / 2. Leave_Requests_Daily
                  </div>
                  <div className="mt-1 text-slate-600">
                    รายการใบลาแยกกลุ่มพนักงานรายเดือนและรายวัน พร้อมระบุประเภทพนักงาน แผนก ช่วงเวลา ชั่วโมง/วัน และสถานะอนุมัติ
                  </div>
                </div>
                <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3">
                  <div className="font-mono font-semibold text-amber-950">
                    3. Summary_Monthly / 4. Summary_Daily
                  </div>
                  <div className="mt-1 text-slate-600">
                    สรุปโควตา ใช้แล้ว และคงเหลือแยกตามกลุ่ม พร้อมยอดลากิจเกินโควตา (Unpaid) สำหรับพิจารณาหักค่าจ้าง
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                  <div className="font-mono font-semibold text-slate-900">5. Approval_Audit_Log</div>
                  <div className="mt-1 text-slate-600">
                    ประวัติการยื่น อนุมัติ ปฏิเสธ และแก้ไขใบลาทุกขั้นตอน พร้อมระบุประเภทพนักงานรายเดือน/รายวัน
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: ADD / EDIT EMPLOYEE */}
      {editingEmp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={handleSaveEmployee}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">
                {editingEmp.isNew ? 'เพิ่มพนักงานใหม่' : `แก้ไขข้อมูลพนักงาน ${editingEmp.id}`}
              </h3>
              <button
                type="button"
                onClick={() => setEditingEmp(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="font-medium text-slate-700">รหัสพนักงาน</label>
                <input
                  type="text"
                  required
                  maxLength={32}
                  value={editingEmp.id || ''}
                  onChange={(e) => setEditingEmp({ ...editingEmp, id: e.target.value.toUpperCase() })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono focus:border-blue-600 focus:outline-none"
                />
                {!editingEmp.isNew &&
                  editingEmp.originalId &&
                  (editingEmp.id || '').trim().toUpperCase() !== editingEmp.originalId && (
                    <p className="mt-1 text-[11px] text-amber-700">
                      จะเปลี่ยนจาก <span className="font-mono font-semibold">{editingEmp.originalId}</span> เป็น{' '}
                      <span className="font-mono font-semibold">{(editingEmp.id || '').trim().toUpperCase()}</span>{' '}
                      และอัปเดตใบลา/สายอนุมัติที่ผูกไว้ทั้งหมดอัตโนมัติ
                    </p>
                  )}
              </div>
              <div>
                <label className="font-medium text-slate-700">สิทธิ์การใช้งาน</label>
                <select
                  value={editingEmp.role || 'employee'}
                  onChange={(e) =>
                    setEditingEmp({ ...editingEmp, role: e.target.value as EmployeeRole })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                >
                  <option value="employee">พนักงาน</option>
                  <option value="approver">หัวหน้างาน / ผู้อนุมัติ</option>
                  <option value="hr">ฝ่ายบุคคล (HR)</option>
                  <option value="admin">ผู้ดูแลระบบ (Admin)</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className="font-medium text-slate-700">ประเภทพนักงาน (แยกกลุ่มจ่ายเงินเดือน/ค่าแรง & แท็บ Google Sheets)</label>
                <div className="mt-1.5 grid grid-cols-2 gap-2">
                  {(
                    [
                      { id: 'monthly', label: 'รายเดือน (Monthly)' },
                      { id: 'daily', label: 'รายวัน (Daily)' },
                    ] as const
                  ).map((opt) => {
                    const selected = (editingEmp.employmentType || 'monthly') === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setEditingEmp({ ...editingEmp, employmentType: opt.id })}
                        className={`rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                          selected
                            ? opt.id === 'daily'
                              ? 'border-amber-500 bg-amber-50 text-amber-900'
                              : 'border-blue-600 bg-blue-50 text-blue-900'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="col-span-2">
                <label className="font-medium text-slate-700">ชื่อ-นามสกุล</label>
                <input
                  type="text"
                  required
                  value={editingEmp.fullName || ''}
                  onChange={(e) => setEditingEmp({ ...editingEmp, fullName: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="font-medium text-slate-700">
                  แผนก <span className="font-normal text-slate-400">(เลือกตัวย่อหรือพิมพ์เองได้)</span>
                </label>
                <input
                  type="text"
                  list="department-codes-guide"
                  required
                  value={editingEmp.department || ''}
                  onChange={(e) => setEditingEmp({ ...editingEmp, department: e.target.value })}
                  placeholder="กดเลือกตัวย่อแผนก"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
                <datalist id="department-codes-guide">
                  {departmentCodeOptions.map((code) => (
                    <option key={code} value={code} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="font-medium text-slate-700">ตำแหน่ง</label>
                <input
                  type="text"
                  required
                  value={editingEmp.position || ''}
                  onChange={(e) => setEditingEmp({ ...editingEmp, position: e.target.value })}
                  placeholder="กรอกตำแหน่ง"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="col-span-2">
                <label className="font-medium text-slate-700">
                  ผู้อนุมัติใบลา (1 ลำดับขั้น · หัวหน้างาน / HR)
                </label>
                {(() => {
                  const directOptions = approverCandidates.filter(
                    (c) =>
                      c.id !== editingEmp.id &&
                      c.id !== editingEmp.originalId &&
                      (c.role === 'approver' || c.role === 'hr' || c.id === editingEmp.approverId)
                  );
                  const fallbackChain =
                    chains.find(
                      (c) =>
                        c.scopeType === 'position' &&
                        Boolean(editingEmp.position) &&
                        c.scopeValue === editingEmp.position
                    ) ||
                    chains.find(
                      (c) =>
                        c.scopeType === 'department' &&
                        Boolean(editingEmp.department) &&
                        c.scopeValue === editingEmp.department
                    ) ||
                    chains.find((c) => c.scopeType === 'default');
                  const fallbackApproverName = fallbackChain?.steps?.[0]?.approverName;

                  return (
                    <>
                      <select
                        value={editingEmp.approverId || ''}
                        onChange={(e) =>
                          setEditingEmp({ ...editingEmp, approverId: e.target.value })
                        }
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                      >
                        <option value="">
                          ใช้ตามแผนก/ตำแหน่งอัตโนมัติ
                          {fallbackApproverName ? ` (${fallbackApproverName})` : ' (ส่งให้ HR)'}
                        </option>
                        {directOptions.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.id} · {a.fullName} ({a.position} — {ROLE_LABELS[a.role]})
                          </option>
                        ))}
                      </select>
                      <p className="mt-1 text-[11px] text-slate-500">
                        {editingEmp.approverId
                          ? 'ใบลาของพนักงานคนนี้จะส่งตรงให้ผู้อนุมัติที่เลือก (บันทึกในแท็บสายการอนุมัติให้อัตโนมัติ)'
                          : directOptions.length === 0
                            ? 'ยังไม่มีบัญชีสิทธิ์ "หัวหน้างาน / ผู้อนุมัติ" หรือ "ฝ่ายบุคคล (HR)" ให้เลือก — สามารถตั้งสิทธิ์ก่อนได้'
                            : 'หากไม่ระบุ ระบบจะใช้ผู้อนุมัติตามกฎตำแหน่ง / แผนก / ค่าเริ่มต้น และหากไม่พบจะส่งให้ฝ่ายบุคคล (HR) อัตโนมัติ'}
                      </p>
                    </>
                  );
                })()}
              </div>
              <div>
                <label className="font-medium text-slate-700">โควตาพักร้อน (ชม.)</label>
                <input
                  type="number"
                  value={editingEmp.annualQuotaHours ?? 48}
                  onChange={(e) =>
                    setEditingEmp({ ...editingEmp, annualQuotaHours: Number(e.target.value) })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="font-medium text-slate-700">โควตาลากิจ (ชม.)</label>
                <input
                  type="number"
                  value={editingEmp.personalQuotaHours ?? 56}
                  onChange={(e) =>
                    setEditingEmp({ ...editingEmp, personalQuotaHours: Number(e.target.value) })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="font-medium text-slate-700">โควตาลาป่วย (ชม.)</label>
                <input
                  type="number"
                  value={editingEmp.sickQuotaHours ?? 240}
                  onChange={(e) =>
                    setEditingEmp({ ...editingEmp, sickQuotaHours: Number(e.target.value) })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="font-medium text-slate-700">
                  {editingEmp.isNew ? 'PIN เริ่มต้น' : 'รีเซ็ต PIN ใหม่ (เว้นว่างถ้าไม่เปลี่ยน)'}
                </label>
                <input
                  type="text"
                  value={editingEmp.pin || ''}
                  onChange={(e) => setEditingEmp({ ...editingEmp, pin: e.target.value })}
                  placeholder={editingEmp.isNew ? '1234' : 'ปล่อยว่างไว้ได้'}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>
              {!editingEmp.isNew && (editingEmp.originalId || editingEmp.id) !== currentAdmin.id && (
                <div className="col-span-2 pt-1">
                  <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={editingEmp.active !== false}
                      onChange={(e) => setEditingEmp({ ...editingEmp, active: e.target.checked })}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    <span>เปิดใช้งานบัญชีนี้ (หากนำติ๊กออก จะระงับการล็อกอินชั่วคราวโดยยังเก็บประวัติใบลาไว้)</span>
                  </label>
                </div>
              )}
            </div>

            <div className="mt-6 flex items-center justify-between gap-2 border-t border-slate-100 pt-4">
              <div>
                {!editingEmp.isNew && (
                  <button
                    type="button"
                    disabled={editingEmp.id === currentAdmin.id}
                    onClick={() => setDeletingEmp(editingEmp as EmployeePublic)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>ลบพนักงานคนนี้</span>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingEmp(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
                >
                  บันทึกข้อมูล
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: BULK IMPORT EMPLOYEES */}
      {importModalOpen && (() => {
        const preview = parseEmployeeCsvText(importCsvText);
        const newCount = preview.rows.filter((r) => !knownEmpIds.has(r.id)).length;
        const updateCount = preview.rows.length - newCount;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
            <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <h3 className="text-base font-semibold text-slate-900">นำเข้าพนักงานเป็นชุด (Excel / CSV)</h3>
                <button
                  type="button"
                  onClick={() => setImportModalOpen(false)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-600">
                  รองรับไฟล์ <code className="font-mono">.csv</code> (UTF-8) — คอลัมน์สุดท้ายใส่ <strong>รหัสผู้อนุมัติ</strong> ได้ (ไม่บังคับ · PIN เริ่มต้น 1234)
                </p>
                <button
                  type="button"
                  onClick={() => downloadEmployeeCsvTemplate()}
                  className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[11px] font-semibold text-blue-800 hover:bg-blue-100"
                >
                  <Download className="h-3 w-3" />
                  <span>ดาวน์โหลดเทมเพลต CSV</span>
                </button>
              </div>
              <div className="mt-3">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100">
                  <Upload className="h-3.5 w-3.5 text-blue-700" />
                  <span>อัปโหลดไฟล์ .CSV จากเครื่อง</span>
                  <input
                    type="file"
                    accept=".csv,.txt"
                    onChange={handleCsvFileChange}
                    className="sr-only"
                  />
                </label>
              </div>
              <textarea
                rows={5}
                value={importCsvText}
                onChange={(e) => setImportCsvText(e.target.value)}
                className="mt-2.5 w-full rounded-lg border border-slate-300 p-3 font-mono text-xs"
              />

              {/* Live CSV Preview Table */}
              <div className="mt-3 rounded-lg border border-slate-200">
                <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-2 text-[11px] font-medium text-slate-600">
                  <span>ตัวอย่างข้อมูลก่อนนำเข้า ({preview.rows.length} แถว)</span>
                  <span className="tabular-nums">
                    <span className="text-emerald-700">เพิ่มใหม่ {newCount}</span>
                    {updateCount > 0 && <span className="ml-2 text-blue-700">อัปเดต {updateCount}</span>}
                  </span>
                </div>
                {preview.rows.length === 0 ? (
                  <div className="px-3 py-4 text-center text-xs text-slate-400">
                    ยังไม่มีแถวข้อมูลที่อ่านได้ กรุณาตรวจสอบรูปแบบ CSV
                  </div>
                ) : (
                  <div className="max-h-44 overflow-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="sticky top-0 bg-white text-slate-500">
                        <tr className="border-b border-slate-100">
                          <th className="px-2.5 py-1.5">การทำงาน</th>
                          <th className="px-2.5 py-1.5">รหัส</th>
                          <th className="px-2.5 py-1.5">ชื่อ-นามสกุล</th>
                          <th className="px-2.5 py-1.5">แผนก</th>
                          <th className="px-2.5 py-1.5">กลุ่ม</th>
                          <th className="px-2.5 py-1.5">ผู้อนุมัติ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {preview.rows.slice(0, 50).map((r) => {
                          const exists = knownEmpIds.has(r.id);
                          return (
                            <tr key={r.id}>
                              <td className="px-2.5 py-1.5 whitespace-nowrap">
                                <span
                                  className={`inline-flex rounded px-1.5 py-0.5 font-medium ${
                                    exists
                                      ? 'bg-blue-50 text-blue-700'
                                      : 'bg-emerald-50 text-emerald-700'
                                  }`}
                                >
                                  {exists ? 'อัปเดต' : 'เพิ่มใหม่'}
                                </span>
                              </td>
                              <td className="px-2.5 py-1.5 font-mono font-semibold text-slate-900">{r.id}</td>
                              <td className="px-2.5 py-1.5 text-slate-800">{r.fullName}</td>
                              <td className="px-2.5 py-1.5 text-slate-600">{r.department}</td>
                              <td className="px-2.5 py-1.5 text-slate-600">
                                {EMPLOYMENT_TYPE_LABELS[r.employmentType === 'daily' ? 'daily' : 'monthly']}
                              </td>
                              <td className="px-2.5 py-1.5 font-mono text-slate-600">
                                {r.approverId || '-'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {preview.rows.length > 50 && (
                      <div className="px-3 py-1.5 text-center text-[11px] text-slate-400">
                        แสดง 50 แถวแรกจากทั้งหมด {preview.rows.length} แถว
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setImportModalOpen(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  disabled={preview.rows.length === 0}
                  onClick={() => void handleBulkImport()}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-40"
                >
                  นำเข้าพนักงาน ({preview.rows.length} คน)
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* MODAL: APPROVAL CHAIN EDITOR */}
      {chainForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={handleSaveChain}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">กำหนดสายการบังคับบัญชา</h3>
              <button
                type="button"
                onClick={() => setChainForm(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="font-medium text-slate-700">ชื่อสายการอนุมัติ</label>
                <input
                  type="text"
                  required
                  value={chainForm.name}
                  onChange={(e) => setChainForm({ ...chainForm, name: e.target.value })}
                  placeholder="เช่น สายอนุมัติแผนก Engineering"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-medium text-slate-700">ใช้บังคับกับ</label>
                  <select
                    value={chainForm.scopeType}
                    disabled={chainForm.id === 'CHAIN-DEFAULT'}
                    onChange={(e) =>
                      setChainForm({
                        ...chainForm,
                        scopeType: e.target.value as any,
                        scopeValue: e.target.value === 'default' ? '*' : chainForm.scopeValue,
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100"
                  >
                    <option value="department">แผนก (Department)</option>
                    <option value="position">ตำแหน่ง (Position)</option>
                    <option value="employee">รหัสพนักงาน (Employee ID)</option>
                    <option value="default">มาตรฐานทั้งองค์กร (*)</option>
                  </select>
                </div>
                <div>
                  <label className="font-medium text-slate-700">ชื่อแผนก / ตำแหน่ง / รหัส</label>
                  <input
                    type="text"
                    required
                    disabled={chainForm.scopeType === 'default'}
                    value={chainForm.scopeValue}
                    onChange={(e) => setChainForm({ ...chainForm, scopeValue: e.target.value })}
                    placeholder="เช่น Engineering"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100"
                  />
                </div>
              </div>

              <div className="border-t border-slate-100 pt-3">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-800">ลำดับขั้นผู้อนุมัติ</span>
                  <button
                    type="button"
                    onClick={() =>
                      setChainForm({
                        ...chainForm,
                        steps: [
                          ...chainForm.steps,
                          {
                            approverId: approverCandidates[0]?.id || 'EMP004',
                            label: `ผู้อนุมัติขั้นที่ ${chainForm.steps.length + 1}`,
                          },
                        ],
                      })
                    }
                    className="text-blue-700 hover:underline"
                  >
                    + เพิ่มลำดับขั้น
                  </button>
                </div>

                <div className="mt-2 space-y-2">
                  {chainForm.steps.map((st, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <span className="w-10 font-mono font-semibold text-slate-500">ขั้น {idx + 1}</span>
                      <select
                        value={st.approverId}
                        onChange={(e) => {
                          const next = [...chainForm.steps];
                          next[idx] = { ...next[idx], approverId: e.target.value };
                          setChainForm({ ...chainForm, steps: next });
                        }}
                        className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5"
                      >
                        {approverCandidates.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.id} · {c.fullName} ({c.position} — {ROLE_LABELS[c.role]})
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={st.label}
                        onChange={(e) => {
                          const next = [...chainForm.steps];
                          next[idx] = { ...next[idx], label: e.target.value };
                          setChainForm({ ...chainForm, steps: next });
                        }}
                        placeholder="ชื่อบทบาท"
                        className="w-36 rounded-lg border border-slate-300 px-2.5 py-1.5"
                      />
                      {chainForm.steps.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setChainForm({
                              ...chainForm,
                              steps: chainForm.steps.filter((_, i) => i !== idx),
                            })
                          }
                          className="p-1 text-red-500 hover:bg-red-50 rounded"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                onClick={() => setChainForm(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
              >
                บันทึกสายการอนุมัติ
              </button>
            </div>
          </form>
        </div>
      )}

      {/* CONFIRMATION DIALOG FOR GOOGLE SHEETS */}
      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={
          confirmAction?.type === 'create_sheet'
            ? 'ยืนยันการสร้าง Google Sheet ใหม่และเขียนข้อมูล'
            : 'ยืนยันการซิงค์และอัปเดตข้อมูล Google Sheets'
        }
        description="ระบบจะอัปเดตข้อมูลใบลา สรุปวันลาพนักงาน และประวัติการอนุมัติลงใน Google Sheets"
        details={
          confirmAction?.type === 'create_sheet'
            ? [`สร้าง Spreadsheet ใหม่ชื่อ "${confirmAction.title}"`, 'สร้าง 5 แท็บ: Leave_Requests_Monthly, Leave_Requests_Daily, Summary_Monthly, Summary_Daily, Approval_Audit_Log']
            : confirmAction?.type === 'sync_sheet'
              ? [`Spreadsheet ID: ${confirmAction.spreadsheetId}`, 'เขียนทับข้อมูลล่าสุดทั้ง 5 แท็บให้ตรงกับฐานข้อมูล (แยกกลุ่มรายเดือน / รายวัน)']
              : []
        }
        confirmLabel="ยืนยันดำเนินการ"
        loading={syncingSheets}
        onConfirm={() => void executeConfirmedWorkspaceAction()}
        onCancel={() => setConfirmAction(null)}
      />

      {/* CONFIRMATION DIALOG FOR EMPLOYEE DELETION */}
      <ConfirmDialog
        open={Boolean(deletingEmp)}
        variant="danger"
        title="ยืนยันการลบพนักงานรายบุคคล"
        description="คุณต้องการลบบัญชีพนักงานนี้ออกจากระบบใช่หรือไม่ (เหมาะสำหรับพนักงานที่ลาออกและไม่ใช้งานแล้ว)"
        details={
          deletingEmp
            ? [
                `พนักงาน: ${deletingEmp.id} · ${deletingEmp.fullName}`,
                `แผนก / ตำแหน่ง: ${deletingEmp.department} · ${deletingEmp.position}`,
                'ระบบจะลบข้อมูลพนักงาน ประวัติใบลา และเซสชันของบุคคลนี้แบบถาวร (หากต้องการเก็บประวัติย้อนหลัง แนะนำให้ซิงค์ลง Google Sheets ก่อนลบ หรือใช้ตัวเลือกระงับบัญชีชั่วคราวในหน้าจัดการ)',
              ]
            : []
        }
        confirmLabel="ยืนยันลบพนักงาน"
        loading={deletingBusy}
        onConfirm={() => void handleDeleteEmployee()}
        onCancel={() => setDeletingEmp(null)}
      />

      {/* CONFIRMATION DIALOG FOR YEAR-END RESET */}
      <ConfirmDialog
        open={yearResetConfirmOpen}
        variant="danger"
        title="ยืนยันการล้างประวัติใบลาเพื่อขึ้นรอบปีใหม่"
        description="ข้อมูลใบลาและประวัติการอนุมัติทั้งหมดในปีเดิมจะถูกลบออกอย่างถาวร เพื่อเริ่มต้นนับสิทธิ์วันลาในรอบปีใหม่"
        details={[
          'รายชื่อพนักงาน รหัส PIN แผนก สายอนุมัติ และเกณฑ์เวลาทำงาน จะยังคงอยู่ครบถ้วน',
          resetQuotasToDefault
            ? `รีเซ็ตโควตาพนักงานทุกคนเป็นค่าเริ่มต้น (พักร้อน ${formSettings.defaultAnnualDays} วัน / ลากิจ ${formSettings.defaultPersonalDays} วัน / ลาป่วย ${formSettings.defaultSickDays} วัน)`
            : 'คงโควตาวันลาประจำปีของพนักงานแต่ละคนไว้ตามค่าปัจจุบัน',
          syncStatus.lastSyncedAt
            ? `ซิงค์ Google Sheets ล่าสุดเมื่อ ${new Date(syncStatus.lastSyncedAt).toLocaleString('th-TH')}`
            : 'คำเตือน: ยังไม่พบประวัติการซิงค์ Google Sheets กรุณาสำรองข้อมูลก่อนหากต้องการเก็บประวัติปีเดิม',
        ]}
        confirmLabel="ยืนยันเริ่มรอบปีใหม่"
        loading={yearResetBusy}
        onConfirm={() => void handleYearReset()}
        onCancel={() => setYearResetConfirmOpen(false)}
      />

      {/* SETUP WIZARD MODAL */}
      <SetupWizardModal
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        currentAdmin={currentAdmin}
        settings={settings}
        chains={chains}
        googleUserEmail={googleUserEmail}
        onGoogleConnected={onGoogleConnected}
        onRefreshAll={async () => {
          await Promise.all([loadEmployees(1), onRefreshBootstrap()]);
        }}
        onToast={onToast}
      />
    </div>
  );
}
