import {
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileSpreadsheet,
  GitBranch,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ChangeEvent } from 'react';
import { apiFetch } from '../lib/api.ts';
import { getGoogleAccessToken, googleLogout, googleSignIn } from '../lib/googleAuth.ts';
import { downloadEmployeeCsvTemplate, parseEmployeeCsvText } from '../shared/csvImport.ts';
import {
  ROLE_LABELS,
  type ApprovalChain,
  type EmployeePublic,
  type WorkSettings,
} from '../shared/leaveTypes.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

interface SetupWizardModalProps {
  open: boolean;
  onClose: () => void;
  currentAdmin: EmployeePublic | null;
  settings: WorkSettings;
  chains: ApprovalChain[];
  googleUserEmail: string | null;
  onGoogleConnected: (email: string | null) => void;
  onRefreshAll: () => Promise<void>;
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

const STEPS = [
  { id: 1, title: 'องค์กร & ล้างข้อมูลทดลอง', icon: Building2 },
  { id: 2, title: 'เวลาทำงาน & โควตาวันลา', icon: Clock },
  { id: 3, title: 'นำเข้าพนักงาน (Excel/CSV)', icon: Users },
  { id: 4, title: 'Google Sheets & ส่งต่อ', icon: Rocket },
] as const;

export function SetupWizardModal({
  open,
  onClose,
  currentAdmin,
  settings,
  chains,
  googleUserEmail,
  onGoogleConnected,
  onRefreshAll,
  onToast,
}: SetupWizardModalProps) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [busy, setBusy] = useState(false);

  // Step 1 state
  const [companyName, setCompanyName] = useState(settings.companyName || 'WorkLeave Enterprise');
  const [adminFullName, setAdminFullName] = useState(currentAdmin?.fullName || '');
  const [adminNewPin, setAdminNewPin] = useState('');
  const [removeDemoEmployees, setRemoveDemoEmployees] = useState(false);
  const [demoResetDone, setDemoResetDone] = useState(false);

  // Step 2 state
  const [workForm, setWorkForm] = useState<WorkSettings>(settings);

  // Step 3 state
  const [csvText, setCsvText] = useState('');
  const [csvFileName, setCsvFileName] = useState<string | null>(null);
  const [approvers, setApprovers] = useState<EmployeePublic[]>([]);
  const defaultChain = chains.find((c) => c.id === 'CHAIN-DEFAULT');
  const [defaultApproverId, setDefaultApproverId] = useState(
    defaultChain?.steps[0]?.approverId || currentAdmin?.id || ''
  );

  // Step 4 state
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [confirmSheetAction, setConfirmSheetAction] = useState<
    null | { type: 'create_sheet'; title: string } | { type: 'sync_sheet'; spreadsheetId: string }
  >(null);

