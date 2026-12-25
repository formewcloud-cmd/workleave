import {
  CalendarClock,
  CheckCircle2,
  FileImage,
  Info,
  Paperclip,
  Send,
  Trash2,
  Users,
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
  type ApprovalStep,
  type EmployeePublic,
  type Holiday,
  type LeaveBalanceItem,
  type LeaveRequestRecord,
  type LeaveType,
  type WorkSettings,
} from '../shared/leaveTypes.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { WorkTimePicker } from './WorkTimePicker.tsx';

interface LeaveRequestFormProps {
  employee: EmployeePublic;
  balances: LeaveBalanceItem[];
  settings: WorkSettings;
  holidays: Holiday[];
  myChain: ApprovalStep[];
  onSubmitted: (payload: {
    request: LeaveRequestRecord;
    balances: LeaveBalanceItem[];
    autoSynced: boolean;
  }) => void;
  onCancelForm?: () => void;
}

function getDefaultDate(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  // Skip weekend for convenience
  while (d.getDay() === 0 || d.getDay() === 6) {
    d.setDate(d.getDate() + 1);
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function LeaveRequestForm({
  employee,
  balances,
  settings,
  holidays,
  myChain,
  onSubmitted,
  onCancelForm,
}: LeaveRequestFormProps) {
  const initialDate = useMemo(() => getDefaultDate(), []);
  const [leaveType, setLeaveType] = useState<LeaveType>('annual');
  const [startDate, setStartDate] = useState(initialDate);
  const [startTime, setStartTime] = useState(settings.workStart || '08:00');
  const [endDate, setEndDate] = useState(initialDate);
  const [endTime, setEndTime] = useState(settings.workEnd || '17:00');
  const [reason, setReason] = useState('');
  const [attachments, setAttachments] = useState<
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
  const exceedsQuota =
    calc.valid && selectedBalance ? calc.totalHours > selectedBalance.remainingHours : false;
  const allowOverQuota = leaveType === 'personal' && settings.allowOverQuotaPersonal;
  const quotaBlocked = exceedsQuota && !allowOverQuota;
  const projectedOverHours =
    calc.valid && selectedBalance
      ? Math.max(0, Math.round((calc.totalHours - selectedBalance.remainingHours) * 100) / 100)
      : 0;
  const projectedRemainingHours =
    calc.valid && selectedBalance
      ? Math.round((selectedBalance.remainingHours - calc.totalHours) * 100) / 100
      : 0;

  const applyPreset = (preset: 'full' | 'morning' | 'afternoon') => {
    const targetEnd = endDate < startDate ? startDate : endDate;
    const targetEndShift = getShiftForDate(targetEnd, settings);
    if (preset === 'full') {
      setStartTime(startShift.workStart);
      setEndTime(targetEndShift.workEnd);
      setEndDate(targetEnd);
    } else if (preset === 'morning') {
      setEndDate(startDate);
      setStartTime(startShift.workStart);
      setEndTime(startShift.isHalfDaySaturday ? startShift.workEnd : settings.breakStart);
    } else {
      setEndDate(startDate);
      setStartTime(settings.breakEnd);
      setEndTime(startShift.workEnd);
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    if (attachments.length + files.length > 5) {
      setError('แนบเอกสารได้สูงสุด 5 ไฟล์ต่อใบลา');
      return;
    }
    for (const file of files) {
      if (file.size > 5 * 1024 * 1024) {
        setError(`ไฟล์ ${file.name} มีขนาดเกิน 5 MB`);
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setAttachments((prev) => [
            ...prev,
            {
              id: `ATT-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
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

  const executeSubmit = async () => {
    setConfirmOpen(false);
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetch<{
        request: LeaveRequestRecord;
        balances: LeaveBalanceItem[];
        autoSynced: boolean;
      }>('/api/leaves', {
        method: 'POST',
        includeGoogleToken: true,
        body: JSON.stringify({
          leaveType,
          startDatetime,
          endDatetime,
          reason,
          attachments: attachments.map((a) => ({
            name: a.name,
            mime: a.mime,
            dataUrl: a.dataUrl,
          })),
        }),
      });
      setReason('');
      setAttachments([]);
      onSubmitted(res);
    } catch (err: any) {
      setError(err?.message || 'ไม่สามารถส่งคำขอลาได้');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!calc.valid) {
      setError(calc.error || 'กรุณาตรวจสอบวันและเวลาที่เลือก');
      return;
    }
    if (quotaBlocked) {
      setError(
        `สิทธิ${LEAVE_TYPE_META[leaveType].label}คงเหลือไม่เพียงพอ (คงเหลือ ${selectedBalance?.remainingHours} ชม.)`
      );
      return;
    }
    if (!reason.trim()) {
      setError('กรุณากรอกเหตุผลในการลางาน');
      return;
    }

    // If Google Workspace token is active, require explicit user confirmation before syncing Sheets
    if (getGoogleAccessToken()) {
      setConfirmOpen(true);
    } else {
      void executeSubmit();
    }
  };

  const firstApprover = myChain[0];

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left 7 Cols: Leave Request Form */}
      <form
        onSubmit={handleFormSubmit}
        className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7"
      >
        <div className="flex items-center justify-between border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">แบบฟอร์มยื่นคำขอลางาน</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {employee.id} · {employee.fullName} · {employee.department}
            </p>
          </div>
          {onCancelForm && (
            <button
              type="button"
              onClick={onCancelForm}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              กลับหน้าหลัก
            </button>
          )}
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {/* 1. Leave Type Segmented Selector */}
        <div>
          <label className="block text-sm font-medium text-slate-800">1. ประเภทการลา</label>
          <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {(['annual', 'personal', 'sick'] as LeaveType[]).map((type) => {
              const meta = LEAVE_TYPE_META[type];
              const bal = balances.find((b) => b.type === type);
              const active = leaveType === type;
              return (
                <button
                  key={type}
                  type="button"
                  onClick={() => setLeaveType(type)}
                  className={`rounded-lg border p-3.5 text-left transition-colors ${
                    active
                      ? 'border-blue-600 bg-blue-50/50 ring-1 ring-blue-600'
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className={`text-sm font-semibold ${active ? 'text-blue-900' : 'text-slate-900'}`}>
                      {meta.label}
                    </span>
                    {type === 'personal' && settings.allowOverQuotaPersonal && (
                      <span className="text-[10px] font-medium text-amber-700">ติดลบได้</span>
                    )}
                  </div>
                  <div
                    className={`mt-1 font-mono text-xs tabular-nums ${
                      bal && bal.remainingHours < 0 ? 'font-semibold text-rose-700' : 'text-slate-600'
                    }`}
                  >
                    {bal && bal.remainingHours < 0
                      ? `ติดลบ ${bal.remainingHours} ชม.`
                      : `คงเหลือ ${bal ? `${bal.remainingHours} ชม.` : '-'}`}
                    <span
                      className={`ml-1 ${
                        bal && bal.remainingHours < 0 ? 'text-rose-500' : 'text-slate-400'
                      }`}
                    >
                      ({bal ? `${Math.round((bal.remainingHours / settings.hoursPerDay) * 10) / 10} วัน` : '-'})
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. Date & Time Selection + Presets */}
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="block text-sm font-medium text-slate-800">
              2. วัน เดือน ปี และเวลาในการลางาน
            </label>
            <div className="flex items-center gap-1.5">
              {isSingleDayHalfSaturday ? (
                <button
                  type="button"
                  onClick={() => applyPreset('full')}
                  className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-800 hover:bg-blue-100 whitespace-nowrap"
                >
                  เต็มวันเสาร์ ({startShift.workStart}–{startShift.workEnd})
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => applyPreset('full')}
                    className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                  >
                    เต็มวัน ({startShift.workStart}–{endShift.workEnd})
                  </button>
                  {!startShift.isHalfDaySaturday && (
                    <>
                      <button
                        type="button"
                        onClick={() => applyPreset('morning')}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                      >
                        ครึ่งเช้า
                      </button>
                      <button
                        type="button"
                        onClick={() => applyPreset('afternoon')}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                      >
                        ครึ่งบ่าย
                      </button>
                    </>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="rounded-lg border border-slate-200 bg-slate-50/50 p-3.5">
              <div className="text-xs font-medium text-slate-600">เริ่มต้น (Start)</div>
              <div className="mt-2 space-y-2">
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
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
                <WorkTimePicker
                  value={startTime}
                  onChange={setStartTime}
                  workStart={startShift.workStart}
                  workEnd={startShift.workEnd}
                  stepMinutes={5}
                  labelPrefix="เวลาเริ่มต้น"
                />
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50/50 p-3.5">
              <div className="text-xs font-medium text-slate-600">สิ้นสุด (End)</div>
              <div className="mt-2 space-y-2">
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
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
                <WorkTimePicker
                  value={endTime}
                  onChange={setEndTime}
                  workStart={endShift.workStart}
                  workEnd={endShift.workEnd}
                  stepMinutes={5}
                  labelPrefix="เวลาสิ้นสุด"
                />
              </div>
            </div>
          </div>
        </div>

        {/* 3. Reason */}
        <div>
          <label htmlFor="leave-reason" className="block text-sm font-medium text-slate-800">
            3. เหตุผลและรายละเอียดการส่งมอบงาน
          </label>
          <textarea
            id="leave-reason"
            rows={3}
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="ระบุเหตุผลการลา หรือผู้รับผิดชอบงานแทนระหว่างลา..."
            className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
          />
        </div>

        {/* 4. Attachment Upload */}
        <div>
          <label className="block text-sm font-medium text-slate-800">
            4. แนบไฟล์หรือรูปภาพประกอบการลา{' '}
            <span className="font-normal text-slate-400">(ไม่บังคับ · สูงสุด 5 ไฟล์, 5MB/ไฟล์)</span>
          </label>
          <label className="mt-2 flex cursor-pointer items-center justify-between rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-3.5 transition-colors hover:border-blue-400 hover:bg-blue-50/30">
            <div className="flex items-center gap-3">
              <Paperclip className="h-4 w-4 text-slate-500" />
              <div>
                <div className="text-sm font-medium text-slate-700">
                  เลือกไฟล์ใบรับรองแพทย์ / เอกสารประกอบ (แนบได้หลายไฟล์)
                </div>
                <div className="text-xs text-slate-500">รองรับไฟล์ภาพ JPG, PNG, WEBP หรือ PDF</div>
              </div>
            </div>
            <span className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700">
              + เลือกไฟล์
            </span>
            <input
              type="file"
              multiple
              accept="image/*,.pdf"
              onChange={handleFileChange}
              className="sr-only"
            />
          </label>

          {attachments.length > 0 && (
            <div className="mt-2.5 space-y-2">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 p-2.5"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {att.mime.startsWith('image/') ? (
                      <img
                        src={att.dataUrl}
                        alt={att.name}
                        className="h-10 w-10 shrink-0 rounded-md border border-slate-200 object-cover"
                      />
                    ) : (
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600">
                        <FileImage className="h-5 w-5" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-slate-900">{att.name}</div>
                      <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                        {att.sizeKb} KB · พร้อมแนบไปกับใบลา
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                    title="ลบไฟล์แนบ"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
          {onCancelForm && (
            <button
              type="button"
              onClick={onCancelForm}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              ยกเลิก
            </button>
          )}
          <button
            type="submit"
            disabled={submitting || !calc.valid || quotaBlocked}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
            <span>{submitting ? 'กำลังส่งคำขอ...' : 'ยืนยันส่งคำขอลางาน'}</span>
          </button>
        </div>
      </form>

      {/* Right 5 Cols: Real-time Duration Calculator + Approval Chain Preview */}
      <div className="space-y-5 lg:col-span-5">
        {/* Live Duration Calculation Box */}
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <CalendarClock className="h-4 w-4 text-blue-700" />
            <span>สรุปการคำนวณวันและชั่วโมงลา</span>
          </div>

          {calc.valid ? (
            <div className="mt-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                  <div className="text-xs text-slate-500">จำนวนชั่วโมงสุทธิ</div>
                  <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                    {calc.totalHours} <span className="text-sm font-normal text-slate-500">ชม.</span>
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                  <div className="text-xs text-slate-500">เทียบเท่าจำนวนวัน</div>
                  <div className="mt-1 font-mono text-2xl font-semibold text-blue-700 tabular-nums">
                    {calc.totalDays} <span className="text-sm font-normal text-slate-500">วัน</span>
                  </div>
                </div>
              </div>

              <div className="mt-3 rounded-lg bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700">
                สรุประยะเวลา: <span className="font-semibold">{formatDurationSummary(calc.totalHours, settings.hoursPerDay)}</span>
                <span className="mx-1.5 text-slate-400">·</span>
                <span>
                  เวลาทำงาน {settings.workStart}–{settings.workEnd} (พัก {settings.breakStart}–{settings.breakEnd})
                  {settings.saturdayHalfDayEnabled && settings.workingDays.includes(6)
                    ? ` · เสาร์ ${settings.saturdayWorkStart || '08:00'}–${settings.saturdayWorkEnd || '12:00'}`
                    : ''}
                </span>
              </div>

              {exceedsQuota && allowOverQuota && (
                <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                  <div className="font-semibold">
                    ลากิจเกินโควตาคงเหลือ {projectedOverHours} ชม. (ยอดคงเหลือจะเป็น {projectedRemainingHours} ชม.)
                  </div>
                  <div className="mt-0.5 text-[11px] text-amber-800">
                    สามารถส่งคำขอได้ — ระบบจะบันทึกยอดติดลบให้ผู้อนุมัติพิจารณา และให้ HR ตรวจสอบเพื่อหักค่าจ้างต่อไป
                  </div>
                </div>
              )}

              {quotaBlocked && (
                <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                  คำขอนี้ใช้ {calc.totalHours} ชม. ซึ่งเกินโควตาคงเหลือ ({selectedBalance?.remainingHours} ชม.)
                </div>
              )}

              {/* Day-by-Day Breakdown */}
              <div className="mt-4">
                <div className="text-xs font-medium text-slate-600">รายละเอียดรายวัน ({calc.breakdown.length} วันตามปฏิทิน)</div>
                <div className="mt-2 max-h-48 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
                  {calc.breakdown.map((d) => (
                    <div
                      key={d.date}
                      className="flex items-center justify-between px-3 py-2 text-xs"
                    >
                      <span className="font-mono text-slate-700 tabular-nums">{d.date}</span>
                      {d.excludedReason === 'holiday' ? (
                        <span className="text-slate-400">วันหยุดบริษัท ({d.holidayName}) · 0 ชม.</span>
                      ) : d.excludedReason === 'weekend' ? (
                        <span className="text-slate-400">วันหยุดประจำสัปดาห์ · 0 ชม.</span>
                      ) : (
                        <span className="font-mono font-medium text-slate-900 tabular-nums">
                          {d.hours} ชม.
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-800">
              {calc.error}
            </div>
          )}
        </div>

        {/* Approval Chain Routing Preview */}
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Users className="h-4 w-4 text-blue-700" />
            <span>สายการอนุมัติของคำขอนี้</span>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            อ้างอิงตามโครงสร้างตำแหน่งและแผนก ({employee.department} · {employee.position})
          </p>

          <div className="mt-4 space-y-2.5">
            {myChain.map((step) => (
              <div
                key={step.stepOrder}
                className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-900 font-mono text-xs font-semibold text-white">
                    {step.stepOrder}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-slate-900">{step.approverName}</div>
                    <div className="truncate text-xs text-slate-500">
                      {step.approverId} · {step.label}
                    </div>
                  </div>
                </div>
                <CheckCircle2 className="h-4 w-4 shrink-0 text-slate-300" />
              </div>
            ))}
          </div>

          <div className="mt-4 flex items-start gap-2 rounded-lg bg-blue-50/70 px-3.5 py-2.5 text-xs text-blue-900">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-700" />
            <span>
              เมื่อกดส่งคำขอ รายการจะเข้าสู่คิวรอพิจารณาของผู้อนุมัติ{' '}
              {firstApprover?.approverName ? `(${firstApprover.approverName})` : ''} ทันที
            </span>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title="ยืนยันการส่งคำขอลาและซิงค์ Google Sheets"
        description="ระบบจะบันทึกคำขอลา ส่งเข้าคิวผู้อนุมัติ และซิงค์ข้อมูลลง Google Sheets อัตโนมัติ"
        details={[
          `ประเภท: ${LEAVE_TYPE_META[leaveType].label} (${calc.totalHours} ชม. / ${calc.totalDays} วัน)`,
          `ผู้อนุมัติ: ${firstApprover?.approverName || '-'}`,
          settings.sheetsSpreadsheetId
            ? `ซิงค์ข้อมูลอัตโนมัติไปยัง Google Sheet: ${settings.sheetsSpreadsheetTitle || settings.sheetsSpreadsheetId}`
            : 'บันทึกคำขอลงคิวซิงค์ Google Sheets',
        ]}
        confirmLabel="ยืนยันส่งคำขอลา"
        onConfirm={() => void executeSubmit()}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
