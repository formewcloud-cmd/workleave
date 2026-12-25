import { ArrowRight, Building2, KeyRound, ShieldCheck, UserCheck } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { apiFetch, setStoredEmployeeToken } from '../lib/api.ts';
import type { EmployeePublic, LeaveBalanceItem } from '../shared/leaveTypes.ts';

interface LoginViewProps {
  onLoginSuccess: (data: {
    employee: EmployeePublic;
    balances: LeaveBalanceItem[];
    pendingApprovalCount: number;
  }) => void;
}

const DEMO_ACCOUNTS = [
  {
    id: 'EMP001',
    pin: '1234',
    title: 'สมชาย ใจดี',
    roleLabel: 'พนักงาน 1 (Engineering)',
    hint: 'ยื่นใบลา · ดูยอดลาสะสม',
  },
  {
    id: 'EMP002',
    pin: '1234',
    title: 'ณัฐพล ศรีสวัสดิ์',
    roleLabel: 'พนักงาน 2 (Engineering)',
    hint: 'ยื่นใบลา · มีคำขอรออนุมัติ',
  },
  {
    id: 'EMP003',
    pin: '1234',
    title: 'กานดา พิทักษ์ธรรม',
    roleLabel: 'พนักงาน 3 (Sales)',
    hint: 'ยื่นใบลา · ดูประวัติการลา',
  },
  {
    id: 'EMP004',
    pin: '1234',
    title: 'วิภาดา รักงาน',
    roleLabel: 'ผู้อนุมัติ 1 (Eng Manager)',
    hint: 'อนุมัติใบลาแผนก Engineering',
  },
  {
    id: 'EMP005',
    pin: '1234',
    title: 'กิตติพงษ์ ชาญชัย',
    roleLabel: 'ผู้อนุมัติ 2 (Sales Manager)',
    hint: 'อนุมัติใบลาแผนก Sales',
  },
  {
    id: 'EMP006',
    pin: '1234',
    title: 'ธนกร วัฒนากูล',
    roleLabel: 'HR (สรุปภาพรวม)',
    hint: 'ติดตามรายการค้างอนุมัติ',
  },
  {
    id: 'EMP007',
    pin: '1234',
    title: 'นภัสสร ผู้ดูแลระบบ',
    roleLabel: 'Admin (หลังบ้าน)',
    hint: 'ตั้งค่าพนักงาน · สายอนุมัติ · ชีต',
  },
];

