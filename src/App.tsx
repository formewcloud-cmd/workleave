import {
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Eye,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Plus,
  Settings,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AdminBackOffice } from './components/AdminBackOffice.tsx';
import { ApproverPortal } from './components/ApproverPortal.tsx';
import { EmployeeDashboard } from './components/EmployeeDashboard.tsx';
import { HRDashboard } from './components/HRDashboard.tsx';
import { LeaveRequestForm } from './components/LeaveRequestForm.tsx';
import { LoginView } from './components/LoginView.tsx';
import { apiFetch, getStoredEmployeeToken, setStoredEmployeeToken } from './lib/api.ts';
import { initGoogleAuth } from './lib/googleAuth.ts';
import {
  ROLE_LABELS,
  type ApprovalChain,
  type ApprovalStep,
  type EmployeePublic,
  type Holiday,
  type LeaveBalanceItem,
  type LeaveRequestRecord,
  type SyncQueueStatus,
  type WorkSettings,
} from './shared/leaveTypes.ts';

type AppPage = 'dashboard' | 'request' | 'approvals' | 'hr_overview' | 'admin';

interface BootstrapData {
  settings: WorkSettings;
  holidays: Holiday[];
  chains: ApprovalChain[];
  myChain: ApprovalStep[];
  departments: string[];
  totalActiveEmployees: number;
  pendingApprovalCount: number;
  syncStatus: SyncQueueStatus;
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [employee, setEmployee] = useState<EmployeePublic | null>(null);
  const [balances, setBalances] = useState<LeaveBalanceItem[]>([]);
  const [myRequests, setMyRequests] = useState<LeaveRequestRecord[]>([]);
  const [loadingLeaves, setLoadingLeaves] = useState(false);
  const [bootstrap, setBootstrap] = useState<BootstrapData | null>(null);

  const [page, setPage] = useState<AppPage>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [googleUserEmail, setGoogleUserEmail] = useState<string | null>(null);

  const [toast, setToast] = useState<{ message: string; tone: 'success' | 'error' } | null>(null);
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');

