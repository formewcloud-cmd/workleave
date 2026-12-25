import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api.ts';
import { getGoogleAccessToken } from '../lib/googleAuth.ts';
import {
  formatDurationSummary,
  formatHoursAsDays,
  formatThaiDateTime,
} from '../shared/leaveCalculator.ts';
import {
  EMPLOYMENT_TYPE_LABELS,
  LEAVE_STATUS_META,
  LEAVE_TYPE_META,
  type EmployeePublic,
  type LeaveRequestRecord,
  type WorkSettings,
} from '../shared/leaveTypes.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

interface ApproverPortalProps {
  employee: EmployeePublic;
  settings: WorkSettings;
  onDecided: (pendingCount: number) => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'error') => void;
}

interface OverlapItem {
  id: string;
  employeeId: string;
  employeeName: string;
  employeePosition: string;
  leaveType: keyof typeof LEAVE_TYPE_META;
  startDatetime: string;
  endDatetime: string;
  totalHours: number;
  status: keyof typeof LEAVE_STATUS_META;
}

export function ApproverPortal({
  employee,
  settings,
  onDecided,
  onToast,
}: ApproverPortalProps) {
  const [tab, setTab] = useState<'pending' | 'history' | 'all'>('pending');
  const [loading, setLoading] = useState(true);
  const [pendingList, setPendingList] = useState<LeaveRequestRecord[]>([]);
  const [historyList, setHistoryList] = useState<LeaveRequestRecord[]>([]);
  const [allOrgList, setAllOrgList] = useState<LeaveRequestRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [overlaps, setOverlaps] = useState<OverlapItem[]>([]);
  const [loadingOverlap, setLoadingOverlap] = useState(false);

  const [attachmentPreview, setAttachmentPreview] = useState<{
    fileName: string;
    mimeType: string;
    dataUrl: string;
  } | null>(null);

  const [pendingConfirm, setPendingConfirm] = useState<{
    action: 'approved' | 'rejected';
    request: LeaveRequestRecord;
  } | null>(null);

  const loadApprovals = async () => {
    setLoading(true);
    try {
      const data = await apiFetch<{
        pendingForMe: LeaveRequestRecord[];
        actedByMe: LeaveRequestRecord[];
        allOrg: LeaveRequestRecord[];
      }>('/api/leaves/approvals');
      setPendingList(data.pendingForMe);
      setHistoryList(data.actedByMe);
      setAllOrgList(data.allOrg);

      const activeList =
        tab === 'pending'
          ? data.pendingForMe
          : tab === 'history'
            ? data.actedByMe
            : data.allOrg;
      if (activeList.length > 0 && !activeList.some((x) => x.id === selectedId)) {
        setSelectedId(activeList[0].id);
      } else if (activeList.length === 0) {
        setSelectedId(null);
      }
    } catch (err: any) {
      onToast(err?.message || 'โหลดรายการอนุมัติไม่สำเร็จ', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadApprovals();
  }, []);

  const currentList =
    tab === 'pending' ? pendingList : tab === 'history' ? historyList : allOrgList;
  const selectedReq = currentList.find((r) => r.id === selectedId) || currentList[0] || null;

  useEffect(() => {
    if (!selectedReq) {
      setOverlaps([]);
      return;
    }
    setLoadingOverlap(true);
    apiFetch<{ items: OverlapItem[] }>(
      `/api/leaves/team-overlap?start=${encodeURIComponent(selectedReq.startDatetime)}&end=${encodeURIComponent(
        selectedReq.endDatetime
      )}&department=${encodeURIComponent(selectedReq.employeeDepartment)}&excludeRequestId=${encodeURIComponent(
        selectedReq.id
      )}`
    )
      .then((res) => setOverlaps(res.items))
      .catch(() => setOverlaps([]))
      .finally(() => setLoadingOverlap(false));
  }, [selectedReq?.id]);

  const executeDecision = async (action: 'approved' | 'rejected', req: LeaveRequestRecord) => {
    setPendingConfirm(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        request: LeaveRequestRecord;
        pendingApprovalCount: number;
        autoSynced: boolean;
      }>(`/api/leaves/${req.id}/decide`, {
        method: 'POST',
        includeGoogleToken: true,
        body: JSON.stringify({ action, comment }),
      });

      setComment('');
      onToast(
        action === 'approved'
          ? `อนุมัติคำขอ ${req.id} เรียบร้อยแล้ว${res.autoSynced ? ' และซิงค์ Google Sheets แล้ว' : ''}`
          : `ปฏิเสธคำขอ ${req.id} เรียบร้อยแล้ว`
      );
      await loadApprovals();
      await onDecided(res.pendingApprovalCount);
    } catch (err: any) {
      onToast(err?.message || 'ดำเนินการไม่สำเร็จ', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecisionClick = (action: 'approved' | 'rejected') => {
    if (!selectedReq) return;
    if (action === 'rejected' && !comment.trim()) {
      onToast('กรุณาระบุเหตุผลในการไม่อนุมัติ', 'error');
      return;
    }
    if (getGoogleAccessToken()) {
      setPendingConfirm({ action, request: selectedReq });
    } else {
      void executeDecision(action, selectedReq);
    }
  };

  const handleOpenAttachment = async (reqId: string, attachmentId?: string) => {
    try {
      const qs = attachmentId ? `?attachmentId=${encodeURIComponent(attachmentId)}` : '';
      const data = await apiFetch<{ fileName: string; mimeType: string; dataUrl: string }>(
        `/api/leaves/${reqId}/attachment${qs}`
      );
      setAttachmentPreview(data);
    } catch (err: any) {
      onToast(err?.message || 'เปิดไฟล์แนบไม่สำเร็จ', 'error');
    }
  };

  const currentStepForSelected =
    selectedReq?.chainSnapshot.find((s) => s.stepOrder === selectedReq.currentStep) || null;
  const canActOnSelected =
    selectedReq &&
    selectedReq.status === 'pending' &&
    (selectedReq.employeeId !== employee.id || employee.role === 'admin') &&
    (currentStepForSelected?.approverId === employee.id ||
      employee.role === 'hr' ||
      employee.role === 'admin');
  const actingOnBehalf =
    Boolean(canActOnSelected && currentStepForSelected && currentStepForSelected.approverId !== employee.id);

  const nextStepForSelected =
    selectedReq && selectedReq.currentStep < selectedReq.totalSteps
      ? selectedReq.chainSnapshot.find((s) => s.stepOrder === selectedReq.currentStep + 1)
      : null;

  return (
    <div className="space-y-5">
      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
          <button
            type="button"
            onClick={() => {
              setTab('pending');
              setSelectedId(pendingList[0]?.id || null);
            }}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              tab === 'pending'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            รออนุมัติโดยฉัน ({pendingList.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('history');
              setSelectedId(historyList[0]?.id || null);
            }}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              tab === 'history'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            ประวัติที่พิจารณา ({historyList.length})
          </button>
          {(employee.role === 'hr' || employee.role === 'admin') && (
            <button
              type="button"
              onClick={() => {
                setTab('all');
                setSelectedId(allOrgList[0]?.id || null);
              }}
              className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                tab === 'all'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              ทั้งองค์กร ({allOrgList.length})
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="h-80 animate-pulse rounded-xl bg-slate-200/70 lg:col-span-5" />
          <div className="h-80 animate-pulse rounded-xl bg-slate-200/70 lg:col-span-7" />
        </div>
      ) : currentList.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-slate-200 bg-white px-6 py-16 text-center">
          <CheckCircle2 className="h-10 w-10 text-emerald-500" />
          <h3 className="mt-3 text-base font-semibold text-slate-900">
            {tab === 'pending' ? 'ไม่มีคำขอลารอการอนุมัติในคิวของคุณ' : 'ยังไม่มีประวัติการพิจารณา'}
          </h3>
          <p className="mt-1 text-xs text-slate-500">
            เมื่อพนักงานในสายการบังคับบัญชายื่นใบลา รายการจะปรากฏในคิวนี้ทันที
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left Queue List */}
          <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-5">
            {currentList.map((r) => {
              const active = selectedReq?.id === r.id;
              const tMeta = LEAVE_TYPE_META[r.leaveType];
              const sMeta = LEAVE_STATUS_META[r.status];
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setSelectedId(r.id)}
                  className={`block w-full px-4 py-3.5 text-left transition-colors ${
                    active ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-slate-500 tabular-nums">
                      {r.id} · {r.employeeId}
                    </span>
                    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${sMeta.textClass}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${sMeta.dotClass}`} />
                      {sMeta.label}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold text-slate-900">
                      {r.employeeName}
                    </span>
                    <span className={`shrink-0 text-xs font-semibold ${tMeta.color}`}>
                      {tMeta.shortLabel} · {r.totalHours} ชม.
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-xs text-slate-500">
                    <span className="truncate">
                      {r.employeeDepartment} · {r.employeePosition} ·{' '}
                      <span
                        className={
                          r.employmentType === 'daily'
                            ? 'font-medium text-amber-700'
                            : 'font-medium text-blue-700'
                        }
                      >
                        {EMPLOYMENT_TYPE_LABELS[r.employmentType === 'daily' ? 'daily' : 'monthly']}
                      </span>
                    </span>
                    {r.leaveType === 'personal' &&
                    r.requesterPersonalBalance &&
                    r.requesterPersonalBalance.remainingHours < 0 ? (
                      <span className="shrink-0 font-mono text-[11px] font-semibold text-rose-700 tabular-nums">
                        เกินโควตา ({r.requesterPersonalBalance.remainingHours} ชม.)
                      </span>
                    ) : (
                      <span className="shrink-0 font-mono text-[11px] tabular-nums">
                        ขั้น {r.currentStep}/{r.totalSteps}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right Detailed Inspector */}
          {selectedReq && (
            <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                  <div className="font-mono text-xs text-slate-500">
                    {selectedReq.id} · {selectedReq.employeeId}
                  </div>
                  <h3 className="mt-1 text-lg font-semibold text-slate-900">
                    {selectedReq.employeeName}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {selectedReq.employeePosition} · แผนก {selectedReq.employeeDepartment} · พนักงาน
                    <span
                      className={
                        selectedReq.employmentType === 'daily'
                          ? 'ml-1 font-semibold text-amber-700'
                          : 'ml-1 font-semibold text-blue-700'
                      }
                    >
                      {EMPLOYMENT_TYPE_LABELS[selectedReq.employmentType === 'daily' ? 'daily' : 'monthly']}
                    </span>
                  </p>
                </div>
                <div className="text-right">
                  <div className={`text-sm font-semibold ${LEAVE_TYPE_META[selectedReq.leaveType].color}`}>
                    {LEAVE_TYPE_META[selectedReq.leaveType].label}
                  </div>
                  <div className="mt-0.5 font-mono text-base font-semibold text-slate-900 tabular-nums">
                    {formatDurationSummary(selectedReq.totalHours, settings.hoursPerDay)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs sm:grid-cols-2">
                <div>
                  <span className="text-slate-500">วัน-เวลาเริ่มต้น</span>
                  <div className="mt-0.5 font-mono font-medium text-slate-900">
                    {formatThaiDateTime(selectedReq.startDatetime)}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">วัน-เวลาสิ้นสุด</span>
                  <div className="mt-0.5 font-mono font-medium text-slate-900">
                    {formatThaiDateTime(selectedReq.endDatetime)}
                  </div>
                </div>
              </div>

              {selectedReq.leaveType === 'personal' &&
                selectedReq.requesterPersonalBalance &&
                (selectedReq.requesterPersonalBalance.remainingHours < 0 ||
                  selectedReq.requesterPersonalBalance.overQuotaHours > 0) && (
                  <div className="flex items-start gap-2.5 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                    <div className="space-y-1">
                      <div className="font-semibold">
                        คำขอลากิจเกินโควตา (ยอดคงเหลือติดลบ {selectedReq.requesterPersonalBalance.remainingHours} ชม. /{' '}
                        {formatHoursAsDays(
                          selectedReq.requesterPersonalBalance.remainingHours,
                          settings.hoursPerDay
                        )}
                        )
                      </div>
                      <div className="text-rose-800">
                        สิทธิ์ลากิจทั้งปี {selectedReq.requesterPersonalBalance.quotaHours} ชม. · ใช้แล้ว{' '}
                        {selectedReq.requesterPersonalBalance.usedHours} ชม. · รออนุมัติ{' '}
                        {selectedReq.requesterPersonalBalance.pendingHours} ชม. —{' '}
                        หากอนุมัติ ยอดติดลบจะแสดงในรายงาน HR เพื่อพิจารณาหักค่าจ้างต่อไป
                      </div>
                    </div>
                  </div>
                )}

              <div>
                <div className="text-xs font-medium text-slate-500">เหตุผลการลา</div>
                <p className="mt-1.5 rounded-lg border border-slate-200 bg-slate-50/50 p-3.5 text-sm leading-relaxed text-slate-800">
                  {selectedReq.reason}
                </p>
              </div>

              {selectedReq.hasAttachment && (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-500">
                    เอกสารประกอบการลา ({selectedReq.attachments?.length || 1} ไฟล์)
                  </div>
                  {selectedReq.attachments && selectedReq.attachments.length > 0 ? (
                    selectedReq.attachments.map((att) => (
                      <div
                        key={att.id}
                        className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <FileText className="h-4 w-4 shrink-0 text-blue-700" />
                          <span className="truncate text-xs font-medium text-slate-800">
                            {att.fileName}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleOpenAttachment(selectedReq.id, att.id)}
                          className="rounded-md border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 whitespace-nowrap"
                        >
                          เปิดดูเอกสาร
                        </button>
                      </div>
                    ))
                  ) : (
                    <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileText className="h-4 w-4 shrink-0 text-blue-700" />
                        <span className="truncate text-xs font-medium text-slate-800">
                          เอกสารประกอบ: {selectedReq.attachmentName}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleOpenAttachment(selectedReq.id)}
                        className="rounded-md border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 whitespace-nowrap"
                      >
                        เปิดดูเอกสาร
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Team Overlap Insight */}
              <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                  <Users className="h-3.5 w-3.5 text-slate-600" />
                  <span>เพื่อนร่วมแผนก {selectedReq.employeeDepartment} ที่ลาในช่วงเดียวกัน</span>
                </div>
                {loadingOverlap ? (
                  <div className="mt-2 text-xs text-slate-400">กำลังตรวจสอบตารางทีม...</div>
                ) : overlaps.length === 0 ? (
                  <div className="mt-1.5 text-xs text-emerald-700">
                    ไม่พบการลาทับซ้อนกับเพื่อนร่วมแผนกในช่วงเวลานี้
                  </div>
                ) : (
                  <ul className="mt-2 space-y-1.5">
                    {overlaps.map((ov) => (
                      <li
                        key={ov.id}
                        className="flex items-center justify-between rounded border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-xs text-amber-900"
                      >
                        <span className="flex items-center gap-1.5">
                          <AlertCircle className="h-3.5 w-3.5 text-amber-600" />
                          {ov.employeeName} ({ov.employeePosition})
                        </span>
                        <span className="font-mono text-[11px] tabular-nums">
                          {LEAVE_TYPE_META[ov.leaveType].shortLabel} · {LEAVE_STATUS_META[ov.status].label}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Approval Steps */}
              <div>
                <div className="text-xs font-medium text-slate-500">สายการอนุมัติ</div>
                <div className="mt-2 space-y-2">
                  {selectedReq.chainSnapshot.map((step) => {
                    const approvedLog = selectedReq.logs.find(
                      (l) => l.stepOrder === step.stepOrder && l.action === 'approved'
                    );
                    const rejectedLog = selectedReq.logs.find(
                      (l) => l.stepOrder === step.stepOrder && l.action === 'rejected'
                    );
                    const isCurrent =
                      selectedReq.status === 'pending' && selectedReq.currentStep === step.stepOrder;
                    return (
                      <div
                        key={step.stepOrder}
                        className={`flex items-center justify-between rounded-lg border px-3.5 py-2.5 text-xs ${
                          isCurrent
                            ? 'border-blue-300 bg-blue-50/50'
                            : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <span className="font-mono font-semibold text-slate-600">
                            ขั้น {step.stepOrder}
                          </span>
                          <div>
                            <div className="font-semibold text-slate-900">{step.approverName}</div>
                            <div className="text-slate-500">{step.label}</div>
                          </div>
                        </div>
                        <div className="text-right">
                          {approvedLog ? (
                            <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                              <Check className="h-3.5 w-3.5" /> อนุมัติแล้ว
                            </span>
                          ) : rejectedLog ? (
                            <span className="inline-flex items-center gap-1 font-medium text-red-700">
                              <XCircle className="h-3.5 w-3.5" /> ไม่อนุมัติ
                            </span>
                          ) : isCurrent ? (
                            <span className="inline-flex items-center gap-1 font-medium text-blue-700">
                              <Clock className="h-3.5 w-3.5" /> รอพิจารณา
                            </span>
                          ) : (
                            <span className="text-slate-400">รอลำดับก่อนหน้า</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Approve / Reject Controls */}
              {canActOnSelected && (
                <div className="border-t border-slate-200 pt-4">
                  {actingOnBehalf && currentStepForSelected && (
                    <div className="mb-3 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
                      กำลังพิจารณาแทนผู้อนุมัติ: <span className="font-semibold">{currentStepForSelected.approverName}</span>
                    </div>
                  )}
                  <label htmlFor="approver-comment" className="block text-xs font-medium text-slate-700">
                    หมายเหตุ / เหตุผลประกอบการพิจารณา <span className="text-slate-400">(จำเป็นต้องระบุหากไม่อนุมัติ)</span>
                  </label>
                  <textarea
                    id="approver-comment"
                    rows={2}
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    placeholder="พิมพ์ความเห็นเพิ่มเติมถึงพนักงานหรือผู้อนุมัติขั้นถัดไป..."
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                  <div className="mt-3 flex flex-wrap items-center justify-end gap-2.5">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleDecisionClick('rejected')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-600 transition-colors hover:bg-red-50 disabled:opacity-50"
                    >
                      <XCircle className="h-4 w-4" />
                      <span>ไม่อนุมัติ (Reject)</span>
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleDecisionClick('approved')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      <span>
                        {nextStepForSelected ? 'อนุมัติและส่งต่อขั้นถัดไป' : 'อนุมัติคำขอลา (Approve)'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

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

      <ConfirmDialog
        open={Boolean(pendingConfirm)}
        title={
          pendingConfirm?.action === 'approved'
            ? 'ยืนยันการอนุมัติและซิงค์ Google Sheets'
            : 'ยืนยันการปฏิเสธคำขอลาและซิงค์ Google Sheets'
        }
        description="ระบบจะบันทึกผลการพิจารณาและซิงค์ข้อมูลไปยัง Google Sheets ที่เชื่อมต่ออยู่"
        details={[
          `ใบลา: ${pendingConfirm?.request.id} · ${pendingConfirm?.request.employeeName}`,
          'อัปเดตสถานะคำขอในระบบให้พนักงานเห็นทันที',
          settings.sheetsSpreadsheetId
            ? `อัปเดตตาราง Google Sheet: ${settings.sheetsSpreadsheetTitle || settings.sheetsSpreadsheetId}`
            : 'อัปเดตคิวซิงค์ Google Sheets',
        ]}
        variant={pendingConfirm?.action === 'rejected' ? 'danger' : 'primary'}
        confirmLabel={pendingConfirm?.action === 'approved' ? 'ยืนยันอนุมัติ' : 'ยืนยันไม่อนุมัติ'}
        loading={submitting}
        onConfirm={() => {
          if (pendingConfirm) {
            void executeDecision(pendingConfirm.action, pendingConfirm.request);
          }
        }}
        onCancel={() => setPendingConfirm(null)}
      />
    </div>
  );
}