export function LoginView({ onLoginSuccess }: LoginViewProps) {
  const [companyName, setCompanyName] = useState('WorkLeave Enterprise');
  const [showDemoShortcuts, setShowDemoShortcuts] = useState(true);
  const [employeeId, setEmployeeId] = useState('EMP001');
  const [pin, setPin] = useState('1234');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    apiFetch<{ companyName: string; showDemoShortcuts: boolean }>('/api/public/branding')
      .then((res) => {
        if (res.companyName) {
          setCompanyName(res.companyName);
          document.title = `${res.companyName} — ระบบลางานและสายการอนุมัติองค์กร`;
        }
        setShowDemoShortcuts(res.showDemoShortcuts);
        if (!res.showDemoShortcuts) {
          setEmployeeId('');
          setPin('');
        }
      })
      .catch(() => {});
  }, []);

  const performLogin = async (empId: string, empPin: string) => {
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{
        token: string;
        employee: EmployeePublic;
        balances: LeaveBalanceItem[];
        pendingApprovalCount: number;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ employeeId: empId, pin: empPin }),
      });
      setStoredEmployeeToken(res.token);
      onLoginSuccess({
        employee: res.employee,
        balances: res.balances,
        pendingApprovalCount: res.pendingApprovalCount,
      });
    } catch (err: any) {
      setError(err?.message || 'เข้าสู่ระบบไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void performLogin(employeeId, pin);
  };

  return (
    <div className="min-h-screen bg-slate-50 lg:grid lg:grid-cols-12">
      {/* Left Architectural Hero Panel */}
      <div className="relative hidden overflow-hidden bg-slate-900 lg:col-span-7 lg:flex lg:flex-col lg:justify-between">
        {!imgError ? (
          <img
            src="/src/assets/images/workleave_office_hero_1794824031104.jpg"
            alt="WorkLeave Enterprise Office"
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className="absolute inset-0 h-full w-full object-cover opacity-55"
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-slate-900 via-slate-800 to-blue-950" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/95 via-slate-950/55 to-slate-900/40" />

        <div className="relative z-10 p-10">
          <div className="inline-flex min-w-0 max-w-full items-center gap-2.5 text-white">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white">
              <Building2 className="h-5 w-5" />
            </div>
            <span className="truncate text-lg font-bold tracking-tight">{companyName}</span>
          </div>
        </div>

        <div className="relative z-10 max-w-2xl p-10">
          <h1 className="text-3xl font-semibold leading-tight text-white [text-wrap:balance] xl:text-4xl">
            ระบบบริหารจัดการวันลาและสายการอนุมัติสำหรับองค์กรยุคใหม่
          </h1>
          <p className="mt-4 text-base leading-relaxed text-slate-200">
            ออกแบบมาเพื่อองค์กรที่มีพนักงานมากกว่า 400 คน เข้าสู่ระบบสะดวกผ่านรหัสพนักงาน
            คำนวณวันและชั่วโมงลาอัตโนมัติตามเวลาทำงานจริง ติดตามสถานะอนุมัติในระบบ และซิงค์ลง Google Sheets
          </p>

          <div className="mt-8 grid grid-cols-3 gap-6 border-t border-white/15 pt-6 text-sm text-slate-200">
            <div>
              <div className="font-mono text-xl font-semibold text-white tabular-nums">Sheets</div>
              <div className="mt-1 text-xs text-slate-300">ซิงค์ข้อมูลใบลาลง Google Sheets อัตโนมัติ</div>
            </div>
            <div>
              <div className="font-mono text-xl font-semibold text-white tabular-nums">8 ชม./วัน</div>
              <div className="mt-1 text-xs text-slate-300">คำนวณเศษชั่วโมงและวันหยุดอัตโนมัติ</div>
            </div>
            <div>
              <div className="font-mono text-xl font-semibold text-white tabular-nums">1-Step</div>
              <div className="mt-1 text-xs text-slate-300">อนุมัติตรงที่ผู้อนุมัติ · HR ดูภาพรวม</div>
            </div>
          </div>
        </div>
      </div>

      {/* Right Employee ID Login Panel */}
      <div className="flex min-h-screen flex-col justify-center px-6 py-10 sm:px-12 lg:col-span-5 lg:px-14">
        <div className="mx-auto w-full max-w-md">
          <div className="mb-8 flex min-w-0 items-center gap-2.5 lg:hidden">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-700 text-white">
              <Building2 className="h-5 w-5" />
            </div>
            <span className="truncate text-lg font-bold tracking-tight text-slate-900">{companyName}</span>
          </div>

          <h2 className="text-2xl font-semibold tracking-tight text-slate-900">
            เข้าสู่ระบบด้วยรหัสพนักงาน
          </h2>
          <p className="mt-1.5 text-sm text-slate-600">
            กรอกรหัสพนักงานและรหัส PIN ของคุณเพื่อยื่นใบลา ตรวจสอบยอดคงเหลือ หรืออนุมัติคำขอ
          </p>

          {error && (
            <div className="mt-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label htmlFor="emp-id" className="block text-sm font-medium text-slate-700">
                รหัสพนักงาน (Employee ID)
              </label>
              <div className="relative mt-1.5">
                <UserCheck className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  id="emp-id"
                  type="text"
                  required
                  value={employeeId}
                  onChange={(e) => setEmployeeId(e.target.value.toUpperCase())}
                  placeholder="เช่น EMP001 ถึง EMP007"
                  className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-10 pr-3.5 font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
              </div>
            </div>

            <div>
              <label htmlFor="emp-pin" className="block text-sm font-medium text-slate-700">
                รหัสผ่าน / PIN
              </label>
              <div className="relative mt-1.5">
                <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  id="emp-pin"
                  type="password"
                  required
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  placeholder="กรอกรหัส PIN (ค่าเริ่มต้น 1234)"
                  className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-10 pr-3.5 font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-800 disabled:opacity-60"
            >
              <span>{loading ? 'กำลังตรวจสอบ...' : 'เข้าสู่ระบบ'}</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>

          {/* Quick Switch Demo Role Shortcuts (shown only while demo data is active) */}
          {showDemoShortcuts && (
            <div className="mt-8 border-t border-slate-200 pt-6">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">
                  สลับบัญชีทดลองใช้งานด่วน (PIN: <span className="font-mono">1234</span>)
                </span>
                <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                  ลองใช้ได้ทุกตำแหน่ง
                </span>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {DEMO_ACCOUNTS.map((acc) => (
                  <button
                    key={acc.id}
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      setEmployeeId(acc.id);
                      setPin(acc.pin);
                      void performLogin(acc.id, acc.pin);
                    }}
                    className="group rounded-lg border border-slate-200 bg-white p-3 text-left transition-colors hover:border-blue-300 hover:bg-blue-50/40 disabled:opacity-50"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-blue-700">{acc.id}</span>
                      <span className="text-[11px] text-slate-400 group-hover:text-blue-600">เข้าใช้ →</span>
                    </div>
                    <div className="mt-1 truncate text-sm font-medium text-slate-900">{acc.title}</div>
                    <div className="mt-0.5 truncate text-xs text-slate-500">{acc.roleLabel}</div>
                    <div className="mt-1 truncate text-[11px] text-slate-400">{acc.hint}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