  const showToast = useCallback((message: string, tone: 'success' | 'error' = 'success') => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const unsub = initGoogleAuth(
      (user) => setGoogleUserEmail(user.email || 'Google Connected'),
      () => setGoogleUserEmail(null)
    );
    return () => unsub();
  }, []);

  const loadBootstrap = useCallback(async () => {
    const data = await apiFetch<BootstrapData>('/api/bootstrap');
    setBootstrap(data);
    if (data.settings.companyName) {
      document.title = `${data.settings.companyName} — ระบบลางานและสายการอนุมัติองค์กร`;
    }
  }, []);

  const loadMyLeaves = useCallback(async () => {
    setLoadingLeaves(true);
    try {
      const res = await apiFetch<{ items: LeaveRequestRecord[]; balances: LeaveBalanceItem[] }>(
        '/api/leaves/mine'
      );
      setMyRequests(res.items);
      setBalances(res.balances);
    } catch (err: any) {
      showToast(err?.message || 'โหลดข้อมูลใบลาไม่สำเร็จ', 'error');
    } finally {
      setLoadingLeaves(false);
    }
  }, [showToast]);

  useEffect(() => {
    const token = getStoredEmployeeToken();
    if (!token) {
      setBooting(false);
      return;
    }

    apiFetch<{
      employee: EmployeePublic;
      balances: LeaveBalanceItem[];
      pendingApprovalCount: number;
    }>('/api/auth/me')
      .then(async (res) => {
        setEmployee(res.employee);
        setBalances(res.balances);
        if (res.employee.role === 'hr') {
          setPage('hr_overview');
        } else if (
          (res.employee.role === 'approver' || res.employee.role === 'admin') &&
          res.pendingApprovalCount > 0
        ) {
          setPage('approvals');
        }
        await Promise.all([loadBootstrap(), loadMyLeaves()]);
      })
      .catch(() => {
        setStoredEmployeeToken(null);
      })
      .finally(() => setBooting(false));
  }, [loadBootstrap, loadMyLeaves]);

  const handleLoginSuccess = async (data: {
    employee: EmployeePublic;
    balances: LeaveBalanceItem[];
    pendingApprovalCount: number;
  }) => {
    setEmployee(data.employee);
    setBalances(data.balances);
    if (data.employee.role === 'hr') {
      setPage('hr_overview');
    } else if (
      (data.employee.role === 'approver' || data.employee.role === 'admin') &&
      data.pendingApprovalCount > 0
    ) {
      setPage('approvals');
    } else {
      setPage('dashboard');
    }
    await Promise.all([loadBootstrap(), loadMyLeaves()]);
  };

  const handleLogout = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setStoredEmployeeToken(null);
    setEmployee(null);
    setBootstrap(null);
    setMyRequests([]);
    setPage('dashboard');
  };

  const handleChangePin = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/auth/change-pin', {
        method: 'POST',
        body: JSON.stringify({ currentPin, newPin }),
      });
      setPinModalOpen(false);
      setCurrentPin('');
      setNewPin('');
      showToast('เปลี่ยนรหัส PIN เรียบร้อยแล้ว');
    } catch (err: any) {
      showToast(err?.message || 'เปลี่ยนรหัส PIN ไม่สำเร็จ', 'error');
    }
  };

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        กำลังโหลดระบบ WorkLeave Enterprise...
      </div>
    );
  }

  if (!employee) {
    return <LoginView onLoginSuccess={handleLoginSuccess} />;
  }

  const isApproverOrAdmin =
    employee.role === 'approver' || employee.role === 'hr' || employee.role === 'admin';
  const canViewHrOverview = employee.role === 'hr' || employee.role === 'admin';
  const isAdminOnly = employee.role === 'admin';

  const pageTitleMap: Record<AppPage, string> = {
    dashboard: 'แดชบอร์ดการลาและโควตาคงเหลือ',
    request: 'ยื่นคำขอลางานใหม่',
    approvals: 'คิวอนุมัติคำขอลางาน',
    hr_overview: 'สรุปภาพรวมองค์กร & ติดตามรายการค้างอนุมัติ',
    admin: 'ระบบหลังบ้าน · องค์กรและ Google Sheets',
  };

  const navItems: Array<{
    id: AppPage;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: number;
    visible: boolean;
  }> = [
    {
      id: 'hr_overview',
      label: 'ภาพรวม & ติดตามค้างอนุมัติ',
      icon: Eye,
      visible: canViewHrOverview,
    },
    {
      id: 'approvals',
      label: 'คิวรออนุมัติ',
      icon: ClipboardCheck,
      badge: bootstrap?.pendingApprovalCount || 0,
      visible: isApproverOrAdmin,
    },
    {
      id: 'dashboard',
      label: 'ภาพรวมการลาของฉัน',
      icon: LayoutDashboard,
      visible: true,
    },
    {
      id: 'request',
      label: 'ยื่นคำขอลางาน',
      icon: Plus,
      visible: true,
    },
    {
      id: 'admin',
      label: 'จัดการหลังบ้าน & ชีต',
      icon: Settings,
      visible: isAdminOnly,
    },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 lg:flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Left Sidebar (256px) */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-64 shrink-0 flex-col justify-between border-r border-slate-200 bg-slate-900 text-slate-100 transition-transform lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="flex h-16 items-center justify-between gap-2 border-b border-slate-800 px-5">
            <button
              type="button"
              onClick={() => {
                setPage('dashboard');
                setMobileMenuOpen(false);
              }}
              title="กลับหน้าแรก"
              className="flex min-w-0 flex-1 items-center gap-2.5 text-left transition-opacity hover:opacity-85"
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white">
                <Building2 className="h-4 w-4" />
              </div>
              <span className="truncate text-sm font-bold tracking-tight text-white">
                {bootstrap?.settings.companyName || 'WorkLeave Enterprise'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-800 lg:hidden"
              aria-label="ปิดเมนู"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <nav className="space-y-1 p-3">
            {navItems
              .filter((item) => item.visible)
              .map((item) => {
                const Icon = item.icon;
                const active = page === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setPage(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors ${
                      active
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 whitespace-nowrap">
                      <Icon className="h-4 w-4 shrink-0" />
                      <span>{item.label}</span>
                    </span>
                    {typeof item.badge === 'number' && item.badge > 0 && (
                      <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-950 tabular-nums">
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
          </nav>
        </div>

        {/* Bottom Employee Account Panel */}
        <div className="border-t border-slate-800 p-4">
          <div className="rounded-lg bg-slate-800/70 p-3">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs font-semibold text-blue-400">{employee.id}</span>
              <span className="text-[11px] text-slate-400">{employee.department}</span>
            </div>
            <div className="mt-1 truncate text-sm font-semibold text-white">{employee.fullName}</div>
            <div className="mt-0.5 truncate text-xs text-slate-400">
              {ROLE_LABELS[employee.role]}
            </div>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setPinModalOpen(true)}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>เปลี่ยน PIN</span>
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-red-300"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>ออกระบบ</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar Contract: Breadcrumb Left, 1 Primary Action Right */}
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 lg:hidden"
              aria-label="เปิดเมนู"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex min-w-0 items-center gap-2 truncate text-sm">
              <button
                type="button"
                onClick={() => setPage('dashboard')}
                className="hidden max-w-[240px] truncate text-slate-400 transition-colors hover:text-blue-700 sm:inline"
                title="กลับหน้าแรก"
              >
                {bootstrap?.settings.companyName || 'WorkLeave'}
              </button>
              <span className="hidden text-slate-300 sm:inline">/</span>
              <h1 className="truncate font-semibold text-slate-900">{pageTitleMap[page]}</h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {page !== 'request' && (
              <button
                type="button"
                onClick={() => setPage('request')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>ยื่นใบลาใหม่</span>
              </button>
            )}
          </div>
        </header>

        {/* Viewport Content */}
        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6 lg:p-8">
          {!bootstrap ? (
            <div className="space-y-4">
              <div className="h-28 animate-pulse rounded-xl bg-slate-200/70" />
              <div className="h-64 animate-pulse rounded-xl bg-slate-200/70" />
            </div>
          ) : page === 'dashboard' ? (
            <EmployeeDashboard
              employee={employee}
              balances={balances}
              requests={myRequests}
              settings={bootstrap.settings}
              holidays={bootstrap.holidays}
              loading={loadingLeaves}
              onNewRequestClick={() => setPage('request')}
              onRefresh={async () => {
                await Promise.all([loadMyLeaves(), loadBootstrap()]);
              }}
              onToast={showToast}
            />
          ) : page === 'request' ? (
            <LeaveRequestForm
              employee={employee}
              balances={balances}
              settings={bootstrap.settings}
              holidays={bootstrap.holidays}
              myChain={bootstrap.myChain}
              onSubmitted={async (res) => {
                setBalances(res.balances);
                await Promise.all([loadMyLeaves(), loadBootstrap()]);
                setPage('dashboard');
                showToast(
                  `ส่งคำขอลา ${res.request.id} เรียบร้อยแล้ว${
                    res.autoSynced ? ' และซิงค์ Google Sheets อัตโนมัติแล้ว' : ''
                  }`
                );
              }}
              onCancelForm={() => setPage('dashboard')}
            />
          ) : page === 'approvals' && isApproverOrAdmin ? (
            <ApproverPortal
              employee={employee}
              settings={bootstrap.settings}
              onDecided={async () => {
                await Promise.all([loadBootstrap(), loadMyLeaves()]);
              }}
              onToast={showToast}
            />
          ) : page === 'hr_overview' && canViewHrOverview ? (
            <HRDashboard settings={bootstrap.settings} onToast={showToast} />
          ) : page === 'admin' && isAdminOnly ? (
            <AdminBackOffice
              currentAdmin={employee}
              settings={bootstrap.settings}
              holidays={bootstrap.holidays}
              chains={bootstrap.chains}
              departments={bootstrap.departments}
              syncStatus={bootstrap.syncStatus}
              googleUserEmail={googleUserEmail}
              onGoogleConnected={setGoogleUserEmail}
              onRefreshBootstrap={loadBootstrap}
              onCurrentAdminUpdated={(emp) => setEmployee(emp)}
              onToast={showToast}
            />
          ) : (
            <EmployeeDashboard
              employee={employee}
              balances={balances}
              requests={myRequests}
              settings={bootstrap.settings}
              holidays={bootstrap.holidays}
              loading={loadingLeaves}
              onNewRequestClick={() => setPage('request')}
              onRefresh={async () => {
                await Promise.all([loadMyLeaves(), loadBootstrap()]);
              }}
              onToast={showToast}
            />
          )}
        </main>
      </div>

      {/* Change PIN Modal */}
      {pinModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={handleChangePin}
            className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">เปลี่ยนรหัสผ่าน / PIN</h3>
              <button
                type="button"
                onClick={() => setPinModalOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="font-medium text-slate-700">รหัส PIN ปัจจุบัน</label>
                <input
                  type="password"
                  required
                  value={currentPin}
                  onChange={(e) => setCurrentPin(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="font-medium text-slate-700">รหัส PIN ใหม่ (4–12 ตัวอักษร)</label>
                <input
                  type="password"
                  required
                  minLength={4}
                  maxLength={12}
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPinModalOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
              >
                บันทึกรหัสใหม่
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 flex max-w-sm items-center gap-2.5 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg ${
            toast.tone === 'error'
              ? 'border-red-200 bg-red-50 text-red-800'
              : 'border-emerald-200 bg-white text-slate-900'
          }`}
        >
          <CheckCircle2
            className={`h-4 w-4 shrink-0 ${
              toast.tone === 'error' ? 'text-red-600' : 'text-emerald-600'
            }`}
          />
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  );
}
