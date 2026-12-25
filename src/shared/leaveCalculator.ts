import type { Holiday, WorkSettings } from './leaveTypes.ts';

export interface DayBreakdown {
  date: string;
  weekday: number;
  minutes: number;
  hours: number;
  excludedReason?: 'weekend' | 'holiday';
  holidayName?: string;
}

export interface LeaveDurationResult {
  valid: boolean;
  error?: string;
  totalMinutes: number;
  totalHours: number;
  totalDays: number;
  workingDayCount: number;
  breakdown: DayBreakdown[];
}

function parseTimeToMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  return h * 60 + m;
}

function formatDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function overlapMinutes(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  const start = Math.max(aStart, bStart);
  const end = Math.min(aEnd, bEnd);
  return Math.max(0, end - start);
}

/**
 * Calculates net leave minutes, hours, and equivalent days between two local ISO date-time strings
 * (e.g. "2026-11-20T08:00" and "2026-11-20T17:00"), respecting working hours, break time,
 * working weekdays, and company holidays.
 */
export interface DayShiftConfig {
  isHalfDaySaturday: boolean;
  workStart: string;
  workEnd: string;
  breakStart: string;
  breakEnd: string;
}

export function getShiftForDate(
  dateOrWeekday: string | number,
  settings: Pick<
    WorkSettings,
    'workStart' | 'workEnd' | 'breakStart' | 'breakEnd'
  > &
    Partial<Pick<WorkSettings, 'saturdayHalfDayEnabled' | 'saturdayWorkStart' | 'saturdayWorkEnd'>>
): DayShiftConfig {
  let weekday = -1;
  if (typeof dateOrWeekday === 'number') {
    weekday = dateOrWeekday;
  } else if (dateOrWeekday) {
    const [y, m, d] = dateOrWeekday.split('-').map(Number);
    if (y && m && d) {
      weekday = new Date(y, m - 1, d).getDay();
    }
  }

  if (weekday === 6 && settings.saturdayHalfDayEnabled) {
    return {
      isHalfDaySaturday: true,
      workStart: settings.saturdayWorkStart || '08:00',
      workEnd: settings.saturdayWorkEnd || '12:00',
      breakStart: '00:00',
      breakEnd: '00:00',
    };
  }

  return {
    isHalfDaySaturday: false,
    workStart: settings.workStart || '08:00',
    workEnd: settings.workEnd || '17:00',
    breakStart: settings.breakStart || '12:00',
    breakEnd: settings.breakEnd || '13:00',
  };
}

