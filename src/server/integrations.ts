import {
  EMPLOYMENT_TYPE_LABELS,
  LEAVE_STATUS_META,
  LEAVE_TYPE_META,
  type EmploymentType,
} from '../shared/leaveTypes.ts';
import { db, getWorkSettings } from './db.ts';

const REQUIRED_TABS = [
  'Leave_Requests_Monthly',
  'Leave_Requests_Daily',
  'Summary_Monthly',
  'Summary_Daily',
  'Approval_Audit_Log',
] as const;

export async function syncDataToGoogleSheets(
  googleAccessToken: string,
  spreadsheetId: string
): Promise<{
  ok: boolean;
  spreadsheetUrl?: string;
  syncedRequests?: number;
  syncedEmployees?: number;
  error?: string;
}> {
  const settings = getWorkSettings();

  // 1. Inspect existing spreadsheet metadata first (never assume sheet names exist)
  const metaResp = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets.properties`,
    {
      headers: { Authorization: `Bearer ${googleAccessToken}` },
    }
  );
  if (!metaResp.ok) {
    const errText = await metaResp.text();
    return {
      ok: false,
      error: `ไม่สามารถอ่าน Spreadsheet (${metaResp.status}): ${errText.slice(0, 180)}`,
    };
  }
  const meta = (await metaResp.json()) as {
    spreadsheetId: string;
    spreadsheetUrl: string;
    properties?: { title?: string };
    sheets?: Array<{ properties?: { title?: string; sheetId?: number } }>;
  };

  const existingTitles = new Set(
    (meta.sheets || []).map((s) => s.properties?.title).filter(Boolean) as string[]
  );

  const addSheetRequests = REQUIRED_TABS.filter((title) => !existingTitles.has(title)).map(
    (title) => ({ addSheet: { properties: { title } } })
  );

  if (addSheetRequests.length > 0) {
    const batchResp = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${googleAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ requests: addSheetRequests }),
      }
    );
    if (!batchResp.ok) {
      const errText = await batchResp.text();
      return {
        ok: false,
        error: `สร้างแท็บไม่สำเร็จ (${batchResp.status}): ${errText.slice(0, 160)}`,
      };
    }
  }

  // 2. Build Leave_Requests rows separated by Monthly / Daily
  const leaveRows = db
    .prepare(
      `SELECT lr.*, e.full_name as employee_name, e.department as employee_department,
              e.position as employee_position, e.employment_type as employee_employment_type
       FROM leave_requests lr
       JOIN employees e ON e.id = lr.employee_id
       WHERE e.active = 1
       ORDER BY lr.created_at DESC`
    )
    .all() as any[];

  const leaveHeader = [
    'Request ID',
    'Employee ID',
    'Employee Name',
    'Employment Type',
    'Department',
    'Position',
    'Leave Type',
    'Start DateTime',
    'End DateTime',
    'Total Hours',
    'Total Days',
    'Status',
    'Approval Step',
    'Reason',
    'Attachment',
    'Updated At',
  ];

  const mapLeaveRow = (r: any) => {
    const empType: EmploymentType = r.employee_employment_type === 'daily' ? 'daily' : 'monthly';
    return [
      r.id,
      r.employee_id,
      r.employee_name,
      EMPLOYMENT_TYPE_LABELS[empType],
      r.employee_department,
      r.employee_position,
      LEAVE_TYPE_META[r.leave_type as keyof typeof LEAVE_TYPE_META]?.label || r.leave_type,
      r.start_datetime,
      r.end_datetime,
      Number(r.total_hours),
      Number(r.total_days),
      LEAVE_STATUS_META[r.status as keyof typeof LEAVE_STATUS_META]?.label || r.status,
      `${r.current_step}/${r.total_steps}`,
      r.reason,
      r.attachment_name || '-',
      r.updated_at,
    ];
  };

  const monthlyLeaveValues: any[][] = [
    leaveHeader,
    ...leaveRows.filter((r) => r.employee_employment_type !== 'daily').map(mapLeaveRow),
  ];
  const dailyLeaveValues: any[][] = [
    leaveHeader,
    ...leaveRows.filter((r) => r.employee_employment_type === 'daily').map(mapLeaveRow),
  ];

  // 3. Build Employee Summary rows separated by Monthly / Daily
  const employees = db
    .prepare('SELECT * FROM employees WHERE active = 1 ORDER BY id ASC')
    .all() as any[];

  const leaveAgg = db
    .prepare(
      `SELECT employee_id, leave_type, status, COALESCE(SUM(total_hours), 0) as hrs
       FROM leave_requests
       WHERE status IN ('approved', 'pending')
       GROUP BY employee_id, leave_type, status`
    )
    .all() as Array<{ employee_id: string; leave_type: string; status: string; hrs: number }>;

  const aggMap = new Map<string, Record<string, number>>();
  for (const row of leaveAgg) {
    if (!aggMap.has(row.employee_id)) {
      aggMap.set(row.employee_id, {});
    }
    aggMap.get(row.employee_id)![`${row.leave_type}_${row.status}`] = Number(row.hrs);
  }

  const empTypeById = new Map<string, EmploymentType>();
  for (const e of employees) {
    empTypeById.set(e.id, e.employment_type === 'daily' ? 'daily' : 'monthly');
  }

  const summaryHeader = [
    'Employee ID',
    'Full Name',
    'Employment Type',
    'Department',
    'Position',
    'Role',
    'Annual Quota (h)',
    'Annual Used (h)',
    'Annual Remaining (h)',
    'Personal Quota (h)',
    'Personal Used (h)',
    'Personal Remaining (h)',
    'Personal Over-Quota / Unpaid (h)',
    'Sick Quota (h)',
    'Sick Used (h)',
    'Sick Remaining (h)',
  ];

  const mapSummaryRow = (e: any) => {
    const empType: EmploymentType = e.employment_type === 'daily' ? 'daily' : 'monthly';
    const m = aggMap.get(e.id) || {};
    const aUsed = m.annual_approved || 0;
    const pUsed = m.personal_approved || 0;
    const pPending = m.personal_pending || 0;
    const pQuota = Number(e.personal_quota_hours);
    const pRemaining = Math.round((pQuota - pUsed - pPending) * 100) / 100;
    const pOverQuotaApproved = Math.max(0, Math.round((pUsed - pQuota) * 100) / 100);
    const sUsed = m.sick_approved || 0;
    return [
      e.id,
      e.full_name,
      EMPLOYMENT_TYPE_LABELS[empType],
      e.department,
      e.position,
      e.role,
      Number(e.annual_quota_hours),
      aUsed,
      Math.max(0, Number(e.annual_quota_hours) - aUsed - (m.annual_pending || 0)),
      pQuota,
      pUsed,
      pRemaining,
      pOverQuotaApproved,
      Number(e.sick_quota_hours),
      sUsed,
      Math.max(0, Number(e.sick_quota_hours) - sUsed - (m.sick_pending || 0)),
    ];
  };

  const monthlySummaryValues: any[][] = [
    summaryHeader,
    ...employees.filter((e) => e.employment_type !== 'daily').map(mapSummaryRow),
  ];
  const dailySummaryValues: any[][] = [
    summaryHeader,
    ...employees.filter((e) => e.employment_type === 'daily').map(mapSummaryRow),
  ];

  // 4. Build rows for Approval_Audit_Log with requester Employment Type
  const auditRows = db
    .prepare(
      `SELECT al.*, e.employment_type as requester_employment_type
       FROM approval_logs al
       LEFT JOIN leave_requests lr ON lr.id = al.request_id
       LEFT JOIN employees e ON e.id = lr.employee_id
       ORDER BY al.acted_at DESC
       LIMIT 500`
    )
    .all() as any[];

  const auditValues: any[][] = [
    [
      'Log ID',
      'Request ID',
      'Employment Type',
      'Step',
      'Actor ID',
      'Actor Name',
      'Action',
      'Comment',
      'Timestamp',
    ],
    ...auditRows.map((a) => {
      const empType: EmploymentType = a.requester_employment_type === 'daily' ? 'daily' : 'monthly';
      return [
        a.id,
        a.request_id,
        a.requester_employment_type ? EMPLOYMENT_TYPE_LABELS[empType] : '-',
        Number(a.step_order),
        a.approver_id,
        a.approver_name,
        a.action,
        a.comment,
        a.acted_at,
      ];
    }),
  ];

  // Clear all 5 target tabs before writing to prevent stale trailing rows
  await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchClear`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${googleAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ranges: REQUIRED_TABS.map((t) => `${t}!A:Z`),
      }),
    }
  );

  const updateResp = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${googleAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: [
          { range: 'Leave_Requests_Monthly!A1', values: monthlyLeaveValues },
          { range: 'Leave_Requests_Daily!A1', values: dailyLeaveValues },
          { range: 'Summary_Monthly!A1', values: monthlySummaryValues },
          { range: 'Summary_Daily!A1', values: dailySummaryValues },
          { range: 'Approval_Audit_Log!A1', values: auditValues },
        ],
      }),
    }
  );

  if (!updateResp.ok) {
    const errText = await updateResp.text();
    return {
      ok: false,
      error: `อัปเดตข้อมูล Google Sheets ไม่สำเร็จ (${updateResp.status}): ${errText.slice(0, 180)}`,
    };
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE work_settings
     SET sheets_spreadsheet_id = ?, sheets_spreadsheet_title = ?, sheets_last_synced_at = ?
     WHERE id = 1`
  ).run(
    spreadsheetId,
    meta.properties?.title || settings.sheetsSpreadsheetTitle || 'WorkLeave Sync',
    now
  );

  db.prepare(
    `UPDATE sheets_sync_queue SET status = 'synced', synced_at = ? WHERE status = 'pending'`
  ).run(now);

  return {
    ok: true,
    spreadsheetUrl: meta.spreadsheetUrl,
    syncedRequests: leaveRows.length,
    syncedEmployees: employees.length,
  };
}

export async function createGoogleSpreadsheet(
  googleAccessToken: string,
  title: string
): Promise<{
  ok: boolean;
  spreadsheetId?: string;
  spreadsheetUrl?: string;
  title?: string;
  error?: string;
}> {
  const resp = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${googleAccessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: { title: title || 'WorkLeave Enterprise — Leave Management Sync' },
      sheets: REQUIRED_TABS.map((tabTitle) => ({ properties: { title: tabTitle } })),
    }),
  });

  if (!resp.ok) {
    const text = await resp.text();
    return { ok: false, error: `สร้าง Google Sheet ไม่สำเร็จ (${resp.status}): ${text.slice(0, 180)}` };
  }

  const created = (await resp.json()) as {
    spreadsheetId: string;
    spreadsheetUrl: string;
    properties?: { title?: string };
  };

  db.prepare(
    `UPDATE work_settings SET sheets_spreadsheet_id = ?, sheets_spreadsheet_title = ? WHERE id = 1`
  ).run(created.spreadsheetId, created.properties?.title || title);

  return {
    ok: true,
    spreadsheetId: created.spreadsheetId,
    spreadsheetUrl: created.spreadsheetUrl,
    title: created.properties?.title || title,
  };
}
