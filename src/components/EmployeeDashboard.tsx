import {
  Calendar,
  Edit3,
  Eye,
  FileText,
  Filter,
  Plus,
  X,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import { apiFetch } from '../lib/api.ts';
import {
  formatDurationSummary,
  formatHoursAsDays,
  formatThaiDateTime,
} from '../shared/leaveCalculator.ts';
import {
  LEAVE_STATUS_META,
  LEAVE_TYPE_META,
  type EmployeePublic,
  type Holiday,
  type LeaveBalanceItem,
  type LeaveRequestRecord,
  type LeaveStatus,
  type LeaveType,
  type WorkSettings,
} from '../shared/leaveTypes.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { LeaveEditModal } from './LeaveEditModal.tsx';

const LOG_ACTION_LABELS: Record<string, string> = {
  submitted: 'ยื่นคำขอ',
  approved: 'อนุมัติ',
  rejected: 'ไม่อนุมัติ',
  cancelled: 'ยกเลิก',
  edited: 'แก้ไขใบลา / แนบเอกสาร',
};

interface EmployeeDashboardProps {
  employee: EmployeePublic;
  balances: LeaveBalanceItem[];
  requests: LeaveRequestRecord[];
  settings: WorkSettings;
  holidays: Holiday[];
  loading: boolean;
  onNewRequestClick: () => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'error') => void;
}