export function calculateLeaveDuration(
  startDatetime: string,
  endDatetime: string,
  settings: Pick<
    WorkSettings,
    'workStart' | 'workEnd' | 'breakStart' | 'breakEnd' | 'hoursPerDay' | 'workingDays'
  > &
    Partial<Pick<WorkSettings, 'saturdayHalfDayEnabled' | 'saturdayWorkStart' | 'saturdayWorkEnd'>>,
  holidays: Holiday[] = []
): LeaveDurationResult {
  if (!startDatetime || !endDatetime) {
    return {
      valid: false,
      error: 'กรุณาระบุวันและเวลาเริ่มต้น-สิ้นสุด',
      totalMinutes: 0,
      totalHours: 0,
      totalDays: 0,
      workingDayCount: 0,
      breakdown: [],
    };
  }

  const start = new Date(startDatetime);
  const end = new Date(endDatetime);

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return {
      valid: false,
      error: 'รูปแบบวันและเวลาไม่ถูกต้อง',
      totalMinutes: 0,
      totalHours: 0,
      totalDays: 0,
      workingDayCount: 0,
      breakdown: [],
    };
  }

  if (end.getTime() <= start.getTime()) {
    return {
      valid: false,
      error: 'เวลาสิ้นสุดต้องมากกว่าเวลาเริ่มต้น',
      totalMinutes: 0,
      totalHours: 0,
      totalDays: 0,
      workingDayCount: 0,
      breakdown: [],
    };
  }

  const hoursPerDay = Math.max(1, settings.hoursPerDay || 8);

  const holidayMap = new Map<string, string>();
  for (const h of holidays) {
    holidayMap.set(h.date, h.name);
  }

  const startDay = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const endDay = new Date(end.getFullYear(), end.getMonth(), end.getDate());

  const startDayKey = formatDateKey(startDay);
  const endDayKey = formatDateKey(endDay);

  const breakdown: DayBreakdown[] = [];
  let totalMinutes = 0;
  let workingDayCount = 0;

  // Guard against absurd multi-year ranges (> 366 days)
  const diffDays = Math.round((endDay.getTime() - startDay.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays > 366) {
    return {
      valid: false,
      error: 'ช่วงเวลาที่ขอลายาวเกิน 366 วัน กรุณาแบ่งยื่นคำขอ',
      totalMinutes: 0,
      totalHours: 0,
      totalDays: 0,
      workingDayCount: 0,
      breakdown: [],
    };
  }

  const cursor = new Date(startDay);
  while (cursor.getTime() <= endDay.getTime()) {
    const key = formatDateKey(cursor);
    const weekday = cursor.getDay();
    const holidayName = holidayMap.get(key);

    if (holidayName) {
      breakdown.push({
        date: key,
        weekday,
        minutes: 0,
        hours: 0,
        excludedReason: 'holiday',
        holidayName,
      });
    } else if (!settings.workingDays.includes(weekday)) {
      breakdown.push({
        date: key,
        weekday,
        minutes: 0,
        hours: 0,
        excludedReason: 'weekend',
      });
    } else {
      const shift = getShiftForDate(weekday, settings);
      const dayWorkStartMin = parseTimeToMinutes(shift.workStart);
      const dayWorkEndMin = parseTimeToMinutes(shift.workEnd);
      const dayBreakStartMin = parseTimeToMinutes(shift.breakStart);
      const dayBreakEndMin = parseTimeToMinutes(shift.breakEnd);

      const reqStartMin =
        key === startDayKey ? start.getHours() * 60 + start.getMinutes() : dayWorkStartMin;
      const reqEndMin =
        key === endDayKey ? end.getHours() * 60 + end.getMinutes() : dayWorkEndMin;

      const activeWorkOverlap = overlapMinutes(reqStartMin, reqEndMin, dayWorkStartMin, dayWorkEndMin);
      const breakOverlap =
        dayBreakEndMin > dayBreakStartMin
          ? overlapMinutes(
              Math.max(reqStartMin, dayWorkStartMin),
              Math.min(reqEndMin, dayWorkEndMin),
              dayBreakStartMin,
              dayBreakEndMin
            )
          : 0;

      const dayMinutes = Math.max(0, activeWorkOverlap - breakOverlap);
      const dayHours = Math.round((dayMinutes / 60) * 100) / 100;

      if (dayMinutes > 0) {
        workingDayCount += 1;
      }
      totalMinutes += dayMinutes;

      breakdown.push({
        date: key,
        weekday,
        minutes: dayMinutes,
        hours: dayHours,
      });
    }

    cursor.setDate(cursor.getDate() + 1);
  }

  const totalHours = Math.round((totalMinutes / 60) * 100) / 100;
  const totalDays = Math.round((totalHours / hoursPerDay) * 100) / 100;

  if (totalMinutes <= 0) {
    return {
      valid: false,
      error: 'ช่วงเวลาที่เลือกตรงกับวันหยุดหรืออยู่นอกเวลาทำงาน (0 ชั่วโมง)',
      totalMinutes: 0,
      totalHours: 0,
      totalDays: 0,
      workingDayCount: 0,
      breakdown,
    };
  }

  return {
    valid: true,
    totalMinutes,
    totalHours,
    totalDays,
    workingDayCount,
    breakdown,
  };
}

export function formatDurationSummary(totalHours: number, hoursPerDay = 8): string {
  if (totalHours <= 0) return '0 ชม.';
  const wholeDays = Math.floor(totalHours / hoursPerDay);
  const remHours = Math.round((totalHours - wholeDays * hoursPerDay) * 100) / 100;

  if (wholeDays === 0) {
    return `${remHours} ชม.`;
  }
  if (remHours === 0) {
    return `${wholeDays} วัน (${totalHours} ชม.)`;
  }
  return `${wholeDays} วัน ${remHours} ชม. (รวม ${totalHours} ชม.)`;
}

export function formatHoursAsDays(totalHours: number, hoursPerDay = 8): string {
  const days = Math.round((totalHours / hoursPerDay) * 100) / 100;
  return `${days} วัน`;
}

