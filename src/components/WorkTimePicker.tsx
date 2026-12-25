import { ChevronDown, Clock, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  clampTimeToWorkShift,
  getWorkHourOptions,
  getWorkMinuteOptions,
} from '../shared/leaveCalculator.ts';

interface WorkTimePickerProps {
  value: string;
  onChange: (nextHHMM: string) => void;
  workStart: string;
  workEnd: string;
  stepMinutes?: number;
  labelPrefix?: string;
  compact?: boolean;
}

const ITEM_HEIGHT = 36; // Matches Tailwind h-9

interface WheelColumnProps {
  options: string[];
  selected: string;
  onSelect: (value: string) => void;
  label: string;
  isOpen: boolean;
}

function WheelColumn({ options, selected, onSelect, label, isOpen }: WheelColumnProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollTimerRef = useRef<number | null>(null);
  const programmaticTimerRef = useRef<number | null>(null);
  const isProgrammaticRef = useRef(false);
  const hasInitializedRef = useRef(false);

  // Clear timers on unmount
  useEffect(() => {
    return () => {
      if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
      if (programmaticTimerRef.current) window.clearTimeout(programmaticTimerRef.current);
    };
  }, []);

  // Align wheel position when opened or when selected value/options change externally
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !isOpen) {
      hasInitializedRef.current = false;
      return;
    }
    const idx = Math.max(0, options.indexOf(selected));
    const targetTop = idx * ITEM_HEIGHT;

    if (!hasInitializedRef.current) {
      hasInitializedRef.current = true;
      isProgrammaticRef.current = true;
      el.scrollTop = targetTop;
      if (programmaticTimerRef.current) window.clearTimeout(programmaticTimerRef.current);
      programmaticTimerRef.current = window.setTimeout(() => {
        isProgrammaticRef.current = false;
      }, 120);
      return;
    }

    if (Math.abs(el.scrollTop - targetTop) > 2) {
      isProgrammaticRef.current = true;
      el.scrollTo({ top: targetTop, behavior: 'smooth' });
      if (programmaticTimerRef.current) window.clearTimeout(programmaticTimerRef.current);
      programmaticTimerRef.current = window.setTimeout(() => {
        isProgrammaticRef.current = false;
      }, 280);
    }
  }, [options, selected, isOpen]);

  const handleScroll = () => {
    if (isProgrammaticRef.current) return;
    const el = scrollRef.current;
    if (!el) return;

    if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = window.setTimeout(() => {
      const idx = Math.max(0, Math.min(options.length - 1, Math.round(el.scrollTop / ITEM_HEIGHT)));
      const nextVal = options[idx];
      if (nextVal && nextVal !== selected) {
        onSelect(nextVal);
      }
      // Gently snap exact center alignment if resting slightly off
      const exactTop = idx * ITEM_HEIGHT;
      if (Math.abs(el.scrollTop - exactTop) > 1) {
        isProgrammaticRef.current = true;
        el.scrollTo({ top: exactTop, behavior: 'smooth' });
        if (programmaticTimerRef.current) window.clearTimeout(programmaticTimerRef.current);
        programmaticTimerRef.current = window.setTimeout(() => {
          isProgrammaticRef.current = false;
        }, 200);
      }
    }, 65);
  };

  const handleItemClick = (opt: string, idx: number) => {
    const el = scrollRef.current;
    if (el) {
      isProgrammaticRef.current = true;
      el.scrollTo({ top: idx * ITEM_HEIGHT, behavior: 'smooth' });
      if (programmaticTimerRef.current) window.clearTimeout(programmaticTimerRef.current);
      programmaticTimerRef.current = window.setTimeout(() => {
        isProgrammaticRef.current = false;
      }, 280);
    }
    if (opt !== selected) {
      onSelect(opt);
    }
  };

  return (
    <div className="flex flex-col items-center">
      <div className="mb-1.5 text-[11px] font-medium text-slate-500">{label}</div>
      <div className="relative h-[180px] w-20 select-none overflow-hidden">
        {/* Top & bottom fade masks */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-[68px] bg-gradient-to-b from-white via-white/85 to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-[68px] bg-gradient-to-t from-white via-white/85 to-transparent" />

        {/* Center active selection indicator */}
        <div className="pointer-events-none absolute inset-x-1 top-[72px] z-0 h-9 rounded-lg border border-blue-200 bg-blue-50/75" />

        {/* Scrollable drum */}
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          role="listbox"
          aria-label={label}
          className="relative z-20 h-full snap-y snap-mandatory overflow-y-auto py-[72px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {options.map((opt, idx) => {
            const active = opt === selected;
            return (
              <button
                key={opt}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => handleItemClick(opt, idx)}
                className={`flex h-9 w-full snap-center items-center justify-center font-mono tabular-nums transition-all ${
                  active
                    ? 'text-lg font-bold text-blue-700'
                    : 'text-sm font-medium text-slate-400 hover:text-slate-600'
                }`}
              >
                {opt}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * Compact 24-hour time button (e.g. "08:15 น.") that opens a dual-column
 * scroll-wheel picker bounded to the configured working shift (default 08:00–17:00)
 * with 5-minute granularity on the minute wheel.
 */
export function WorkTimePicker({
  value,
  onChange,
  workStart,
  workEnd,
  stepMinutes = 5,
  labelPrefix = 'เวลา',
  compact = false,
}: WorkTimePickerProps) {
  const safeStart = workStart || '08:00';
  const safeEnd = workEnd || '17:00';
  const displayValue = value || safeStart;

  const [open, setOpen] = useState(false);
  const [draftHour, setDraftHour] = useState(displayValue.slice(0, 2));
  const [draftMinute, setDraftMinute] = useState(displayValue.slice(3, 5));

  const openPicker = () => {
    const [h = safeStart.slice(0, 2), m = safeStart.slice(3, 5)] = displayValue.split(':');
    setDraftHour(h);
    setDraftMinute(m);
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        onChange(`${draftHour}:${draftMinute}`);
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, draftHour, draftMinute, onChange]);

  const draftValue = `${draftHour}:${draftMinute}`;

  const hourOptions = useMemo(
    () => getWorkHourOptions(safeStart, safeEnd, draftValue),
    [safeStart, safeEnd, draftValue]
  );

  const minuteOptions = useMemo(
    () => getWorkMinuteOptions(draftHour, safeStart, safeEnd, stepMinutes, draftValue),
    [draftHour, safeStart, safeEnd, stepMinutes, draftValue]
  );

  const handleSelectHour = (nextHour: string) => {
    const clamped = clampTimeToWorkShift(nextHour, draftMinute, safeStart, safeEnd, stepMinutes);
    const [h, m] = clamped.split(':');
    setDraftHour(h);
    setDraftMinute(m);
  };

  const handleSelectMinute = (nextMinute: string) => {
    setDraftMinute(nextMinute);
  };

  const handleConfirm = () => {
    onChange(`${draftHour}:${draftMinute}`);
    setOpen(false);
  };

  const padY = compact ? 'py-1.5' : 'py-2';

  return (
    <>
      <button
        type="button"
        onClick={openPicker}
        aria-label={`เลือก${labelPrefix} ปัจจุบัน ${displayValue} น.`}
        className={`flex w-full items-center justify-between rounded-lg border border-slate-300 bg-white px-3 ${padY} text-left transition-colors hover:border-blue-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20`}
      >
        <span className="flex items-center gap-2">
          <Clock className="h-3.5 w-3.5 text-blue-700" />
          <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
            {displayValue} น.
          </span>
        </span>
        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/35 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`เลือก${labelPrefix}`}
          onClick={() => setOpen(false)}
        >
          <div
            className="w-full max-w-[272px] rounded-2xl border border-slate-200 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <div>
                <div className="text-xs font-medium text-slate-500">เลือก{labelPrefix}</div>
                <div className="mt-0.5 font-mono text-xl font-bold text-blue-700 tabular-nums">
                  {draftHour}:{draftMinute}{' '}
                  <span className="text-xs font-medium text-slate-500">น.</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="ปิด"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Dual Scroll Wheel */}
            <div className="px-4 py-3">
              <div className="flex items-center justify-center gap-2">
                <WheelColumn
                  label="ชั่วโมง"
                  options={hourOptions}
                  selected={draftHour}
                  onSelect={handleSelectHour}
                  isOpen={open}
                />
                <span className="mt-5 font-mono text-xl font-bold text-slate-400">:</span>
                <WheelColumn
                  label="นาที"
                  options={minuteOptions}
                  selected={draftMinute}
                  onSelect={handleSelectMinute}
                  isOpen={open}
                />
              </div>

              <div className="mt-2 text-center text-[11px] text-slate-400">
                ช่วงเวลา {safeStart}–{safeEnd} น. · กลิ้งหรือแตะเลือกทีละ {stepMinutes} นาที
              </div>
            </div>

            {/* Actions */}
            <div className="grid grid-cols-2 gap-2 border-t border-slate-100 px-4 py-3">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                onClick={handleConfirm}
                className="rounded-lg bg-blue-700 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-800"
              >
                ตกลง
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