  useEffect(() => {
    if (!open) {
      setStep(1);
      return;
    }
    setCompanyName(settings.companyName || 'WorkLeave Enterprise');
    setAdminFullName(currentAdmin?.fullName || '');
    setWorkForm(settings);
    const chainDef = chains.find((c) => c.id === 'CHAIN-DEFAULT');
    setDefaultApproverId(chainDef?.steps[0]?.approverId || currentAdmin?.id || '');
  }, [open, settings, currentAdmin, chains]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && !confirmSheetAction) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, confirmSheetAction, onClose]);

  const loadApproverList = async () => {
    try {
      const res = await apiFetch<{ items: EmployeePublic[] }>('/api/employees/approvers');
      setApprovers(res.items);
      if (!res.items.some((a) => a.id === defaultApproverId) && res.items[0]) {
        setDefaultApproverId(res.items[0].id);
      }
    } catch {
      // Ignore
    }
  };

  useEffect(() => {
    if (open && step === 3) {
      void loadApproverList();
    }
  }, [open, step]);

  const parsedCsv = useMemo(() => parseEmployeeCsvText(csvText), [csvText]);

  const roleSummary = useMemo(() => {
    const counts = { employee: 0, approver: 0, hr: 0, admin: 0 };
    for (const r of parsedCsv.rows) {
      counts[r.role] += 1;
    }
    return counts;
  }, [parsedCsv.rows]);

  if (!open) return null;

  const loginUrl = typeof window !== 'undefined' ? window.location.origin : '';

  const handleSaveOrgInfo = async (closeAfter = false) => {
    setBusy(true);
    try {
      const nextName = companyName.trim() || 'WorkLeave Enterprise';
      await apiFetch('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({ ...settings, companyName: nextName }),
      });
      await onRefreshAll();
      onToast(`บันทึกชื่อองค์กร "${nextName}" แล้ว`);
      if (closeAfter) {
        onClose();
      } else {
        setStep(2);
      }
    } catch (err: any) {
      onToast(err?.message || 'บันทึกชื่อองค์กรไม่สำเร็จ', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleResetDemo = async () => {
    if (adminNewPin && (adminNewPin.trim().length < 4 || adminNewPin.trim().length > 12)) {
      onToast('รหัส PIN ใหม่ของ Admin ต้องมี 4–12 ตัวอักษร', 'error');
      return;
    }
    setBusy(true);
    try {
      await apiFetch('/api/admin/setup/reset-demo', {
        method: 'POST',
        body: JSON.stringify({
          companyName,
          adminFullName: adminFullName.trim() || undefined,
          adminNewPin: adminNewPin.trim() || undefined,
          removeDemoEmployees,
        }),
      });
      setDemoResetDone(true);
      setAdminNewPin('');
      await onRefreshAll();
      onToast(
        removeDemoEmployees
          ? 'ล้างข้อมูลตัวอย่างและบัญชีพนักงานทดลองเรียบร้อย พร้อมนำเข้าพนักงานจริง'
          : 'ล้างประวัติใบลาตัวอย่างเรียบร้อย (คงบัญชีพนักงานปัจจุบันไว้)'
      );
    } catch (err: any) {
      onToast(err?.message || 'ล้างข้อมูลตัวอย่างไม่สำเร็จ', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveWorkRules = async () => {
    setBusy(true);
    try {
      await apiFetch('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({
          ...workForm,
          companyName,
        }),
      });
      await onRefreshAll();
      onToast('บันทึกเกณฑ์เวลาทำงานและโควตาวันลาเริ่มต้นแล้ว');
      setStep(3);
    } catch (err: any) {
      onToast(err?.message || 'บันทึกเวลาทำงานไม่สำเร็จ', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCsvFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result);
      }
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const handleImportEmployees = async () => {
    if (parsedCsv.rows.length === 0) {
      onToast('ไม่พบข้อมูลพนักงานที่พร้อมนำเข้า กรุณาตรวจสอบรูปแบบ CSV', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch<{ imported: number }>('/api/admin/employees/import', {
        method: 'POST',
        body: JSON.stringify({ rows: parsedCsv.rows }),
      });
      onToast(`นำเข้าพนักงานสำเร็จ ${res.imported} รายการ (PIN เริ่มต้น: 1234)`);
      setCsvText('');
      setCsvFileName(null);
      await loadApproverList();
      await onRefreshAll();
    } catch (err: any) {
      onToast(err?.message || 'นำเข้าพนักงานไม่สำเร็จ', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDefaultApprover = async () => {
    if (!defaultApproverId) {
      setStep(4);
      return;
    }
    setBusy(true);
    try {
      await apiFetch('/api/admin/chains', {
        method: 'POST',
        body: JSON.stringify({
          id: 'CHAIN-DEFAULT',
          name: 'สายอนุมัติมาตรฐานองค์กร',
          scopeType: 'default',
          scopeValue: '*',
          steps: [{ approverId: defaultApproverId, label: 'ผู้อนุมัติหลัก' }],
        }),
      });
      await onRefreshAll();
      onToast('บันทึกผู้อนุมัติมาตรฐานเรียบร้อยแล้ว');
      setStep(4);
    } catch (err: any) {
      onToast(err?.message || 'บันทึกผู้อนุมัติไม่สำเร็จ', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleConnectGoogle = async () => {
    try {
      const res = await googleSignIn();
      onGoogleConnected(res.user.email || 'Google Connected');
      onToast(`เชื่อมต่อบัญชี ${res.user.email} สำหรับ Google Sheets แล้ว`);
    } catch (err: any) {
      onToast(err?.message || 'เชื่อมต่อ Google ไม่สำเร็จ', 'error');
    }
  };

  const executeConfirmedSheet = async () => {
    if (!confirmSheetAction) return;
    const token = getGoogleAccessToken();
    if (!token) {
      setConfirmSheetAction(null);
      onToast('กรุณาเชื่อมต่อ Google Account ก่อน', 'error');
      return;
    }
    setBusy(true);
    try {
      if (confirmSheetAction.type === 'create_sheet') {
        const res = await apiFetch<{ spreadsheetId: string; title: string }>('/api/sheets/create', {
          method: 'POST',
          bearerGoogleToken: token,
          body: JSON.stringify({ title: confirmSheetAction.title }),
        });
        setWorkForm((prev) => ({ ...prev, sheetsSpreadsheetId: res.spreadsheetId }));
        onToast(`สร้าง Google Sheet "${res.title}" และซิงค์ข้อมูลเรียบร้อย`);
      } else {
        const res = await apiFetch<{ syncedRequests: number; syncedEmployees: number }>(
          '/api/sheets/sync',
          {
            method: 'POST',
            bearerGoogleToken: token,
            body: JSON.stringify({ spreadsheetId: confirmSheetAction.spreadsheetId }),
          }
        );
        onToast(`ซิงค์สำเร็จ (${res.syncedRequests} ใบลา · ${res.syncedEmployees} พนักงาน)`);
      }
      await onRefreshAll();
    } catch (err: any) {
      onToast(err?.message || 'ซิงค์ Google Sheets ไม่สำเร็จ', 'error');
    } finally {
      setBusy(false);
      setConfirmSheetAction(null);
    }
  };

  const handleCopyLoginUrl = async () => {
    if (!loginUrl) return;
    try {
      await navigator.clipboard.writeText(loginUrl);
      setCopiedUrl(true);
      onToast('คัดลอกลิงก์เข้าสู่ระบบแล้ว สามารถส่งให้พนักงานเปิดใช้งานได้ทันที');
      setTimeout(() => setCopiedUrl(false), 3000);
    } catch {
      onToast('กรุณาคัดลอก URL จากช่องด้านบนด้วยตนเอง', 'error');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      onClick={() => {
        if (!busy && !confirmSheetAction) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-6 py-4 text-white">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600">
              <Rocket className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold">
                Setup Wizard · ตัวช่วยตั้งค่าระบบเริ่มต้นเพื่อส่งต่อองค์กร
              </h2>
              <p className="text-xs text-slate-300">
                ตั้งค่าครบ 4 ขั้นตอนภายในไม่กี่นาที พร้อมให้พนักงานใช้งานบน Windows, iOS และ Android
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
            aria-label="ปิด Setup Wizard"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Stepper Nav */}
        <div className="grid grid-cols-2 gap-2 border-b border-slate-200 bg-slate-50 px-6 py-3 sm:grid-cols-4">
          {STEPS.map((s) => {
            const Icon = s.icon;
            const active = step === s.id;
            const done = step > s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setStep(s.id as 1 | 2 | 3 | 4)}
                className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                  active
                    ? 'border-blue-600 bg-blue-50 font-semibold text-blue-900'
                    : done
                      ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                }`}
              >
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-semibold ${
                    active
                      ? 'bg-blue-700 text-white'
                      : done
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {done ? <Check className="h-3.5 w-3.5" /> : s.id}
                </span>
                <span className="line-clamp-1 flex items-center gap-1.5">
                  <Icon className="hidden h-3.5 w-3.5 shrink-0 sm:inline" />
                  {s.title}
                </span>
              </button>
            );
          })}
        </div>

        {/* Step Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {/* STEP 1: Organization & Clean Start */}
          {step === 1 && (
            <div className="space-y-6">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  ขั้นตอนที่ 1: กำหนดชื่อองค์กรและรีเซ็ตข้อมูลทดลอง
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  ปรับชื่อบริษัทที่จะแสดงในหน้า Login และแถบเมนู จากนั้นเลือกได้ว่าจะล้างข้อมูลตัวอย่างก่อนส่งมอบหรือไม่
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-slate-50/60 p-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">
                    ชื่อองค์กร / บริษัท (Company Name)
                  </label>
                  <input
                    type="text"
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="เช่น บริษัท ตัวอย่าง จำกัด"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    ชื่อผู้ดูแลระบบ ({currentAdmin?.id || 'Admin'})
                  </label>
                  <input
                    type="text"
                    value={adminFullName}
                    onChange={(e) => setAdminFullName(e.target.value)}
                    placeholder="ชื่อ-นามสกุลผู้ดูแลระบบ"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    ตั้ง PIN ใหม่สำหรับ Admin (เว้นว่างหากใช้ PIN เดิม)
                  </label>
                  <input
                    type="password"
                    value={adminNewPin}
                    onChange={(e) => setAdminNewPin(e.target.value)}
                    placeholder="แนะนำ 4–12 ตัวอักษร ก่อนใช้งานจริง"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                  />
                </div>
              </div>

              {/* Clean Start / Demo Reset */}
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                  <div className="flex-1 space-y-3">
                    <div>
                      <h4 className="text-sm font-semibold text-amber-950">
                        เริ่มต้นใช้งานจริง (ล้างข้อมูลใบลาตัวอย่าง)
                      </h4>
                      <p className="mt-0.5 text-xs text-amber-900/90">
                        ใช้เมื่อต้องการลบใบลาตัวอย่าง 6 รายการ ประวัติการอนุมัติ และคิวซิงค์เดิมออกทั้งหมดก่อนส่งให้พนักงานจริงใช้งาน
                      </p>
                    </div>

                    <label className="flex items-start gap-2.5 text-xs text-amber-950">
                      <input
                        type="checkbox"
                        checked={removeDemoEmployees}
                        onChange={(e) => setRemoveDemoEmployees(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-amber-400 text-amber-700"
                      />
                      <span>
                        <strong>ลบรายชื่อพนักงานตัวอย่างทั้ง 6 บัญชีออกด้วย</strong>{' '}
                        (เหลือเฉพาะบัญชี Admin ปัจจุบัน <code className="font-mono">{currentAdmin?.id}</code>{' '}
                        และซ่อนปุ่มลัดบัญชีทดลองในหน้า Login เพื่อรอ Import พนักงานจริงในขั้นตอนที่ 3)
                      </span>
                    </label>

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleResetDemo()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3.5 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>ล้างข้อมูลตัวอย่างเดี๋ยวนี้</span>
                      </button>
                      {demoResetDone && (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                          <CheckCircle2 className="h-4 w-4" />
                          ล้างข้อมูลตัวอย่างเรียบร้อยแล้ว
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: Work Rules & Default Quotas */}
          {step === 2 && (
            <div className="space-y-5">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  ขั้นตอนที่ 2: ตั้งค่าเวลาทำงาน วันทำงาน และสิทธิวันลาเริ่มต้น
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  ค่าเหล่านี้ใช้คำนวณชั่วโมงลาสุทธิอัตโนมัติ (หักเวลาพักกลางวัน) และใช้เป็นโควตาเริ่มต้นเมื่อนำเข้าพนักงานใหม่
                </p>
              </div>

              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700">เวลาเริ่มงาน</label>
                  <input
                    type="time"
                    value={workForm.workStart}
                    onChange={(e) => setWorkForm({ ...workForm, workStart: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">เวลาเลิกงาน</label>
                  <input
                    type="time"
                    value={workForm.workEnd}
                    onChange={(e) => setWorkForm({ ...workForm, workEnd: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">เริ่มพักกลางวัน</label>
                  <input
                    type="time"
                    value={workForm.breakStart}
                    onChange={(e) => setWorkForm({ ...workForm, breakStart: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">สิ้นสุดพักกลางวัน</label>
                  <input
                    type="time"
                    value={workForm.breakEnd}
                    onChange={(e) => setWorkForm({ ...workForm, breakEnd: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    ชั่วโมงทำงานมาตรฐานต่อวัน (ค่าเริ่มต้น 8 ชม.)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={24}
                    step={0.5}
                    value={workForm.hoursPerDay}
                    onChange={(e) => setWorkForm({ ...workForm, hoursPerDay: Number(e.target.value) })}
                    className="mt-1 w-36 rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">วันทำงานประจำสัปดาห์</label>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {WEEKDAY_NAMES.map((wd) => {
                      const active = workForm.workingDays.includes(wd.id);
                      return (
                        <button
                          key={wd.id}
                          type="button"
                          onClick={() => {
                            const next = active
                              ? workForm.workingDays.filter((x) => x !== wd.id)
                              : [...workForm.workingDays, wd.id];
                            setWorkForm({ ...workForm, workingDays: next });
                          }}
                          className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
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
                </div>
              </div>

              {workForm.workingDays.includes(6) && (
                <div className="space-y-2.5 rounded-xl border border-blue-200 bg-blue-50/50 p-3.5 text-xs">
                  <label className="flex items-center gap-2 font-medium text-blue-950">
                    <input
                      type="checkbox"
                      checked={Boolean(workForm.saturdayHalfDayEnabled)}
                      onChange={(e) =>
                        setWorkForm({
                          ...workForm,
                          saturdayHalfDayEnabled: e.target.checked,
                        })
                      }
                      className="h-4 w-4 rounded border-blue-400 text-blue-700"
                    />
                    <span>วันเสาร์ทำงานครึ่งวัน (ไม่มีพักกลางวัน · แบบ 5.5 วัน)</span>
                  </label>
                  {workForm.saturdayHalfDayEnabled && (
                    <div className="grid grid-cols-2 gap-3 sm:max-w-sm">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-700">
                          เวลาเริ่มงานวันเสาร์
                        </label>
                        <input
                          type="time"
                          value={workForm.saturdayWorkStart || '08:00'}
                          onChange={(e) =>
                            setWorkForm({ ...workForm, saturdayWorkStart: e.target.value })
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
                          value={workForm.saturdayWorkEnd || '12:00'}
                          onChange={(e) =>
                            setWorkForm({ ...workForm, saturdayWorkEnd: e.target.value })
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    พักร้อนเริ่มต้น (วัน/ปี)
                  </label>
                  <input
                    type="number"
                    value={workForm.defaultAnnualDays}
                    onChange={(e) =>
                      setWorkForm({ ...workForm, defaultAnnualDays: Number(e.target.value) })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm"
                  />
                  <div className="mt-1 text-[11px] text-slate-500">
                    = {workForm.defaultAnnualDays * workForm.hoursPerDay} ชม.
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    ลากิจเริ่มต้น (วัน/ปี)
                  </label>
                  <input
                    type="number"
                    value={workForm.defaultPersonalDays}
                    onChange={(e) =>
                      setWorkForm({ ...workForm, defaultPersonalDays: Number(e.target.value) })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm"
                  />
                  <div className="mt-1 text-[11px] text-slate-500">
                    = {workForm.defaultPersonalDays * workForm.hoursPerDay} ชม.
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    ลาป่วยเริ่มต้น (วัน/ปี)
                  </label>
                  <input
                    type="number"
                    value={workForm.defaultSickDays}
                    onChange={(e) =>
                      setWorkForm({ ...workForm, defaultSickDays: Number(e.target.value) })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm"
                  />
                  <div className="mt-1 text-[11px] text-slate-500">
                    = {workForm.defaultSickDays * workForm.hoursPerDay} ชม.
                  </div>
                </div>
              </div>

              <label className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950">
                <input
                  type="checkbox"
                  checked={workForm.allowOverQuotaPersonal}
                  onChange={(e) =>
                    setWorkForm({ ...workForm, allowOverQuotaPersonal: e.target.checked })
                  }
                  className="mt-0.5 h-4 w-4 rounded border-amber-400 text-amber-700"
                />
                <span>
                  <strong>อนุญาตให้พนักงาน "ลากิจเกินโควตา" ได้ (ยอดวันลาติดลบ)</strong>
                  <span className="mt-0.5 block text-[11px] text-amber-900">
                    ระบบจะแสดงยอดลากิจติดลบในหน้าสรุปรายคนของ HR เพื่อใช้พิจารณาหักค่าจ้างต่อไป
                  </span>
                </span>
              </label>
            </div>
          )}

          {/* STEP 3: Excel / CSV Import & Default Approver */}
          {step === 3 && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    ขั้นตอนที่ 3: นำเข้ารายชื่อพนักงานจาก Excel / CSV & ตั้งผู้อนุมัติหลัก
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    ดาวน์โหลดไฟล์ตัวอย่างไปเปิดแก้ใน Excel แล้ว Save As เป็น CSV (UTF-8) จากนั้นอัปโหลดเข้ามาได้เลย (PIN เริ่มต้น 1234)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => downloadEmployeeCsvTemplate()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>ดาวน์โหลดเทมเพลต CSV (เปิดใน Excel)</span>
                </button>
              </div>

              {/* Upload or Paste CSV */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50">
                    <Upload className="h-3.5 w-3.5 text-blue-700" />
                    <span>{csvFileName ? `ไฟล์ที่เลือก: ${csvFileName}` : 'เลือกไฟล์ .CSV จากเครื่อง'}</span>
                    <input
                      type="file"
                      accept=".csv,.txt"
                      onChange={handleCsvFileUpload}
                      className="sr-only"
                    />
                  </label>
                  <span className="text-[11px] text-slate-500">
                    คอลัมน์: รหัสพนักงาน, ชื่อ-นามสกุล, ตำแหน่ง, แผนก, สิทธิ์, ประเภท(รายเดือน/รายวัน), พักร้อน(ชม.), ลากิจ(ชม.), ลาป่วย(ชม.)
                  </span>
                </div>

                <textarea
                  rows={5}
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  placeholder="วางข้อมูลจาก Excel / CSV หรืออัปโหลดไฟล์ .csv ด้านบน (ระบบข้ามบรรทัดหัวตารางให้อัตโนมัติ)"
                  className="w-full rounded-lg border border-slate-300 bg-white p-3 font-mono text-xs text-slate-900"
                />

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs text-slate-600">
                    พบข้อมูลพร้อมนำเข้า:{' '}
                    <span className="font-mono font-semibold text-slate-900">
                      {parsedCsv.rows.length} คน
                    </span>
                    {parsedCsv.rows.length > 0 && (
                      <span className="ml-2 text-slate-500">
                        (พนักงาน {roleSummary.employee} · ผู้อนุมัติ {roleSummary.approver} · HR{' '}
                        {roleSummary.hr} · Admin {roleSummary.admin})
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busy || parsedCsv.rows.length === 0}
                    onClick={() => void handleImportEmployees()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-45"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>นำเข้าพนักงานเข้าฐานข้อมูล</span>
                  </button>
                </div>
              </div>

              {/* Default Approver Selector */}
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <GitBranch className="h-4 w-4 text-blue-700" />
                  <span>ผู้อนุมัติหลักมาตรฐานองค์กร (Default Approver)</span>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  เลือกผู้อนุมัติสำหรับแผนกที่ยังไม่ได้แยกสายเฉพาะ (สามารถเพิ่มสายอนุมัติแยกตามแผนกภายหลังได้ในเมนู สายการบังคับบัญชา)
                </p>
                <div className="mt-3">
                  <select
                    value={defaultApproverId}
                    onChange={(e) => setDefaultApproverId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 sm:max-w-md"
                  >
                    {approvers.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.id} · {a.fullName} ({a.position} — {ROLE_LABELS[a.role]})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}

          {/* STEP 4: Google Sheets & Hand-off Link */}
          {step === 4 && (
            <div className="space-y-5">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  ขั้นตอนที่ 4: เชื่อมต่อ Google Sheets & ลิงก์ส่งต่อพนักงาน
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  ตั้งค่าการซิงค์ข้อมูลใบลาลง Google Sheets แล้วคัดลอกลิงก์หน้า Login ส่งให้พนักงานใช้งานได้ทันที
                </p>
              </div>

              {/* Google Sheets Setup */}
              <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
                    Google Sheets (แยก 5 แท็บ รายเดือน / รายวัน อัตโนมัติ)
                  </span>
                  {!googleUserEmail ? (
                    <button
                      type="button"
                      onClick={() => void handleConnectGoogle()}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                    >
                      เชื่อมต่อ Google
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        void googleLogout();
                        onGoogleConnected(null);
                      }}
                      className="text-xs font-medium text-emerald-700 hover:underline"
                    >
                      {googleUserEmail} (ออกจากระบบ)
                    </button>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Spreadsheet ID
                  </label>
                  <div className="mt-1 flex gap-2">
                    <input
                      type="text"
                      value={workForm.sheetsSpreadsheetId}
                      onChange={(e) =>
                        setWorkForm({ ...workForm, sheetsSpreadsheetId: e.target.value })
                      }
                      placeholder="วาง Spreadsheet ID หรือกดสร้างชีตใหม่"
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await apiFetch('/api/admin/settings', {
                            method: 'PUT',
                            body: JSON.stringify({
                              ...settings,
                              ...workForm,
                              companyName,
                            }),
                          });
                          await onRefreshAll();
                          onToast('บันทึก Spreadsheet ID แล้ว');
                        } catch (err: any) {
                          onToast(err?.message || 'บันทึก Spreadsheet ID ไม่สำเร็จ', 'error');
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                    >
                      บันทึก ID
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={!googleUserEmail || busy}
                    onClick={() =>
                      setConfirmSheetAction({
                        type: 'create_sheet',
                        title: `${companyName} — Leave Sync`,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>สร้างชีตใหม่</span>
                  </button>
                  <button
                    type="button"
                    disabled={!googleUserEmail || !workForm.sheetsSpreadsheetId || busy}
                    onClick={() =>
                      setConfirmSheetAction({
                        type: 'sync_sheet',
                        spreadsheetId: workForm.sheetsSpreadsheetId,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                    <span>ซิงค์ข้อมูลทันที</span>
                  </button>
                </div>
              </div>

              {/* Hand-off Link Box */}
              <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4">
                <div className="text-sm font-semibold text-blue-950">
                  ลิงก์เข้าสู่ระบบสำหรับพนักงาน (ใช้ได้ทั้ง Windows, macOS, iOS และ Android)
                </div>
                <p className="mt-0.5 text-xs text-blue-900">
                  ส่งลิงก์นี้ให้พนักงานเปิดผ่าน Chrome / Safari / Edge แล้วกรอกรหัสพนักงานกับ PIN (เริ่มต้น 1234) เพื่อยื่นใบลาหรือกด "เพิ่มลงหน้าจอโฮม" เป็นแอปบนมือถือได้ทันที
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={loginUrl}
                    className="flex-1 rounded-lg border border-blue-200 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCopyLoginUrl()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
                  >
                    {copiedUrl ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copiedUrl ? 'คัดลอกแล้ว!' : 'คัดลอกลิงก์'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Controls */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          <button
            type="button"
            disabled={step === 1 || busy}
            onClick={() => setStep((s) => Math.max(1, s - 1) as 1 | 2 | 3 | 4)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>ย้อนกลับ</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {step === 1 && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveOrgInfo(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  <span>บันทึกและปิด</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveOrgInfo(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-5 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  <span>บันทึกและไปขั้นตอนที่ 2</span>
                  <ChevronRight className="h-4 w-4" />
                </button>
              </>
            )}
            {step === 2 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveWorkRules()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-5 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
              >
                <span>บันทึกและไปขั้นตอนที่ 3</span>
                <ChevronRight className="h-4 w-4" />
              </button>
            )}
            {step === 3 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveDefaultApprover()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-5 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
              >
                <span>บันทึกผู้อนุมัติและไปขั้นตอนที่ 4</span>
                <ChevronRight className="h-4 w-4" />
              </button>
            )}
            {step === 4 && (
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-5 py-2 text-xs font-medium text-white hover:bg-emerald-700"
              >
                <CheckCircle2 className="h-4 w-4" />
                <span>เสร็จสิ้นการตั้งค่า</span>
              </button>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(confirmSheetAction)}
        title={
          confirmSheetAction?.type === 'create_sheet'
            ? 'ยืนยันการสร้าง Google Sheet ใหม่และเขียนข้อมูล'
            : 'ยืนยันการซิงค์ข้อมูลลง Google Sheets'
        }
        description="ระบบจะสร้าง/อัปเดตข้อมูลใบลา สรุปวันลาพนักงาน และประวัติการอนุมัติลงใน Google Sheets ของบัญชี Google ที่เชื่อมต่อ"
        details={
          confirmSheetAction?.type === 'create_sheet'
            ? [`สร้าง Spreadsheet ชื่อ "${confirmSheetAction.title}"`]
            : confirmSheetAction?.type === 'sync_sheet'
              ? [`Spreadsheet ID: ${confirmSheetAction.spreadsheetId}`]
              : []
        }
        confirmLabel="ยืนยันดำเนินการ"
        loading={busy}
        onConfirm={() => void executeConfirmedSheet()}
        onCancel={() => setConfirmSheetAction(null)}
      />
    </div>
  );
}