export function EmployeeDashboard({
  balances,
  requests,
  settings,
  holidays,
  loading,
  onNewRequestClick,
  onRefresh,
  onToast,
}: EmployeeDashboardProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | LeaveStatus>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | LeaveType>('all');
  const [selectedReq, setSelectedReq] = useState<LeaveRequestRecord | null>(null);
  const [editTarget, setEditTarget] = useState<LeaveRequestRecord | null>(null);
  const [cancelTarget, setCancelTarget] = useState<LeaveRequestRecord | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [attachmentPreview, setAttachmentPreview] = useState<{
    fileName: string;
    mimeType: string;
    dataUrl: string;
  } | null>(null);

  const filteredRequests = requests.filter((r) => {
    if (statusFilter !== 'all' && r.status !== statusFilter) return false;
    if (typeFilter !== 'all' && r.leaveType !== typeFilter) return false;
    return true;
  });

  const handleOpenAttachment = async (reqId: string, attachmentId?: string) => {
    try {
      const qs = attachmentId ? `?attachmentId=${encodeURIComponent(attachmentId)}` : '';
      const data = await apiFetch<{ fileName: string; mimeType: string; dataUrl: string }>(
        `/api/leaves/${reqId}/attachment${qs}`
      );
      setAttachmentPreview(data);
    } catch (err: any) {
      onToast(err?.message || 'ไม่สามารถเปิดไฟล์แนบได้', 'error');
    }
  };

  const handleConfirmCancel = async () => {
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      await apiFetch(`/api/leaves/${cancelTarget.id}/cancel`, {
        method: 'POST',
        includeGoogleToken: true,
      });
      onToast(`ยกเลิกคำขอ ${cancelTarget.id} เรียบร้อยแล้ว`);
      setCancelTarget(null);
      setSelectedReq(null);
      await onRefresh();
    } catch (err: any) {
      onToast(err?.message || 'ยกเลิกคำขอไม่สำเร็จ', 'error');
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 1. Summary of Leave Quotas (Annual / Personal / Sick) */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {balances.map((b) => {
          const meta = LEAVE_TYPE_META[b.type];
          const isNegative = b.remainingHours < 0;
          const usedPct = b.quotaHours > 0 ? Math.min(100, (b.usedHours / b.quotaHours) * 100) : 0;
          const pendingPct =
            b.quotaHours > 0 ? Math.min(100 - usedPct, (b.pendingHours / b.quotaHours) * 100) : 0;

          return (
            <div
              key={b.type}
              className={`rounded-xl border bg-white p-5 ${
                isNegative ? 'border-rose-200 ring-1 ring-rose-100' : 'border-slate-200'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-900">{meta.label}</span>
                  {isNegative && (
                    <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 ring-1 ring-inset ring-rose-200">
                      เกินโควตา (ติดลบ)
                    </span>
                  )}
                </div>
                <span className="font-mono text-xs text-slate-500 tabular-nums">
                  สิทธิ์ปีนี้ {formatHoursAsDays(b.quotaHours, settings.hoursPerDay)} ({b.quotaHours} ชม.)
                </span>
              </div>

              <div className="mt-3 flex items-baseline gap-2">
                <span
                  className={`font-mono text-3xl font-semibold tabular-nums ${
                    isNegative ? 'text-rose-700' : 'text-slate-900'
                  }`}
                >
                  {b.remainingHours}
                </span>
                <span className={`text-sm ${isNegative ? 'font-medium text-rose-700' : 'text-slate-500'}`}>
                  ชม. คงเหลือ ({formatHoursAsDays(b.remainingHours, settings.hoursPerDay)})
                </span>
              </div>

              {/* Clean Segmented Progress Bar */}
              <div className="mt-3 flex h-2 w-full overflow-hidden rounded-full bg-slate-100">
                {isNegative ? (
                  <div
                    className="w-full bg-rose-600 transition-all"
                    title={`เกินโควตา ${b.overQuotaHours} ชม.`}
                  />
                ) : (
                  <>
                    <div
                      className="bg-blue-700 transition-all"
                      style={{ width: `${usedPct}%` }}
                      title={`ใช้ไปแล้ว ${b.usedHours} ชม.`}
                    />
                    <div
                      className="bg-amber-400 transition-all"
                      style={{ width: `${pendingPct}%` }}
                      title={`รออนุมัติ ${b.pendingHours} ชม.`}
                    />
                  </>
                )}
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-1 text-xs text-slate-600 tabular-nums">
                <span>ใช้ไปแล้ว {b.usedHours} ชม. ({formatHoursAsDays(b.usedHours, settings.hoursPerDay)})</span>
                <span>รออนุมัติ {b.pendingHours} ชม.</span>
              </div>
              {b.type === 'personal' && (b.usedOverQuotaHours > 0 || b.overQuotaHours > 0) && (
                <div className="mt-2 rounded-md bg-rose-50 px-2.5 py-1.5 text-[11px] font-medium text-rose-800">
                  {b.usedOverQuotaHours > 0
                    ? `เกินโควตาที่อนุมัติแล้ว ${b.usedOverQuotaHours} ชม. (${formatHoursAsDays(b.usedOverQuotaHours, settings.hoursPerDay)}) — HR พิจารณาหักค่าจ้าง`
                    : `รวมคำขอรออนุมัติเกินโควตา ${b.overQuotaHours} ชม. (${formatHoursAsDays(b.overQuotaHours, settings.hoursPerDay)})`}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 2. Leave Request History Table */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">ประวัติและสถานะการลางานของฉัน</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              แสดงจำนวนวันและชั่วโมงลาแต่ละครั้ง พร้อมสถานะการอนุมัติตามสายบังคับบัญชา
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {(
                [
                  { id: 'all', label: 'ทั้งหมด' },
                  { id: 'pending', label: 'รออนุมัติ' },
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

            <div className="relative flex items-center">
              <Filter className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400" />
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as 'all' | LeaveType)}
                className="rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-7 text-xs font-medium text-slate-700 focus:border-blue-600 focus:outline-none"
              >
                <option value="all">ทุกประเภทลา</option>
                <option value="annual">ลาพักร้อน</option>
                <option value="personal">ลากิจ</option>
                <option value="sick">ลาป่วย</option>
              </select>
            </div>
          </div>
        </div>

        {loading ? (
          <div className="space-y-3 p-5">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-11 animate-pulse rounded-lg bg-slate-100" />
            ))}
          </div>
        ) : filteredRequests.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <Calendar className="h-9 w-9 text-slate-300" />
            <div className="mt-3 text-sm font-medium text-slate-900">ไม่พบรายการลางานในเงื่อนไขที่เลือก</div>
            <p className="mt-1 text-xs text-slate-500">
              คุณสามารถกดยื่นคำขอลางานใหม่ หรือเปลี่ยนตัวกรองด้านบน
            </p>
            <button
              type="button"
              onClick={onNewRequestClick}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>ยื่นใบลาใหม่</span>
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="px-5 py-3">รหัสใบลา</th>
                  <th className="px-4 py-3">ประเภท</th>
                  <th className="px-4 py-3">วันและเวลาลา</th>
                  <th className="px-4 py-3 text-right">ระยะเวลา</th>
                  <th className="px-4 py-3">สายอนุมัติ</th>
                  <th className="px-4 py-3">สถานะ</th>
                  <th className="px-5 py-3 text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRequests.map((r) => {
                  const tMeta = LEAVE_TYPE_META[r.leaveType];
                  const sMeta = LEAVE_STATUS_META[r.status];
                  const currentApprover = r.chainSnapshot.find(
                    (s) => s.stepOrder === r.currentStep
                  );
                  return (
                    <tr key={r.id} className="hover:bg-slate-50/80">
                      <td className="px-5 py-3 font-mono text-xs font-medium text-slate-900 tabular-nums whitespace-nowrap">
                        {r.id}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`text-xs font-semibold ${tMeta.color}`}>{tMeta.label}</span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        <div className="tabular-nums">{formatThaiDateTime(r.startDatetime)}</div>
                        <div className="text-slate-400 tabular-nums">ถึง {formatThaiDateTime(r.endDatetime)}</div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs text-slate-900 tabular-nums whitespace-nowrap">
                        <div className="font-semibold">{r.totalHours} ชม.</div>
                        <div className="text-slate-400">{r.totalDays} วัน</div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {r.status === 'pending' && currentApprover ? (
                          <span>
                            ขั้นที่ {r.currentStep}/{r.totalSteps} · {currentApprover.approverName}
                          </span>
                        ) : (
                          <span>
                            {r.totalSteps} ขั้นตอน
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${sMeta.textClass}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${sMeta.dotClass}`} />
                          {sMeta.label}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {r.hasAttachment && (
                            <button
                              type="button"
                              onClick={() => void handleOpenAttachment(r.id, r.attachments?.[0]?.id)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-700 hover:bg-slate-100"
                              title="ดูไฟล์แนบ"
                            >
                              <FileText className="h-3.5 w-3.5" />
                              <span>
                                {r.attachments && r.attachments.length > 1
                                  ? `ไฟล์ (${r.attachments.length})`
                                  : 'ไฟล์แนบ'}
                              </span>
                            </button>
                          )}
                          {(r.status === 'pending' || r.status === 'approved') && (
                            <button
                              type="button"
                              onClick={() => setEditTarget(r)}
                              className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
                              title="แก้ไขจำนวนการลาหรือแนบเอกสารเพิ่มเติม"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              <span>แก้ไข</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setSelectedReq(r)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>รายละเอียด</span>
                          </button>
                          {r.status === 'pending' && (
                            <button
                              type="button"
                              onClick={() => setCancelTarget(r)}
                              className="inline-flex items-center gap-1 rounded-md border border-red-200 px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              <span>ยกเลิก</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Request Detail Modal */}
      {selectedReq && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-4">
              <div>
                <div className="font-mono text-xs text-slate-500">{selectedReq.id}</div>
                <h3 className="mt-0.5 text-lg font-semibold text-slate-900">
                  {LEAVE_TYPE_META[selectedReq.leaveType].label} ·{' '}
                  {formatDurationSummary(selectedReq.totalHours, settings.hoursPerDay)}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedReq(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs">
                <div>
                  <span className="text-slate-500">เริ่มต้น:</span>
                  <div className="mt-0.5 font-mono font-medium text-slate-900">
                    {formatThaiDateTime(selectedReq.startDatetime)}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">สิ้นสุด:</span>
                  <div className="mt-0.5 font-mono font-medium text-slate-900">
                    {formatThaiDateTime(selectedReq.endDatetime)}
                  </div>
                </div>
              </div>

              <div>
                <div className="text-xs font-medium text-slate-500">เหตุผลการลา</div>
                <p className="mt-1 rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-800">
                  {selectedReq.reason}
                </p>
              </div>

              {selectedReq.hasAttachment && (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-500">
                    เอกสารแนบ ({selectedReq.attachments?.length || 1} ไฟล์)
                  </div>
                  {selectedReq.attachments && selectedReq.attachments.length > 0 ? (
                    selectedReq.attachments.map((att) => (
                      <div
                        key={att.id}
                        className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2"
                      >
                        <span className="truncate text-xs font-medium text-slate-700">
                          {att.fileName}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleOpenAttachment(selectedReq.id, att.id)}
                          className="rounded-md border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50"
                        >
                          เปิดดูไฟล์
                        </button>
                      </div>
                    ))
                  ) : (
                    <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                      <span className="truncate text-xs font-medium text-slate-700">
                        เอกสารแนบ: {selectedReq.attachmentName}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleOpenAttachment(selectedReq.id)}
                        className="rounded-md border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50"
                      >
                        เปิดดูไฟล์
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div>
                <div className="text-xs font-medium text-slate-500">ประวัติการดำเนินการ</div>
                <div className="mt-2 space-y-2">
                  {selectedReq.logs.map((log) => (
                    <div
                      key={log.id}
                      className="flex items-start justify-between gap-3 rounded-lg border border-slate-100 bg-slate-50 px-3.5 py-2.5 text-xs"
                    >
                      <div>
                        <span className="font-semibold text-slate-900">{log.approverName}</span>
                        <span className="mx-1.5 text-slate-400">·</span>
                        <span className="font-medium text-slate-700">
                          {LOG_ACTION_LABELS[log.action] || log.action}
                        </span>
                        {log.comment && <div className="mt-0.5 text-slate-600">{log.comment}</div>}
                      </div>
                      <span className="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums">
                        {new Date(log.actedAt).toLocaleString('th-TH')}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {(selectedReq.status === 'pending' || selectedReq.status === 'approved') && (
                <div className="flex justify-end border-t border-slate-100 pt-4">
                  <button
                    type="button"
                    onClick={() => {
                      const target = selectedReq;
                      setSelectedReq(null);
                      setEditTarget(target);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    <span>แก้ไขจำนวนวัน-เวลา / แนบเอกสารเพิ่มเติม</span>
                  </button>
                </div>
              )}
            </div>
          </div>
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

      {editTarget && (
        <LeaveEditModal
          request={editTarget}
          balances={balances}
          settings={settings}
          holidays={holidays}
          onPreviewAttachment={handleOpenAttachment}
          onClose={() => setEditTarget(null)}
          onSaved={async (res) => {
            setEditTarget(null);
            await onRefresh();
            onToast(
              res.statusChangedToPending
                ? `บันทึกการแก้ไข ${res.request.id} และส่งให้ผู้อนุมัติยืนยันใหม่แล้ว${
                    res.autoSynced ? ' พร้อมซิงค์ Google Sheets' : ''
                  }`
                : `อัปเดตใบลา ${res.request.id} เรียบร้อยแล้ว${
                    res.autoSynced ? ' พร้อมซิงค์ Google Sheets' : ''
                  }`
            );
          }}
        />
      )}

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title="ยืนยันการยกเลิกคำขอลา"
        description={`คุณต้องการยกเลิกใบลา ${cancelTarget?.id} ใช่หรือไม่? โควตาวันลาจะถูกคืนกลับเข้าสู่ยอดคงเหลือทันที`}
        variant="danger"
        confirmLabel="ยืนยันยกเลิกใบลา"
        loading={cancelling}
        onConfirm={() => void handleConfirmCancel()}
        onCancel={() => setCancelTarget(null)}
      />
    </div>
  );
}
