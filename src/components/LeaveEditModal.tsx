import {
  CalendarClock,
  FileImage,
  FileText,
  Info,
  Paperclip,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import { apiFetch } from '../lib/api.ts';
import { getGoogleAccessToken } from '../lib/googleAuth.ts';
import {
  calculateLeaveDuration,
  clampTimeToWorkShift,
  formatDurationSummary,
  getShiftForDate,
} from '../shared/leaveCalculator.ts';
import {
  LEAVE_TYPE_META,
  type Holiday,
  type LeaveBalanceItem,
  type LeaveRequestRecord,
  type LeaveType,
  type WorkSettings,
} from '../shared/leaveTypes.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { WorkTimePicker } from './WorkTimePicker.tsx';

interface LeaveEditModalProps {
  request: LeaveRequestRecord;
  balances: LeaveBalanceItem[];
  settings: WorkSettings;
  holidays: Holiday[];
  onSaved: (payload: {
    request: LeaveRequestRecord;
    balances: LeaveBalanceItem[];
    autoSynced: boolean;
    statusChangedToPending: boolean;
  }) => Promise<void>;
  onPreviewAttachment: (reqId: string, attachmentId?: string) => Promise<void>;
  onClose: () => void;
}

function splitDateTime(isoLocal: string, fallbackTime: string): { date: string; time: string } {
  const [datePart, timePart] = isoLocal.split('T');
  return {
    date: datePart || '',
    time: (timePart || fallbackTime).slice(0, 5),
  };
}

export function LeaveEditModal({
  request,
  balances,
  settings,
  holidays,
  onSaved,
  onPreviewAttachment,
  onClose,
}: LeaveEditModalProps) {
  const initialStart = splitDateTime(request.startDatetime, settings.workStart);
  const initialEnd = splitDateTime(request.endDatetime, settings.workEnd);

  const [leaveType, setLeaveType] = useState<LeaveType>(request.leaveType);
  const [startDate, setStartDate] = useState(initialStart.date);
  const [startTime, setStartTime] = useState(initialStart.time);
  const [endDate, setEndDate] = useState(initialEnd.date);
  const [endTime, setEndTime] = useState(initialEnd.time);
  const [reason, setReason] = useState(request.reason);
  const [editNote, setEditNote] = useState('');

  const [removeIds, setRemoveIds] = useState<string[]>([]);
  const [newFiles, setNewFiles] = useState<
    Array<{ id: string; name: string; mime: string; dataUrl: string; sizeKb: number }>
  >([]);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const startShift = useMemo(
    () => getShiftForDate(startDate, settings),
    [startDate, settings]
  );
  const endShift = useMemo(
    () => getShiftForDate(endDate, settings),
    [endDate, settings]
  );
  const isSingleDayHalfSaturday = startDate === endDate && startShift.isHalfDaySaturday;

  const startDatetime = `${startDate}T${startTime}`;
  const endDatetime = `${endDate}T${endTime}`;

  const calc = useMemo(
    () => calculateLeaveDuration(startDatetime, endDatetime, settings, holidays),
    [startDatetime, endDatetime, settings, holidays]
  );

  const selectedBalance = balances.find((b) => b.type === leaveType);
  const availableHoursForType = useMemo(() => {
    if (!selectedBalance) return 0;
    const creditFromCurrent =
      request.leaveType === leaveType && (request.status === 'pending' || request.status === 'approved')
        ? request.totalHours
        : 0;
    return Math.round((selectedBalance.remainingHours + creditFromCurrent) * 100) / 100;
  }, [selectedBalance, request, leaveType]);

  const exceedsQuota = calc.valid ? calc.totalHours > availableHoursForType : false;
  const allowOverQuota = leaveType === 'personal' && settings.allowOverQuotaPersonal;
  const quotaBlocked = exceedsQuota && !allowOverQuota;
  const projectedRemainingHours = calc.valid
    ? Math.round((availableHoursForType - calc.totalHours) * 100) / 100
    : 0;

  const detailsChanged =
    leaveType !== request.leaveType ||
    startDatetime !== request.startDatetime ||
    endDatetime !== request.endDatetime ||
    (calc.valid && calc.totalHours !== request.totalHours);

  const survivingExistingAttachments = request.attachments.filter(
    (att) => !removeIds.includes(att.id)
  );
  const totalAttachmentsAfterSave = survivingExistingAttachments.length + newFiles.length;

  const hasAnyChange =
    detailsChanged ||
    reason.trim() !== request.reason.trim() ||
    newFiles.length > 0 ||
    removeIds.length > 0 ||
    editNote.trim().length > 0;

  const hoursDelta = calc.valid ? Math.round((calc.totalHours - request.totalHours) * 100) / 100 : 0;

  const applyPreset = (preset: 'morning' | 'afternoon' | 'full') => {
    const targetEndShift = getShiftForDate(endDate, settings);
    if (preset === 'morning') {
      setEndDate(startDate);
      setStartTime(startShift.workStart);
      setEndTime(startShift.isHalfDaySaturday ? startShift.workEnd : settings.breakStart);
    } else if (preset === 'afternoon') {
      setEndDate(startDate);
      setStartTime(settings.breakEnd);
      setEndTime(startShift.workEnd);
    } else {
      setStartTime(startShift.workStart);
      setEndTime(targetEndShift.workEnd);
    }
  };

  const handleAddFiles = (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files || []);
    if (fileList.length === 0) return;

    if (totalAttachmentsAfterSave + fileList.length > 8) {
      setError('แนบเอกสารรวมทั้งหมดได้สูงสุด 8 ไฟล์ต่อใบลา');
      return;
    }

    for (const file of fileList) {
      if (file.size > 5 * 1024 * 1024) {
        setError(`ไฟล์ ${file.name} มีขนาดเกิน 5 MB`);
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setNewFiles((prev) => [
            ...prev,
            {
              id: `NEW-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              name: file.name,
              mime: file.type || 'application/octet-stream',
              dataUrl: reader.result as string,
              sizeKb: Math.round(file.size / 1024),
            },
          ]);
          setError(null);
        }
      };
      reader.readAsDataURL(file);
    }
    e.target.value = '';
  };

  const executeSave = async () => {
    setConfirmOpen(false);
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetch<{
        request: LeaveRequestRecord;
        balances: LeaveBalanceItem[];
        autoSynced: boolean;
        statusChangedToPending: boolean;
      }>(`/api/leaves/${request.id}`, {
        method: 'PUT',
        includeGoogleToken: true,
        body: JSON.stringify({
          leaveType,
          startDatetime,
          endDatetime,
          reason: reason.trim(),
          editNote: editNote.trim(),
          newAttachments: newFiles.map((f) => ({
            name: f.name,
            mime: f.mime,
            dataUrl: f.dataUrl,
          })),
          removeAttachmentIds: removeIds,
        }),
      });
      await onSaved(res);
    } catch (err: any) {
      setError(err?.message || 'บันทึกการแก้ไขใบลาไม่สำเร็จ');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!calc.valid) {
      setError(calc.error || 'กรุณาตรวจสอบวันและเวลาที่เลือก');
      return;
    }
    if (quotaBlocked) {
      setError(
        `โควตา${LEAVE_TYPE_META[leaveType].label}คงเหลือไม่เพียงพอ (ใช้ได้ ${availableHoursForType} ชม.)`
      );
      return;
    }
    if (!reason.trim()) {
      setError('กรุณาระบุเหตุผลการลางาน');
      return;
    }
    if (!hasAnyChange) {
      setError('ยังไม่ได้แก้ไขข้อมูลหรือแนบเอกสารเพิ่มเติม');
      return;
    }

    if (getGoogleAccessToken()) {
      setConfirmOpen(true);
    } else {
      void executeSave();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white px-6 py-4">
          <div>
            <div className="font-mono text-xs text-slate-500">แก้ไขใบลา · {request.id}</div>
            <h3 className="text-base font-semibold text-slate-900">
              ปรับปรุงวัน-เวลาจำนวนการลา และแนบเอกสารเพิ่มเติม
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5 p-6">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
              {error}
            </div>
          )}

          {/* Status behavior banner */}
          {request.status === 'approved' && (
            <div
              className={`flex items-start gap-2.5 rounded-lg border px-4 py-3 text-xs ${
                detailsChanged
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-blue-200 bg-blue-50/70 text-blue-900'
              }`}
            >
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                {detailsChanged ? (
                  <span>
                    ใบลานี้อยู่ในสถานะ <strong>อนุมัติแล้ว</strong> — เมื่อปรับเปลี่ยนวัน/เวลาหรือจำนวนชั่วโมงลา
                    ระบบจะส่งคำขอให้ผู้อนุมัติตรวจสอบยอดวันลาใหม่อีกครั้ง (เปลี่ยนเป็นสถานะรออนุมัติ)
                  </span>
                ) : (
                  <span>
                    หากต้องการ <strong>แนบเอกสารเพิ่มเติมอย่างเดียว</strong> โดยไม่เปลี่ยนวันและเวลาที่ลา
                    สถานะ <strong>อนุมัติแล้ว</strong> จะคงเดิมทันที
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Leave Type */}
          <div>
            <label className="block text-xs font-semibold text-slate-700">ประเภทการลา</label>
            <div className="mt-2 grid grid-cols-3 gap-2.5">
              {(['annual', 'personal', 'sick'] as LeaveType[]).map((type) => {
                const meta = LEAVE_TYPE_META[type];
                const active = leaveType === type;
                return (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setLeaveType(type)}
                    className={`rounded-lg border px-3 py-2.5 text-left text-xs transition-colors ${
                      active
                        ? 'border-blue-600 bg-blue-50/60 font-semibold text-blue-900 ring-1 ring-blue-600'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {meta.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Date & Time Adjustment */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="block text-xs font-semibold text-slate-700">
                วัน เดือน ปี และเวลาในการลา (ลดหรือเพิ่มเวลาได้)
              </label>
              <div className="flex items-center gap-1.5">
                {isSingleDayHalfSaturday ? (
                  <button
                    type="button"
                    onClick={() => applyPreset('full')}
                    className="rounded border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-800 hover:bg-blue-100"
                  >
                    เต็มวันเสาร์ ({startShift.workStart}–{startShift.workEnd})
                  </button>
                ) : (
                  <>
                    {!startShift.isHalfDaySaturday && (
                      <>
                        <button
                          type="button"
                          onClick={() => applyPreset('morning')}
                          className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                        >
                          ปรับเหลือครึ่งเช้า
                        </button>
                        <button
                          type="button"
                          onClick={() => applyPreset('afternoon')}
                          className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                        >
                          ปรับเหลือครึ่งบ่าย
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => applyPreset('full')}
                      className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                    >
                      เต็มวัน ({startShift.workStart}–{endShift.workEnd})
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-slate-200 bg-slate-50/50 p-3">
                <div className="text-[11px] font-medium text-slate-500">เริ่มต้น (Start)</div>
                <div className="mt-1.5 space-y-2">
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => {
                      const v = e.target.value;
                      setStartDate(v);
                      const nextStartShift = getShiftForDate(v, settings);
                      if (nextStartShift.isHalfDaySaturday && startTime > nextStartShift.workEnd) {
                        setStartTime(nextStartShift.workStart);
                      } else if (nextStartShift.isHalfDaySaturday) {
                        setStartTime(
                          clampTimeToWorkShift(
                            startTime.slice(0, 2),
                            startTime.slice(3, 5),
                            nextStartShift.workStart,
                            nextStartShift.workEnd
                          )
                        );
                      }
                      if (v > endDate) {
                        setEndDate(v);
                        if (nextStartShift.isHalfDaySaturday && endTime > nextStartShift.workEnd) {
                          setEndTime(nextStartShift.workEnd);
                        }
                      }
                    }}
                    required
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                  <WorkTimePicker
                    value={startTime}
                    onChange={setStartTime}
                    workStart={startShift.workStart}
                    workEnd={startShift.workEnd}
                    stepMinutes={5}
                    labelPrefix="เวลาเริ่มต้น"
                    compact
                  />
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50/50 p-3">
                <div className="text-[11px] font-medium text-slate-500">สิ้นสุด (End)</div>
                <div className="mt-1.5 space-y-2">
                  <input
                    type="date"
                    value={endDate}
                    min={startDate}
                    onChange={(e) => {
                      const v = e.target.value;
                      setEndDate(v);
                      const nextEndShift = getShiftForDate(v, settings);
                      if (nextEndShift.isHalfDaySaturday && endTime > nextEndShift.workEnd) {
                        setEndTime(nextEndShift.workEnd);
                      }
                    }}
                    required
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                  <WorkTimePicker
                    value={endTime}
                    onChange={setEndTime}
                    workStart={endShift.workStart}
                    workEnd={endShift.workEnd}
                    stepMinutes={5}
                    labelPrefix="เวลาสิ้นสุด"
                    compact
                  />
                </div>
              </div>
            </div>

            {/* Live Comparison Box */}
            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 font-medium text-slate-700">
                  <CalendarClock className="h-4 w-4 text-blue-700" />
                  <span>สรุปจำนวนการลาที่คำนวณใหม่</span>
                </div>
                {calc.valid ? (
                  <div className="flex items-center gap-2 font-mono tabular-nums">
                    <span className="text-slate-500">
                      เดิม: {request.totalHours} ชม. ({request.totalDays} วัน)
                    </span>
                    <span className="text-slate-400">→</span>
                    <span className="font-semibold text-blue-700">
                      ใหม่: {calc.totalHours} ชม. ({calc.totalDays} วัน)
                    </span>
                    {hoursDelta !== 0 && (
                      <span
                        className={`font-semibold ${
                          hoursDelta < 0 ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        ({hoursDelta < 0 ? `ลดลง ${Math.abs(hoursDelta)} ชม.` : `เพิ่มขึ้น ${hoursDelta} ชม.`})
                      </span>
                    )}
                  </div>
                ) : (
                  <span className="text-red-600">{calc.error}</span>
                )}
              </div>
              {calc.valid && (
                <div className="mt-1.5 flex flex-wrap items-center justify-between text-[11px] text-slate-500">
                  <span>{formatDurationSummary(calc.totalHours, settings.hoursPerDay)}</span>
                  <span className="font-mono tabular-nums">
                    โควตาที่ใช้ได้สำหรับคำขอนี้: {availableHoursForType} ชม.
                  </span>
                </div>
              )}
              {exceedsQuota && allowOverQuota && (
                <div className="mt-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  ลากิจเกินโควตาที่ใช้ได้ (ยอดคงเหลือหลังแก้ไขจะเป็น {projectedRemainingHours} ชม.) — บันทึกได้เพื่อให้ผู้อนุมัติพิจารณา และให้ HR ตรวจสอบหักค่าจ้างต่อไป
                </div>
              )}
              {quotaBlocked && (
                <div className="mt-2 text-xs font-medium text-red-700">
                  จำนวนชั่วโมงใหม่ ({calc.totalHours} ชม.) เกินโควตาคงเหลือ ({availableHoursForType} ชม.)
                </div>
              )}
            </div>
          </div>

          {/* Reason & Edit Note */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-slate-700">เหตุผลการลา</label>
              <textarea
                rows={2}
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                บันทึกเหตุผลการแก้ไข <span className="font-normal text-slate-400">(ไม่บังคับ)</span>
              </label>
              <textarea
                rows={2}
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                placeholder="เช่น ทำธุระเสร็จก่อนเวลา กลับมาทำงานเวลา 13:00 น. หรือแนบใบรับรองแพทย์เพิ่มเติม"
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          {/* Existing + Additional Attachments */}
          <div>
            <div className="flex items-center justify-between">
              <label className="block text-xs font-semibold text-slate-700">
                เอกสารประกอบการลา ({totalAttachmentsAfterSave}/8 ไฟล์ · สูงสุด 5MB/ไฟล์)
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100">
                <Paperclip className="h-3.5 w-3.5" />
                <span>+ แนบเอกสารเพิ่มเติม</span>
                <input
                  type="file"
                  multiple
                  accept="image/*,.pdf"
                  onChange={handleAddFiles}
                  className="sr-only"
                />
              </label>
            </div>

            {request.attachments.length === 0 && newFiles.length === 0 ? (
              <div className="mt-2 rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-4 text-center text-xs text-slate-500">
                ยังไม่มีเอกสารแนบ สามารถกดปุ่ม "+ แนบเอกสารเพิ่มเติม" ด้านบนเพื่ออัปโหลดภาพหรือไฟล์ PDF
              </div>
            ) : (
              <div className="mt-2.5 space-y-2">
                {request.attachments.map((att) => {
                  const markedForRemoval = removeIds.includes(att.id);
                  return (
                    <div
                      key={att.id}
                      className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
                        markedForRemoval
                          ? 'border-red-200 bg-red-50/50 text-slate-400 line-through'
                          : 'border-slate-200 bg-slate-50 text-slate-800'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileText className="h-4 w-4 shrink-0 text-blue-700" />
                        <span className="truncate font-medium">{att.fileName}</span>
                        <span className="shrink-0 text-[11px] text-slate-400">เอกสารเดิม</span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {!markedForRemoval && (
                          <button
                            type="button"
                            onClick={() => void onPreviewAttachment(request.id, att.id)}
                            className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-50"
                          >
                            เปิดดู
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setRemoveIds((prev) =>
                              prev.includes(att.id)
                                ? prev.filter((id) => id !== att.id)
                                : [...prev, att.id]
                            )
                          }
                          className={`rounded px-2 py-1 text-[11px] font-medium ${
                            markedForRemoval
                              ? 'border border-slate-200 bg-white text-slate-700'
                              : 'text-red-600 hover:bg-red-50'
                          }`}
                        >
                          {markedForRemoval ? 'ยกเลิกการลบ' : 'ลบออก'}
                        </button>
                      </div>
                    </div>
                  );
                })}

                {newFiles.map((f) => (
                  <div
                    key={f.id}
                    className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {f.mime.startsWith('image/') ? (
                        <img
                          src={f.dataUrl}
                          alt={f.name}
                          className="h-8 w-8 shrink-0 rounded border border-emerald-200 object-cover"
                        />
                      ) : (
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-emerald-200 bg-white text-emerald-700">
                          <FileImage className="h-4 w-4" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="truncate font-medium text-slate-900">{f.name}</div>
                        <div className="font-mono text-[11px] text-emerald-700 tabular-nums">
                          {f.sizeKb} KB · ไฟล์แนบใหม่
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setNewFiles((prev) => prev.filter((x) => x.id !== f.id))}
                      className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      title="นำออก"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={submitting || !calc.valid || quotaBlocked || !hasAnyChange}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-5 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{submitting ? 'กำลังบันทึก...' : 'บันทึกการแก้ไขใบลา'}</span>
            </button>
          </div>
        </form>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title="ยืนยันการบันทึกแก้ไขใบลาและอัปเดต Google Workspace"
        description="ระบบจะบันทึกข้อมูลที่แก้ไข ส่งเข้าคิวพิจารณาของผู้อนุมัติ และซิงค์ข้อมูลล่าสุดลง Google Sheets"
        details={[
          `ใบลา: ${request.id}`,
          `ระยะเวลา: เดิม ${request.totalHours} ชม. → ใหม่ ${calc.totalHours} ชม.`,
          newFiles.length > 0 ? `แนบเอกสารเพิ่มเติม ${newFiles.length} ไฟล์` : 'อัปเดตข้อมูลใบลา',
        ]}
        confirmLabel="ยืนยันบันทึกการแก้ไข"
        loading={submitting}
        onConfirm={() => void executeSave()}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