export function formatThaiDateTime(iso: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const datePart = d.toLocaleDateString('th-TH', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${datePart} · ${hh}:${mm}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isValidHHMM(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/**
 * Returns sorted unique 2-digit 24-hour options (e.g. ["08", ..., "17"])
 * strictly bounded to [workStart, workEnd]. Optionally keeps a legacy value's hour
 * so editing an older request never silently drops its existing time.
 */
export function getWorkHourOptions(
  workStart = '08:00',
  workEnd = '17:00',
  currentValue?: string
): string[] {
  const startMin = parseTimeToMinutes(isValidHHMM(workStart) ? workStart : '08:00');
  const endMin = parseTimeToMinutes(isValidHHMM(workEnd) ? workEnd : '17:00');
  const minH = Math.floor(Math.min(startMin, endMin) / 60);
  const maxH = Math.floor(Math.max(startMin, endMin) / 60);

  const hours = new Set<string>();
  for (let h = minH; h <= maxH; h += 1) {
    hours.add(pad2(h));
  }
  if (currentValue && isValidHHMM(currentValue)) {
    hours.add(currentValue.slice(0, 2));
  }
  return Array.from(hours).sort((a, b) => Number(a) - Number(b));
}

/**
 * Returns sorted unique 2-digit minute options in `stepMinutes` increments (default 5 min)
 * strictly bounded to [workStart, workEnd] for the given hour (e.g. hour "17" with
 * workEnd "17:00" returns ["00"]). Optionally keeps a legacy non-grid minute value.
 */
export function getWorkMinuteOptions(
  hourStr: string,
  workStart = '08:00',
  workEnd = '17:00',
  stepMinutes = 5,
  currentValue?: string
): string[] {
  const hour = Number(hourStr);
  if (Number.isNaN(hour) || hour < 0 || hour > 23) return ['00'];

  const safeStart = isValidHHMM(workStart) ? workStart : '08:00';
  const safeEnd = isValidHHMM(workEnd) ? workEnd : '17:00';
  const startMin = parseTimeToMinutes(safeStart);
  const endMin = parseTimeToMinutes(safeEnd);
  const lo = Math.min(startMin, endMin);
  const hi = Math.max(startMin, endMin);

  const loHour = Math.floor(lo / 60);
  const hiHour = Math.floor(hi / 60);
  const minM = hour === loHour ? lo % 60 : 0;
  const maxM = hour === hiHour ? hi % 60 : 59;

  const mins = new Set<string>();
  if (hour >= loHour && hour <= hiHour && minM <= maxM) {
    const step = Math.max(1, stepMinutes);
    if (hour === loHour) {
      mins.add(pad2(minM));
    }
    const firstStep = Math.ceil(minM / step) * step;
    for (let m = firstStep; m <= maxM; m += step) {
      mins.add(pad2(m));
    }
    if (hour === hiHour) {
      mins.add(pad2(maxM));
    }
  } else {
    // Legacy hour outside configured shift: preserve its exact minute if available
    if (currentValue && isValidHHMM(currentValue) && currentValue.slice(0, 2) === pad2(hour)) {
      mins.add(currentValue.slice(3, 5));
    } else {
      mins.add('00');
    }
  }

  if (currentValue && isValidHHMM(currentValue) && currentValue.slice(0, 2) === pad2(hour)) {
    mins.add(currentValue.slice(3, 5));
  }

  return Array.from(mins).sort((a, b) => Number(a) - Number(b));
}

/**
 * Clamps a target hour/minute selection into the valid [workStart, workEnd] option set.
 */
export function clampTimeToWorkShift(
  nextHour: string,
  preferredMinute: string,
  workStart = '08:00',
  workEnd = '17:00',
  stepMinutes = 5
): string {
  const validMinutes = getWorkMinuteOptions(nextHour, workStart, workEnd, stepMinutes);
  if (validMinutes.includes(preferredMinute)) {
    return `${nextHour}:${preferredMinute}`;
  }
  const target = Number(preferredMinute);
  if (Number.isNaN(target)) {
    return `${nextHour}:${validMinutes[0]}`;
  }
  // Pick closest valid minute within the selected hour
  let best = validMinutes[0];
  let bestDiff = Math.abs(Number(best) - target);
  for (const m of validMinutes) {
    const diff = Math.abs(Number(m) - target);
    if (diff < bestDiff) {
      best = m;
      bestDiff = diff;
    }
  }
  return `${nextHour}:${best}`;
}
