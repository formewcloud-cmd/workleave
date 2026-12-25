import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { calculateLeaveDuration } from './src/shared/leaveCalculator.ts';
import {
  normalizeDepartmentCodes,
  type EmployeePublic,
  type EmployeeRole,
  type EmploymentType,
  type LeaveType,
} from './src/shared/leaveTypes.ts';
import {
  db,
  enqueueSheetsSync,
  getApprovalChains,
  getEmployeeBalances,
  getHolidays,
  getLeaveRequestWithLogs,
  getNextEmployeeId,
  getSyncQueueStatus,
  getWorkSettings,
  hashPin,
  initDatabase,
  mapEmployeeRow,
  registerDepartmentCodes,
  resolveApprovalChainForEmployee,
  verifyPin,
} from './src/server/db.ts';
import {
  createGoogleSpreadsheet,
  syncDataToGoogleSheets,
} from './src/server/integrations.ts';

initDatabase();

const app = express();
const PORT = 3000;

app.use(express.json({ limit: '25mb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

app.get('/api/public/branding', (_req: Request, res: Response) => {
  const settings = getWorkSettings();
  const totalRow = db
    .prepare('SELECT COUNT(*) as total FROM employees WHERE active = 1')
    .get() as { total: number };
  const demoEmp = db
    .prepare("SELECT id FROM employees WHERE id = 'EMP001' AND full_name = 'สมชาย ใจดี'")
    .get();
  res.json({
    companyName: settings.companyName || 'WorkLeave Enterprise',
    showDemoShortcuts: Boolean(demoEmp),
    totalActiveEmployees: totalRow.total,
  });
});

interface AuthenticatedRequest extends Request {
  currentUser?: EmployeePublic;
  sessionToken?: string;
}

function getSessionToken(req: Request): string | null {
  const headerToken = req.header('x-wl-session');
  if (headerToken) return headerToken.trim();
  const cookieHeader = req.header('cookie') || '';
  const match = cookieHeader.match(/(?:^|;\s*)wl_session=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const token = getSessionToken(req);
  if (!token) {
    res.status(401).json({ error: 'กรุณาเข้าสู่ระบบด้วยรหัสพนักงาน' });
    return;
  }

  const sess = db
    .prepare(
      `SELECT s.token, s.expires_at, e.*
       FROM sessions s
       JOIN employees e ON e.id = s.employee_id
       WHERE s.token = ? AND e.active = 1`
    )
    .get(token) as any;

  if (!sess || new Date(sess.expires_at).getTime() < Date.now()) {
    res.status(401).json({ error: 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่อีกครั้ง' });
    return;
  }

  req.currentUser = mapEmployeeRow(sess);
  req.sessionToken = token;
  next();
}

function requireRoles(...roles: EmployeeRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.currentUser) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!roles.includes(req.currentUser.role)) {
      res.status(403).json({ error: 'ไม่มีสิทธิ์เข้าถึงส่วนจัดการนี้' });
      return;
    }
    next();
  };
}

function sanitizeSettingsForUser(_role: EmployeeRole) {
  return getWorkSettings();
}

function getPendingApprovalCount(approverId: string): number {
  const rows = db
    .prepare(
      `SELECT lr.current_step, lr.chain_snapshot_json
       FROM leave_requests lr
       JOIN employees e ON e.id = lr.employee_id
       WHERE lr.status = 'pending' AND e.active = 1`
    )
    .all() as Array<{ current_step: number; chain_snapshot_json: string }>;

  let count = 0;
  for (const r of rows) {
    const chain = JSON.parse(r.chain_snapshot_json || '[]') as Array<{
      stepOrder: number;
      approverId: string;
    }>;
    const step = chain.find((s) => s.stepOrder === Number(r.current_step));
    if (step && step.approverId === approverId) {
      count += 1;
    }
  }
  return count;
}

// ---------- AUTH ROUTES ----------

app.post('/api/auth/login', (req: Request, res: Response) => {
  const rawId = String(req.body?.employeeId || '').trim().toUpperCase();
  const pin = String(req.body?.pin || '').trim();

  if (!rawId || !pin) {
    res.status(400).json({ error: 'กรุณากรอกรหัสพนักงานและรหัส PIN' });
    return;
  }

  const empRow = db.prepare('SELECT * FROM employees WHERE UPPER(id) = ?').get(rawId) as any;
  if (!empRow) {
    res.status(401).json({ error: `ไม่พบรหัสพนักงาน ${rawId} ในระบบ` });
    return;
  }
  if (!empRow.active) {
    res.status(403).json({ error: 'รหัสพนักงานนี้ถูกระงับการใช้งาน กรุณาติดต่อ HR' });
    return;
  }

  if (!verifyPin(pin, empRow.pin_hash)) {
    res.status(401).json({ error: 'รหัส PIN ไม่ถูกต้อง (รหัสเริ่มต้นสำหรับบัญชีตัวอย่างคือ 1234)' });
    return;
  }

  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (token, employee_id, expires_at) VALUES (?, ?, ?)').run(
    token,
    empRow.id,
    expiresAt
  );

  const employee = mapEmployeeRow(empRow);
  const balances = getEmployeeBalances(employee.id);
  const pendingApprovalCount = getPendingApprovalCount(employee.id);

  res.cookie('wl_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });

  res.json({ token, employee, balances, pendingApprovalCount });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const user = req.currentUser!;
  const balances = getEmployeeBalances(user.id);
  const pendingApprovalCount = getPendingApprovalCount(user.id);
  res.json({ employee: user, balances, pendingApprovalCount });
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  const token = getSessionToken(req);
  if (token) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }
  res.clearCookie('wl_session');
  res.json({ ok: true });
});

app.post('/api/auth/change-pin', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const currentPin = String(req.body?.currentPin || '').trim();
  const newPin = String(req.body?.newPin || '').trim();
  if (newPin.length < 4 || newPin.length > 12) {
    res.status(400).json({ error: 'PIN ใหม่ต้องมี 4 ถึง 12 ตัวอักษร' });
    return;
  }
  const row = db.prepare('SELECT pin_hash FROM employees WHERE id = ?').get(req.currentUser!.id) as any;
  if (!row || !verifyPin(currentPin, row.pin_hash)) {
    res.status(400).json({ error: 'รหัส PIN ปัจจุบันไม่ถูกต้อง' });
    return;
  }
  db.prepare('UPDATE employees SET pin_hash = ? WHERE id = ?').run(hashPin(newPin), req.currentUser!.id);
  res.json({ ok: true });
});

// ---------- BOOTSTRAP & DIRECTORY ----------

app.get('/api/bootstrap', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const user = req.currentUser!;
  const settings = sanitizeSettingsForUser(user.role);
  const holidays = getHolidays();
  const chains = getApprovalChains();
  const myChain = resolveApprovalChainForEmployee(user);
  const deptRows = db
    .prepare('SELECT DISTINCT department FROM employees WHERE active = 1 ORDER BY department ASC')
    .all() as Array<{ department: string }>;
  const totalEmployeesRow = db
    .prepare('SELECT COUNT(*) as total FROM employees WHERE active = 1')
    .get() as { total: number };
  const pendingApprovalCount = getPendingApprovalCount(user.id);
  const syncStatus = getSyncQueueStatus();

  res.json({
    settings,
    holidays,
    chains,
    myChain,
    departments: normalizeDepartmentCodes(deptRows.map((d) => d.department)),
    totalActiveEmployees: totalEmployeesRow.total,
    pendingApprovalCount,
    syncStatus,
  });
});

app.get('/api/employees/directory', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const dept = String(req.query.dept || '').trim();
  const role = String(req.query.role || '').trim();
  const employmentType = String(req.query.employmentType || '').trim();
  const page = Math.max(1, Number(req.query.page || 1));
  const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25)));
  const offset = (page - 1) * limit;

  const whereClauses: string[] = [];
  const params: any[] = [];

  if (q) {
    whereClauses.push('(LOWER(id) LIKE ? OR LOWER(full_name) LIKE ? OR LOWER(position) LIKE ?)');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (dept && dept !== 'all') {
    whereClauses.push('department = ?');
    params.push(dept);
  }
  if (role && role !== 'all') {
    whereClauses.push('role = ?');
    params.push(role);
  }
  if (employmentType === 'daily' || employmentType === 'monthly') {
    whereClauses.push('employment_type = ?');
    params.push(employmentType);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const totalRow = db
    .prepare(`SELECT COUNT(*) as c FROM employees ${whereSql}`)
    .get(...params) as { c: number };

  const rows = db
    .prepare(`SELECT * FROM employees ${whereSql} ORDER BY id ASC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as any[];

  const posRows = db
    .prepare('SELECT DISTINCT position FROM employees ORDER BY position ASC')
    .all() as Array<{ position: string }>;

  res.json({
    items: rows.map(mapEmployeeRow),
    total: totalRow.c,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(totalRow.c / limit)),
    nextEmployeeId: getNextEmployeeId(),
    positions: posRows.map((p) => p.position).filter(Boolean),
  });
});

app.get(
  '/api/admin/employees/export',
  requireAuth,
  requireRoles('admin'),
  (_req: AuthenticatedRequest, res: Response) => {
    const rows = db.prepare('SELECT * FROM employees ORDER BY id ASC').all() as any[];
    const chains = getApprovalChains();
    const items = rows.map((row) => {
      const emp = mapEmployeeRow(row);
      const matched =
        chains.find((c) => c.scopeType === 'employee' && c.scopeValue === emp.id) ||
        chains.find((c) => c.scopeType === 'position' && c.scopeValue === emp.position) ||
        chains.find((c) => c.scopeType === 'department' && c.scopeValue === emp.department) ||
        chains.find((c) => c.scopeType === 'default');
      const directChain = chains.find(
        (c) => c.scopeType === 'employee' && c.scopeValue === emp.id
      );
      return {
        ...emp,
        directApproverId: directChain?.steps?.[0]?.approverId || '',
        effectiveApproverId: matched?.steps?.[0]?.approverId || '',
        effectiveApproverName: matched?.steps?.[0]?.approverName || '',
      };
    });
    res.json({ items });
  }
);

app.get('/api/employees/approvers', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  const rows = db
    .prepare(
      `SELECT * FROM employees WHERE active = 1 AND role IN ('approver', 'hr', 'admin') ORDER BY CASE WHEN role = 'approver' THEN 0 WHEN role = 'hr' THEN 1 ELSE 2 END, id ASC`
    )
    .all() as any[];
  res.json({ items: rows.map(mapEmployeeRow) });
});

// ---------- LEAVE REQUESTS ----------

app.get('/api/leaves/mine', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const user = req.currentUser!;
  const rows = db
    .prepare(
      `SELECT lr.*, e.full_name as employee_name, e.position as employee_position, e.department as employee_department, e.employment_type as employee_employment_type
       FROM leave_requests lr
       JOIN employees e ON e.id = lr.employee_id
       WHERE lr.employee_id = ?
       ORDER BY lr.created_at DESC`
    )
    .all(user.id) as any[];

  res.json({
    items: getLeaveRequestWithLogs(rows),
    balances: getEmployeeBalances(user.id),
  });
});

app.get('/api/leaves/approvals', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const user = req.currentUser!;
  const rows = db
    .prepare(
      `SELECT lr.*, e.full_name as employee_name, e.position as employee_position, e.department as employee_department, e.employment_type as employee_employment_type
       FROM leave_requests lr
       JOIN employees e ON e.id = lr.employee_id
       WHERE e.active = 1
       ORDER BY lr.created_at DESC`
    )
    .all() as any[];

  const all = getLeaveRequestWithLogs(rows);
  const personalBalCache = new Map<string, ReturnType<typeof getEmployeeBalances>[number] | null>();
  const getPersonalBal = (empId: string) => {
    if (!personalBalCache.has(empId)) {
      const per = getEmployeeBalances(empId).find((b) => b.type === 'personal') || null;
      personalBalCache.set(empId, per);
    }
    return personalBalCache.get(empId) || null;
  };

  const enrichedAll = all.map((r) =>
    r.leaveType === 'personal' ? { ...r, requesterPersonalBalance: getPersonalBal(r.employeeId) } : r
  );

  const pendingForMe = enrichedAll.filter((r) => {
    if (r.status !== 'pending') return false;
    const step = r.chainSnapshot.find((s) => s.stepOrder === r.currentStep);
    return step?.approverId === user.id;
  });

  const actedByMe = enrichedAll.filter((r) =>
    r.logs.some((l) => l.approverId === user.id && (l.action === 'approved' || l.action === 'rejected'))
  );

  const allOrg = user.role === 'hr' || user.role === 'admin' ? enrichedAll : [];

  res.json({
    pendingForMe,
    actedByMe,
    allOrg,
  });
});

app.get('/api/leaves/team-overlap', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const start = String(req.query.start || '');
  const end = String(req.query.end || '');
  const department = String(req.query.department || '');
  const excludeRequestId = String(req.query.excludeRequestId || '');

  if (!start || !end || !department) {
    res.json({ items: [] });
    return;
  }

  const rows = db
    .prepare(
      `SELECT lr.id, lr.employee_id, lr.leave_type, lr.start_datetime, lr.end_datetime, lr.total_hours, lr.status,
              e.full_name as employee_name, e.position as employee_position
       FROM leave_requests lr
       JOIN employees e ON e.id = lr.employee_id
       WHERE e.department = ?
         AND e.active = 1
         AND lr.status IN ('approved', 'pending')
         AND lr.id != ?
         AND lr.start_datetime <= ?
         AND lr.end_datetime >= ?
       ORDER BY lr.start_datetime ASC`
    )
    .all(department, excludeRequestId, end, start) as any[];

  res.json({
    items: rows.map((r) => ({
      id: r.id,
      employeeId: r.employee_id,
      employeeName: r.employee_name,
      employeePosition: r.employee_position,
      leaveType: r.leave_type,
      startDatetime: r.start_datetime,
      endDatetime: r.end_datetime,
      totalHours: Number(r.total_hours),
      status: r.status,
    })),
  });
});

app.get('/api/leaves/:id/attachment', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const user = req.currentUser!;
  const row = db.prepare('SELECT * FROM leave_requests WHERE id = ?').get(req.params.id) as any;
  if (!row) {
    res.status(404).json({ error: 'ไม่พบใบลานี้' });
    return;
  }

  const chain = JSON.parse(row.chain_snapshot_json || '[]') as Array<{ approverId: string }>;
  const canView =
    row.employee_id === user.id ||
    user.role === 'admin' ||
    user.role === 'hr' ||
    chain.some((s) => s.approverId === user.id);

  if (!canView) {
    res.status(403).json({ error: 'ไม่มีสิทธิ์เปิดดูเอกสารแนบนี้' });
    return;
  }

  const attachmentId = String(req.query.attachmentId || '').trim();
  const attRow = attachmentId
    ? (db
        .prepare('SELECT file_name, mime_type, data_url FROM leave_attachments WHERE id = ? AND request_id = ?')
        .get(attachmentId, row.id) as any)
    : (db
        .prepare('SELECT file_name, mime_type, data_url FROM leave_attachments WHERE request_id = ? ORDER BY created_at ASC LIMIT 1')
        .get(row.id) as any);

  if (attRow) {
    res.json({
      fileName: attRow.file_name,
      mimeType: attRow.mime_type,
      dataUrl: attRow.data_url,
    });
    return;
  }

  if (row.attachment_data) {
    res.json({
      fileName: row.attachment_name,
      mimeType: row.attachment_mime,
      dataUrl: row.attachment_data,
    });
    return;
  }

  res.status(404).json({ error: 'ไม่พบไฟล์แนบของใบลานี้' });
});

app.post('/api/leaves', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.currentUser!;
  const leaveType = String(req.body?.leaveType || '') as LeaveType;
  const startDatetime = String(req.body?.startDatetime || '').trim();
  const endDatetime = String(req.body?.endDatetime || '').trim();
  const reason = String(req.body?.reason || '').trim();

  const rawAttachments: Array<{ name: string; mime: string; dataUrl: string }> = Array.isArray(
    req.body?.attachments
  )
    ? req.body.attachments
    : req.body?.attachmentData
      ? [
          {
            name: String(req.body.attachmentName || 'attachment'),
            mime: String(req.body.attachmentMime || 'application/octet-stream'),
            dataUrl: String(req.body.attachmentData),
          },
        ]
      : [];

  if (!['annual', 'personal', 'sick'].includes(leaveType)) {
    res.status(400).json({ error: 'ประเภทการลาไม่ถูกต้อง' });
    return;
  }
  if (!reason) {
    res.status(400).json({ error: 'กรุณาระบุเหตุผลการลางาน' });
    return;
  }
  if (rawAttachments.length > 5) {
    res.status(400).json({ error: 'แนบเอกสารได้สูงสุด 5 ไฟล์ต่อครั้ง' });
    return;
  }
  for (const att of rawAttachments) {
    if (att.dataUrl && String(att.dataUrl).length > 7_500_000) {
      res.status(400).json({ error: `ไฟล์ ${att.name} มีขนาดเกิน 5MB` });
      return;
    }
  }

  const settings = getWorkSettings();
  const holidays = getHolidays();
  const calc = calculateLeaveDuration(startDatetime, endDatetime, settings, holidays);

  if (!calc.valid) {
    res.status(400).json({ error: calc.error || 'ช่วงเวลาไม่ถูกต้อง' });
    return;
  }

  // Check remaining quota (personal leave can exceed quota if allowOverQuotaPersonal is enabled)
  const balances = getEmployeeBalances(user.id);
  const targetBal = balances.find((b) => b.type === leaveType);
  let overQuotaHoursOnSubmit = 0;
  if (targetBal && calc.totalHours > targetBal.remainingHours) {
    if (leaveType === 'personal' && settings.allowOverQuotaPersonal) {
      overQuotaHoursOnSubmit =
        Math.round((calc.totalHours - Math.max(0, targetBal.remainingHours)) * 100) / 100;
    } else {
      res.status(400).json({
        error: `โควตา${targetBal.label}คงเหลือไม่เพียงพอ (คงเหลือ ${targetBal.remainingHours} ชม. แต่ขอลา ${calc.totalHours} ชม.)`,
      });
      return;
    }
  }

  const chainSnapshot = resolveApprovalChainForEmployee(user);
  if (chainSnapshot.length === 0) {
    res.status(400).json({ error: 'ยังไม่ได้ตั้งค่าสายการอนุมัติสำหรับตำแหน่ง/แผนกนี้ กรุณาติดต่อ Admin' });
    return;
  }

  const seqRow = db.prepare('SELECT COUNT(*) as c FROM leave_requests').get() as { c: number };
  const requestId = `LV-${new Date().getFullYear()}-${String(seqRow.c + 1).padStart(4, '0')}`;
  const now = new Date().toISOString();

  const firstAtt = rawAttachments[0] || null;
  const attachmentNameSummary =
    rawAttachments.length > 1
      ? rawAttachments.map((a) => String(a.name).slice(0, 60)).join(', ').slice(0, 180)
      : firstAtt
        ? String(firstAtt.name).slice(0, 180)
        : null;

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO leave_requests (
        id, employee_id, leave_type, start_datetime, end_datetime, total_hours, total_days,
        reason, attachment_name, attachment_mime, attachment_data, status, current_step, total_steps,
        chain_snapshot_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, ?, ?, ?, ?)`
    ).run(
      requestId,
      user.id,
      leaveType,
      startDatetime,
      endDatetime,
      calc.totalHours,
      calc.totalDays,
      reason,
      attachmentNameSummary,
      firstAtt ? String(firstAtt.mime).slice(0, 100) : null,
      null,
      chainSnapshot.length,
      JSON.stringify(chainSnapshot),
      now,
      now
    );

    const insertAtt = db.prepare(
      `INSERT INTO leave_attachments (id, request_id, file_name, mime_type, data_url, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    rawAttachments.forEach((att, idx) => {
      if (!att.dataUrl) return;
      insertAtt.run(
        `ATT-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        requestId,
        String(att.name || `document-${idx + 1}`).slice(0, 180),
        String(att.mime || 'application/octet-stream').slice(0, 100),
        String(att.dataUrl),
        user.id,
        now
      );
    });

    const submitComment =
      overQuotaHoursOnSubmit > 0
        ? `ยื่นคำขอลา (${calc.totalHours} ชม. · เกินโควตาลากิจ ${overQuotaHoursOnSubmit} ชม. เพื่อพิจารณาหักค่าจ้าง)`
        : `ยื่นคำขอลา (${calc.totalHours} ชม.)`;

    db.prepare(
      `INSERT INTO approval_logs (id, request_id, step_order, approver_id, approver_name, action, comment, acted_at)
       VALUES (?, ?, 0, ?, ?, 'submitted', ?, ?)`
    ).run(`LOG-${Date.now()}`, requestId, user.id, user.fullName, submitComment, now);
  });
  tx();

  const insertedRow = db
    .prepare(
      `SELECT lr.*, e.full_name as employee_name, e.position as employee_position, e.department as employee_department, e.employment_type as employee_employment_type
       FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id WHERE lr.id = ?`
    )
    .get(requestId) as any;
  const createdReq = getLeaveRequestWithLogs([insertedRow])[0];

  enqueueSheetsSync('LEAVE_SUBMITTED', { requestId, employeeId: user.id, totalHours: calc.totalHours });

  const googleToken = req.header('x-google-token') || null;

  let autoSynced = false;
  if (googleToken && settings.sheetsAutoSync && settings.sheetsSpreadsheetId) {
    const syncRes = await syncDataToGoogleSheets(googleToken, settings.sheetsSpreadsheetId);
    autoSynced = syncRes.ok;
  }

  res.status(201).json({
    request: createdReq,
    balances: getEmployeeBalances(user.id),
    autoSynced,
  });
});

app.put('/api/leaves/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.currentUser!;
  const row = db.prepare('SELECT * FROM leave_requests WHERE id = ?').get(req.params.id) as any;

  if (!row) {
    res.status(404).json({ error: 'ไม่พบใบลาที่ระบุ' });
    return;
  }
  if (row.employee_id !== user.id && user.role !== 'admin') {
    res.status(403).json({ error: 'ไม่มีสิทธิ์แก้ไขใบลานี้' });
    return;
  }
  if (row.status !== 'pending' && row.status !== 'approved') {
    res.status(400).json({ error: 'แก้ไขได้เฉพาะใบลาที่รออนุมัติหรืออนุมัติแล้วเท่านั้น' });
    return;
  }

  const leaveType = String(req.body?.leaveType || row.leave_type) as LeaveType;
  const startDatetime = String(req.body?.startDatetime || row.start_datetime).trim();
  const endDatetime = String(req.body?.endDatetime || row.end_datetime).trim();
  const reason = String(req.body?.reason ?? row.reason).trim();
  const editNote = String(req.body?.editNote || '').trim();

  const newAttachments: Array<{ name: string; mime: string; dataUrl: string }> = Array.isArray(
    req.body?.newAttachments
  )
    ? req.body.newAttachments
    : [];
  const removeAttachmentIds: string[] = Array.isArray(req.body?.removeAttachmentIds)
    ? req.body.removeAttachmentIds.map(String)
    : [];

  if (!['annual', 'personal', 'sick'].includes(leaveType)) {
    res.status(400).json({ error: 'ประเภทการลาไม่ถูกต้อง' });
    return;
  }
  if (!reason) {
    res.status(400).json({ error: 'กรุณาระบุเหตุผลการลางาน' });
    return;
  }

  const existingAttCountRow = db
    .prepare('SELECT COUNT(*) as c FROM leave_attachments WHERE request_id = ?')
    .get(row.id) as { c: number };
  const survivingCount = Math.max(0, existingAttCountRow.c - removeAttachmentIds.length);
  if (survivingCount + newAttachments.length > 8) {
    res.status(400).json({ error: 'แนบเอกสารรวมได้สูงสุด 8 ไฟล์ต่อใบลา' });
    return;
  }
  for (const att of newAttachments) {
    if (att.dataUrl && String(att.dataUrl).length > 7_500_000) {
      res.status(400).json({ error: `ไฟล์ ${att.name} มีขนาดเกิน 5MB` });
      return;
    }
  }

  const settings = getWorkSettings();
  const holidays = getHolidays();
  const calc = calculateLeaveDuration(startDatetime, endDatetime, settings, holidays);

  if (!calc.valid) {
    res.status(400).json({ error: calc.error || 'ช่วงเวลาไม่ถูกต้อง' });
    return;
  }

  // Check remaining quota excluding this leave request's current hours
  const balances = getEmployeeBalances(row.employee_id);
  const targetBal = balances.find((b) => b.type === leaveType);
  let overQuotaHoursOnEdit = 0;
  if (targetBal) {
    const creditFromCurrent =
      row.leave_type === leaveType && (row.status === 'pending' || row.status === 'approved')
        ? Number(row.total_hours)
        : 0;
    const availableHours = Math.round((targetBal.remainingHours + creditFromCurrent) * 100) / 100;
    if (calc.totalHours > availableHours) {
      if (leaveType === 'personal' && settings.allowOverQuotaPersonal) {
        overQuotaHoursOnEdit =
          Math.round((calc.totalHours - Math.max(0, availableHours)) * 100) / 100;
      } else {
        res.status(400).json({
          error: `โควตา${targetBal.label}คงเหลือไม่เพียงพอ (ใช้ได้ ${availableHours} ชม. แต่ขอลา ${calc.totalHours} ชม.)`,
        });
        return;
      }
    }
  }

  const oldHours = Number(row.total_hours);
  const detailsChanged =
    leaveType !== row.leave_type ||
    startDatetime !== row.start_datetime ||
    endDatetime !== row.end_datetime ||
    calc.totalHours !== oldHours;

  const reasonChanged = reason !== row.reason;
  const attachmentsChanged = newAttachments.length > 0 || removeAttachmentIds.length > 0;

  if (!detailsChanged && !reasonChanged && !attachmentsChanged && !editNote) {
    res.status(400).json({ error: 'ยังไม่มีข้อมูลที่เปลี่ยนแปลง' });
    return;
  }

  const chainSnapshot = JSON.parse(row.chain_snapshot_json || '[]') as any[];
  let newStatus = row.status;
  let newCurrentStep = Number(row.current_step);
  let statusChangedToPending = false;

  if (row.status === 'approved' && detailsChanged) {
    newStatus = 'pending';
    newCurrentStep = 1;
    statusChangedToPending = true;
  }

  const now = new Date().toISOString();
  const changeParts: string[] = [];
  if (oldHours !== calc.totalHours || startDatetime !== row.start_datetime || endDatetime !== row.end_datetime) {
    changeParts.push(`ปรับจำนวนลาจาก ${oldHours} ชม. เป็น ${calc.totalHours} ชม.`);
  }
  if (overQuotaHoursOnEdit > 0) {
    changeParts.push(`เกินโควตาลากิจ ${overQuotaHoursOnEdit} ชม.`);
  }
  if (leaveType !== row.leave_type) {
    changeParts.push(`เปลี่ยนประเภทลาเป็น ${leaveType}`);
  }
  if (newAttachments.length > 0) {
    changeParts.push(`แนบเอกสารเพิ่มเติม ${newAttachments.length} ไฟล์`);
  }
  if (removeAttachmentIds.length > 0) {
    changeParts.push(`ลบเอกสารเดิม ${removeAttachmentIds.length} ไฟล์`);
  }
  if (editNote) {
    changeParts.push(`หมายเหตุ: ${editNote}`);
  }
  const auditComment = changeParts.join(' · ') || 'แก้ไขรายละเอียดใบลา';

  const tx = db.transaction(() => {
    if (removeAttachmentIds.length > 0) {
      const delStmt = db.prepare('DELETE FROM leave_attachments WHERE id = ? AND request_id = ?');
      for (const attId of removeAttachmentIds) {
        delStmt.run(attId, row.id);
      }
    }

    if (newAttachments.length > 0) {
      const insertAtt = db.prepare(
        `INSERT INTO leave_attachments (id, request_id, file_name, mime_type, data_url, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      newAttachments.forEach((att, idx) => {
        if (!att.dataUrl) return;
        insertAtt.run(
          `ATT-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          row.id,
          String(att.name || `attachment-${idx + 1}`).slice(0, 180),
          String(att.mime || 'application/octet-stream').slice(0, 100),
          String(att.dataUrl),
          user.id,
          now
        );
      });
    }

    const latestAtts = db
      .prepare('SELECT file_name, mime_type FROM leave_attachments WHERE request_id = ? ORDER BY created_at ASC')
      .all(row.id) as Array<{ file_name: string; mime_type: string }>;

    const attNameSummary =
      latestAtts.length > 0
        ? latestAtts.map((a) => a.file_name).join(', ').slice(0, 180)
        : null;
    const attMimeSummary = latestAtts[0]?.mime_type || null;

    db.prepare(
      `UPDATE leave_requests
       SET leave_type = ?, start_datetime = ?, end_datetime = ?, total_hours = ?, total_days = ?,
           reason = ?, attachment_name = ?, attachment_mime = ?, attachment_data = NULL,
           status = ?, current_step = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      leaveType,
      startDatetime,
      endDatetime,
      calc.totalHours,
      calc.totalDays,
      reason,
      attNameSummary,
      attMimeSummary,
      newStatus,
      newCurrentStep,
      now,
      row.id
    );

    db.prepare(
      `INSERT INTO approval_logs (id, request_id, step_order, approver_id, approver_name, action, comment, acted_at)
       VALUES (?, ?, 0, ?, ?, 'edited', ?, ?)`
    ).run(
      `LOG-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      row.id,
      user.id,
      user.fullName,
      auditComment,
      now
    );
  });
  tx();

  const updatedRow = db
    .prepare(
      `SELECT lr.*, e.full_name as employee_name, e.position as employee_position, e.department as employee_department, e.employment_type as employee_employment_type
       FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id WHERE lr.id = ?`
    )
    .get(row.id) as any;
  const updatedReq = getLeaveRequestWithLogs([updatedRow])[0];

  enqueueSheetsSync('LEAVE_EDITED', {
    requestId: row.id,
    oldHours,
    newHours: calc.totalHours,
    status: newStatus,
  });

  const googleToken = req.header('x-google-token') || null;

  let autoSynced = false;
  if (googleToken && settings.sheetsAutoSync && settings.sheetsSpreadsheetId) {
    const syncRes = await syncDataToGoogleSheets(googleToken, settings.sheetsSpreadsheetId);
    autoSynced = syncRes.ok;
  }

  res.json({
    request: updatedReq,
    balances: getEmployeeBalances(row.employee_id),
    autoSynced,
    statusChangedToPending,
  });
});

app.post('/api/leaves/:id/decide', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.currentUser!;
  const action = String(req.body?.action || '') as 'approved' | 'rejected';
  const comment = String(req.body?.comment || '').trim();

  if (action !== 'approved' && action !== 'rejected') {
    res.status(400).json({ error: 'คำสั่งไม่ถูกต้อง' });
    return;
  }
  if (action === 'rejected' && !comment) {
    res.status(400).json({ error: 'กรุณาระบุเหตุผลในการไม่อนุมัติ' });
    return;
  }

  const row = db
    .prepare(
      `SELECT lr.*, e.full_name as employee_name, e.position as employee_position, e.department as employee_department, e.employment_type as employee_employment_type
       FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id WHERE lr.id = ?`
    )
    .get(req.params.id) as any;

  if (!row) {
    res.status(404).json({ error: 'ไม่พบใบลาที่ระบุ' });
    return;
  }
  if (row.status !== 'pending') {
    res.status(400).json({ error: 'ใบลานี้ได้ดำเนินการเสร็จสิ้นแล้ว' });
    return;
  }

  const chain = JSON.parse(row.chain_snapshot_json || '[]') as any[];
  const currentStepObj = chain.find((s) => s.stepOrder === Number(row.current_step));

  if (row.employee_id === user.id && user.role !== 'admin') {
    res.status(403).json({ error: 'ไม่สามารถอนุมัติคำขอลาของตนเองได้' });
    return;
  }
  if (
    !currentStepObj ||
    (currentStepObj.approverId !== user.id && user.role !== 'admin' && user.role !== 'hr')
  ) {
    res.status(403).json({ error: 'คุณไม่ใช่ผู้อนุมัติในลำดับปัจจุบันของใบลานี้' });
    return;
  }

  const now = new Date().toISOString();
  let newStatus = 'pending';
  let newStep = Number(row.current_step);

  if (action === 'rejected') {
    newStatus = 'rejected';
  } else if (newStep < Number(row.total_steps)) {
    newStep += 1;
    newStatus = 'pending';
  } else {
    newStatus = 'approved';
  }

  db.prepare(
    `UPDATE leave_requests SET status = ?, current_step = ?, updated_at = ? WHERE id = ?`
  ).run(newStatus, newStep, now, row.id);

  db.prepare(
    `INSERT INTO approval_logs (id, request_id, step_order, approver_id, approver_name, action, comment, acted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `LOG-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    row.id,
    Number(row.current_step),
    user.id,
    user.fullName,
    action,
    comment || (action === 'approved' ? 'อนุมัติคำขอลา' : ''),
    now
  );

  const updatedRow = db
    .prepare(
      `SELECT lr.*, e.full_name as employee_name, e.position as employee_position, e.department as employee_department, e.employment_type as employee_employment_type
       FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id WHERE lr.id = ?`
    )
    .get(row.id) as any;
  const updatedReq = getLeaveRequestWithLogs([updatedRow])[0];

  enqueueSheetsSync(action === 'approved' ? 'LEAVE_APPROVED' : 'LEAVE_REJECTED', {
    requestId: row.id,
    actorId: user.id,
    newStatus,
  });

  const googleToken = req.header('x-google-token') || null;

  const settings = getWorkSettings();
  let autoSynced = false;
  if (googleToken && settings.sheetsAutoSync && settings.sheetsSpreadsheetId) {
    const syncRes = await syncDataToGoogleSheets(googleToken, settings.sheetsSpreadsheetId);
    autoSynced = syncRes.ok;
  }

  res.json({
    request: updatedReq,
    pendingApprovalCount: getPendingApprovalCount(user.id),
    autoSynced,
  });
});

app.post('/api/leaves/:id/cancel', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.currentUser!;
  const row = db.prepare('SELECT * FROM leave_requests WHERE id = ?').get(req.params.id) as any;
  if (!row) {
    res.status(404).json({ error: 'ไม่พบใบลา' });
    return;
  }
  if (row.employee_id !== user.id && user.role !== 'admin') {
    res.status(403).json({ error: 'ไม่มีสิทธิ์ยกเลิกใบลานี้' });
    return;
  }
  if (row.status !== 'pending') {
    res.status(400).json({ error: 'ยกเลิกได้เฉพาะใบลาที่ยังรออนุมัติอยู่เท่านั้น' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare(`UPDATE leave_requests SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(
    now,
    row.id
  );
  db.prepare(
    `INSERT INTO approval_logs (id, request_id, step_order, approver_id, approver_name, action, comment, acted_at)
     VALUES (?, ?, 0, ?, ?, 'cancelled', 'พนักงานยกเลิกคำขอลาด้วยตนเอง', ?)`
  ).run(`LOG-${Date.now()}`, row.id, user.id, user.fullName, now);

  enqueueSheetsSync('LEAVE_CANCELLED', { requestId: row.id });

  const googleToken = req.header('x-google-token') || null;
  const settings = getWorkSettings();
  let autoSynced = false;
  if (googleToken && settings.sheetsAutoSync && settings.sheetsSpreadsheetId) {
    const syncRes = await syncDataToGoogleSheets(googleToken, settings.sheetsSpreadsheetId);
    autoSynced = syncRes.ok;
  }

  res.json({ ok: true, autoSynced, balances: getEmployeeBalances(user.id) });
});

// ---------- ADMIN BACK-OFFICE ROUTES ----------

function syncEmployeeDirectApprover(
  employeeId: string,
  employeeFullName: string,
  approverIdRaw: unknown,
  now: string
): { error?: string } {
  if (approverIdRaw === undefined) return {};
  const approverId = String(approverIdRaw || '').trim().toUpperCase();

  if (!approverId) {
    db.prepare("DELETE FROM approval_chains WHERE scope_type = 'employee' AND scope_value = ?").run(
      employeeId
    );
    return {};
  }

  if (approverId === employeeId) {
    return { error: 'ไม่สามารถกำหนดตัวเองเป็นผู้อนุมัติได้' };
  }

  const approverRow = db
    .prepare('SELECT * FROM employees WHERE id = ? AND active = 1')
    .get(approverId) as any;
  if (!approverRow) {
    return { error: `ไม่พบผู้อนุมัติรหัส ${approverId} หรือบัญชีถูกระงับ` };
  }

  const step = {
    stepOrder: 1,
    approverId: approverRow.id,
    approverName: approverRow.full_name,
    approverPosition: approverRow.position,
    approverEmail: approverRow.email || '',
    label: approverRow.position,
  };

  // Replace any prior per-employee chain for this employee with the selected 1-step approver
  db.prepare("DELETE FROM approval_chains WHERE scope_type = 'employee' AND scope_value = ?").run(
    employeeId
  );
  db.prepare(
    `INSERT INTO approval_chains (id, name, scope_type, scope_value, steps_json, updated_at)
     VALUES (?, ?, 'employee', ?, ?, ?)`
  ).run(
    `CHAIN-EMP-${employeeId}`,
    `สายอนุมัติเฉพาะบุคคล: ${employeeFullName}`,
    employeeId,
    JSON.stringify([step]),
    now
  );

  return {};
}

app.post(
  '/api/admin/employees',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.body?.id || '').trim().toUpperCase();
    const fullName = String(req.body?.fullName || '').trim();
    const position = String(req.body?.position || '').trim();
    const department = String(req.body?.department || '').trim();
    const role = String(req.body?.role || 'employee') as EmployeeRole;
    const employmentType: EmploymentType = req.body?.employmentType === 'daily' ? 'daily' : 'monthly';
    const email = String(req.body?.email || '').trim();
    const lineUserId = String(req.body?.lineUserId || '').trim();
    const pin = String(req.body?.pin || '1234').trim();
    const annualQuotaHours = Number(req.body?.annualQuotaHours ?? 48);
    const personalQuotaHours = Number(req.body?.personalQuotaHours ?? 56);
    const sickQuotaHours = Number(req.body?.sickQuotaHours ?? 240);

    if (!id || !fullName || !position || !department) {
      res.status(400).json({ error: 'กรุณากรอกรหัสพนักงาน ชื่อ ตำแหน่ง และแผนกให้ครบถ้วน' });
      return;
    }

    const exists = db.prepare('SELECT id FROM employees WHERE id = ?').get(id);
    if (exists) {
      res.status(409).json({ error: `รหัสพนักงาน ${id} มีอยู่ในระบบแล้ว` });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO employees (
        id, pin_hash, full_name, position, department, role, employment_type, email, line_user_id,
        annual_quota_hours, personal_quota_hours, sick_quota_hours, active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(
      id,
      hashPin(pin),
      fullName,
      position,
      department,
      role,
      employmentType,
      email,
      lineUserId,
      annualQuotaHours,
      personalQuotaHours,
      sickQuotaHours,
      now
    );

    const approverResult = syncEmployeeDirectApprover(id, fullName, req.body?.approverId, now);
    if (approverResult.error) {
      // Roll back employee creation if requested approver is invalid
      db.prepare('DELETE FROM employees WHERE id = ?').run(id);
      res.status(400).json({ error: approverResult.error });
      return;
    }

    registerDepartmentCodes([department]);
    const created = db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
    enqueueSheetsSync('EMPLOYEE_CREATED', { id, employmentType });
    res.status(201).json({ employee: mapEmployeeRow(created) });
  }
);

app.put(
  '/api/admin/employees/:id',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id || '').trim().toUpperCase();
    const existing = db.prepare('SELECT * FROM employees WHERE id = ?').get(id) as any;
    if (!existing) {
      res.status(404).json({ error: 'ไม่พบพนักงาน' });
      return;
    }

    const nextId = String(req.body?.newId ?? id).trim().toUpperCase();
    if (!nextId) {
      res.status(400).json({ error: 'กรุณาระบุรหัสพนักงาน' });
      return;
    }
    if (!/^[A-Za-z0-9._-]+$/.test(nextId) || nextId.length > 32) {
      res.status(400).json({
        error: 'รหัสพนักงานต้องเป็นตัวอักษรภาษาอังกฤษ ตัวเลข หรือ - _ . (ไม่เกิน 32 ตัวอักษร)',
      });
      return;
    }
    const isRenaming = nextId !== id;
    if (isRenaming) {
      const conflict = db.prepare('SELECT id FROM employees WHERE id = ?').get(nextId);
      if (conflict) {
        res.status(409).json({ error: `รหัสพนักงาน ${nextId} มีอยู่ในระบบแล้ว` });
        return;
      }
    }

    const fullName = String(req.body?.fullName ?? existing.full_name).trim();
    const position = String(req.body?.position ?? existing.position).trim();
    const department = String(req.body?.department ?? existing.department).trim();
    const role = (req.body?.role ?? existing.role) as EmployeeRole;
    const employmentType: EmploymentType =
      req.body?.employmentType === 'daily'
        ? 'daily'
        : req.body?.employmentType === 'monthly'
          ? 'monthly'
          : existing.employment_type === 'daily'
            ? 'daily'
            : 'monthly';
    const email = String(req.body?.email ?? existing.email).trim();
    const lineUserId = String(req.body?.lineUserId ?? existing.line_user_id).trim();
    const annualQuotaHours = Number(req.body?.annualQuotaHours ?? existing.annual_quota_hours);
    const personalQuotaHours = Number(req.body?.personalQuotaHours ?? existing.personal_quota_hours);
    const sickQuotaHours = Number(req.body?.sickQuotaHours ?? existing.sick_quota_hours);
    const active = req.body?.active !== undefined ? (req.body.active ? 1 : 0) : existing.active;
    const newPin = req.body?.resetPin ? String(req.body.resetPin).trim() : null;
    const nextPinHash = newPin && newPin.length >= 4 ? hashPin(newPin) : existing.pin_hash;

    const now = new Date().toISOString();

    const applyUpdate = db.transaction(() => {
      if (isRenaming) {
        db.prepare(
          `INSERT INTO employees (
            id, pin_hash, full_name, position, department, role, employment_type, email, line_user_id,
            annual_quota_hours, personal_quota_hours, sick_quota_hours, active, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          nextId,
          nextPinHash,
          fullName,
          position,
          department,
          role,
          employmentType,
          email,
          lineUserId,
          annualQuotaHours,
          personalQuotaHours,
          sickQuotaHours,
          active,
          existing.created_at
        );

        db.prepare('UPDATE leave_requests SET employee_id = ? WHERE employee_id = ?').run(nextId, id);
        db.prepare('UPDATE sessions SET employee_id = ? WHERE employee_id = ?').run(nextId, id);
        db.prepare('UPDATE approval_logs SET approver_id = ? WHERE approver_id = ?').run(nextId, id);
        db.prepare('UPDATE leave_attachments SET uploaded_by = ? WHERE uploaded_by = ?').run(nextId, id);
        db.prepare('UPDATE notification_logs SET recipient_id = ? WHERE recipient_id = ?').run(
          nextId,
          id
        );

        const reqSnapshots = db
          .prepare('SELECT id, chain_snapshot_json FROM leave_requests WHERE chain_snapshot_json LIKE ?')
          .all(`%${id}%`) as Array<{ id: string; chain_snapshot_json: string }>;
        const updateSnapshotStmt = db.prepare(
          'UPDATE leave_requests SET chain_snapshot_json = ? WHERE id = ?'
        );
        for (const r of reqSnapshots) {
          try {
            const parsed = JSON.parse(r.chain_snapshot_json || '[]') as Array<Record<string, any>>;
            let changed = false;
            const nextSteps = parsed.map((s) => {
              if (s.approverId === id) {
                changed = true;
                return { ...s, approverId: nextId, approverName: fullName, approverPosition: position };
              }
              return s;
            });
            if (changed) {
              updateSnapshotStmt.run(JSON.stringify(nextSteps), r.id);
            }
          } catch {
            // Skip malformed JSON
          }
        }

        const allChains = db
          .prepare('SELECT id, name, scope_type, scope_value, steps_json FROM approval_chains')
          .all() as Array<{
          id: string;
          name: string;
          scope_type: string;
          scope_value: string;
          steps_json: string;
        }>;
        for (const c of allChains) {
          let nextChainId = c.id;
          let nextScopeValue = c.scope_value;
          let chainChanged = false;

          if (c.scope_type === 'employee' && c.scope_value === id) {
            nextScopeValue = nextId;
            chainChanged = true;
            if (c.id === `CHAIN-EMP-${id}`) {
              const targetChainId = `CHAIN-EMP-${nextId}`;
              const idTaken = db
                .prepare('SELECT id FROM approval_chains WHERE id = ?')
                .get(targetChainId);
              if (!idTaken) {
                nextChainId = targetChainId;
              }
            }
          }

          let nextStepsJson = c.steps_json;
          try {
            const parsed = JSON.parse(c.steps_json || '[]') as Array<Record<string, any>>;
            let stepsChanged = false;
            const updatedSteps = parsed.map((s) => {
              if (s.approverId === id) {
                stepsChanged = true;
                return { ...s, approverId: nextId, approverName: fullName, approverPosition: position };
              }
              return s;
            });
            if (stepsChanged) {
              nextStepsJson = JSON.stringify(updatedSteps);
              chainChanged = true;
            }
          } catch {
            // Skip malformed JSON
          }

          if (chainChanged) {
            if (nextChainId !== c.id) {
              db.prepare(
                `INSERT INTO approval_chains (id, name, scope_type, scope_value, steps_json, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?)`
              ).run(nextChainId, c.name, c.scope_type, nextScopeValue, nextStepsJson, now);
              db.prepare('DELETE FROM approval_chains WHERE id = ?').run(c.id);
            } else {
              db.prepare(
                'UPDATE approval_chains SET scope_value = ?, steps_json = ?, updated_at = ? WHERE id = ?'
              ).run(nextScopeValue, nextStepsJson, now, c.id);
            }
          }
        }

        db.prepare('DELETE FROM employees WHERE id = ?').run(id);
      } else {
        db.prepare(
          `UPDATE employees
           SET full_name = ?, position = ?, department = ?, role = ?, employment_type = ?, email = ?, line_user_id = ?,
               annual_quota_hours = ?, personal_quota_hours = ?, sick_quota_hours = ?, active = ?, pin_hash = ?
           WHERE id = ?`
        ).run(
          fullName,
          position,
          department,
          role,
          employmentType,
          email,
          lineUserId,
          annualQuotaHours,
          personalQuotaHours,
          sickQuotaHours,
          active,
          nextPinHash,
          id
        );
      }

      const approverResult = syncEmployeeDirectApprover(nextId, fullName, req.body?.approverId, now);
      if (approverResult.error) {
        const err = new Error(approverResult.error) as Error & { status?: number };
        err.status = 400;
        throw err;
      }
    });

    try {
      applyUpdate();
    } catch (err: any) {
      const status = err?.status || 500;
      res.status(status).json({ error: err?.message || 'บันทึกข้อมูลพนักงานไม่สำเร็จ' });
      return;
    }

    registerDepartmentCodes([department]);
    const updated = db.prepare('SELECT * FROM employees WHERE id = ?').get(nextId);
    enqueueSheetsSync('EMPLOYEE_UPDATED', { id: nextId, previousId: isRenaming ? id : undefined });
    res.json({
      employee: mapEmployeeRow(updated),
      renamedFrom: isRenaming ? id : undefined,
    });
  }
);

app.delete(
  '/api/admin/employees/:id',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id || '').trim().toUpperCase();
    const adminUser = req.currentUser!;

    if (!id) {
      res.status(400).json({ error: 'ไม่พบรหัสพนักงาน' });
      return;
    }
    if (id === adminUser.id) {
      res.status(400).json({ error: 'ไม่สามารถลบบัญชีผู้ดูแลระบบที่กำลังใช้งานอยู่ได้' });
      return;
    }

    const existing = db.prepare('SELECT id, full_name FROM employees WHERE id = ?').get(id) as
      | { id: string; full_name: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'ไม่พบพนักงาน' });
      return;
    }

    const now = new Date().toISOString();
    const tx = db.transaction(() => {
      const leaveRows = db
        .prepare('SELECT id FROM leave_requests WHERE employee_id = ?')
        .all(id) as Array<{ id: string }>;

      const delAttStmt = db.prepare('DELETE FROM leave_attachments WHERE request_id = ?');
      const delLogStmt = db.prepare('DELETE FROM approval_logs WHERE request_id = ?');
      for (const lr of leaveRows) {
        delAttStmt.run(lr.id);
        delLogStmt.run(lr.id);
      }

      db.prepare('DELETE FROM leave_requests WHERE employee_id = ?').run(id);
      db.prepare('DELETE FROM sessions WHERE employee_id = ?').run(id);
      db.prepare("DELETE FROM approval_chains WHERE scope_type = 'employee' AND scope_value = ?").run(id);

      const allChains = db.prepare('SELECT * FROM approval_chains').all() as Array<{
        id: string;
        steps_json: string;
      }>;
      for (const chain of allChains) {
        const steps = JSON.parse(chain.steps_json || '[]') as Array<{
          stepOrder: number;
          approverId: string;
          approverName: string;
          approverPosition: string;
          approverEmail?: string;
          label: string;
        }>;
        if (!steps.some((s) => s.approverId === id)) continue;

        const nextSteps = steps
          .filter((s) => s.approverId !== id)
          .map((s, idx) => ({ ...s, stepOrder: idx + 1 }));

        if (nextSteps.length > 0) {
          db.prepare('UPDATE approval_chains SET steps_json = ?, updated_at = ? WHERE id = ?').run(
            JSON.stringify(nextSteps),
            now,
            chain.id
          );
        } else if (chain.id === 'CHAIN-DEFAULT') {
          const fallbackHr = db
            .prepare(
              `SELECT * FROM employees WHERE id != ? AND active = 1 AND role = 'hr' ORDER BY id ASC LIMIT 1`
            )
            .get(id) as any;
          const fallbackSteps = fallbackHr
            ? [
                {
                  stepOrder: 1,
                  approverId: fallbackHr.id,
                  approverName: fallbackHr.full_name,
                  approverPosition: fallbackHr.position,
                  approverEmail: fallbackHr.email || '',
                  label: 'ฝ่ายบุคคล (HR)',
                },
              ]
            : [
                {
                  stepOrder: 1,
                  approverId: adminUser.id,
                  approverName: adminUser.fullName,
                  approverPosition: adminUser.position,
                  approverEmail: adminUser.email || '',
                  label: 'ผู้อนุมัติหลัก',
                },
              ];
          db.prepare('UPDATE approval_chains SET steps_json = ?, updated_at = ? WHERE id = ?').run(
            JSON.stringify(fallbackSteps),
            now,
            chain.id
          );
        } else {
          db.prepare('DELETE FROM approval_chains WHERE id = ?').run(chain.id);
        }
      }

      db.prepare('DELETE FROM employees WHERE id = ?').run(id);
    });

    tx();
    enqueueSheetsSync('EMPLOYEE_DELETED', { id });
    res.json({ ok: true, deletedId: id });
  }
);

app.post(
  '/api/admin/employees/import',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (rows.length === 0) {
      res.status(400).json({ error: 'ไม่พบข้อมูลสำหรับนำเข้า' });
      return;
    }

    const defaultPinHash = hashPin('1234');
    const now = new Date().toISOString();
    const upsertStmt = db.prepare(`
      INSERT INTO employees (
        id, pin_hash, full_name, position, department, role, employment_type, email, line_user_id,
        annual_quota_hours, personal_quota_hours, sick_quota_hours, active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(id) DO UPDATE SET
        full_name = excluded.full_name,
        position = excluded.position,
        department = excluded.department,
        role = excluded.role,
        employment_type = excluded.employment_type,
        email = excluded.email,
        line_user_id = excluded.line_user_id,
        annual_quota_hours = excluded.annual_quota_hours,
        personal_quota_hours = excluded.personal_quota_hours,
        sick_quota_hours = excluded.sick_quota_hours
    `);

    const settings = getWorkSettings();
    const defaultAnnualHours = settings.defaultAnnualDays * settings.hoursPerDay;
    const defaultPersonalHours = settings.defaultPersonalDays * settings.hoursPerDay;
    const defaultSickHours = settings.defaultSickDays * settings.hoursPerDay;

    let imported = 0;
    let linkedApprovers = 0;
    const pendingApproverLinks: Array<{ id: string; fullName: string; approverId: string }> = [];
    const tx = db.transaction(() => {
      for (const r of rows) {
        const id = String(r.id || '').trim().toUpperCase();
        const fullName = String(r.fullName || '').trim();
        if (!id || !fullName) continue;
        const role = ['employee', 'approver', 'hr', 'admin'].includes(r.role) ? r.role : 'employee';
        const rawEmpType = String(r.employmentType || '').trim().toLowerCase();
        const employmentType: EmploymentType =
          rawEmpType === 'daily' || rawEmpType.includes('รายวัน') ? 'daily' : 'monthly';
        const annualH =
          r.annualQuotaHours !== undefined && r.annualQuotaHours !== '' && !Number.isNaN(Number(r.annualQuotaHours))
            ? Number(r.annualQuotaHours)
            : defaultAnnualHours;
        const personalH =
          r.personalQuotaHours !== undefined && r.personalQuotaHours !== '' && !Number.isNaN(Number(r.personalQuotaHours))
            ? Number(r.personalQuotaHours)
            : defaultPersonalHours;
        const sickH =
          r.sickQuotaHours !== undefined && r.sickQuotaHours !== '' && !Number.isNaN(Number(r.sickQuotaHours))
            ? Number(r.sickQuotaHours)
            : defaultSickHours;

        upsertStmt.run(
          id,
          defaultPinHash,
          fullName,
          String(r.position || 'Staff').trim(),
          String(r.department || 'Operations').trim(),
          role,
          employmentType,
          String(r.email || '').trim(),
          String(r.lineUserId || '').trim(),
          annualH,
          personalH,
          sickH,
          now
        );
        const approverId = String(r.approverId || '').trim().toUpperCase();
        if (approverId) {
          pendingApproverLinks.push({ id, fullName, approverId });
        }
        imported += 1;
      }

      // Link direct approvers after all imported employees exist in the table
      for (const link of pendingApproverLinks) {
        const resLink = syncEmployeeDirectApprover(link.id, link.fullName, link.approverId, now);
        if (!resLink.error) linkedApprovers += 1;
      }
    });
    tx();

    registerDepartmentCodes(rows.map((r: any) => String(r?.department || '').trim()));
    enqueueSheetsSync('EMPLOYEES_BULK_IMPORTED', { count: imported });
    res.json({ imported, linkedApprovers });
  }
);

app.post(
  '/api/admin/chains',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.body?.id || `CHAIN-${Date.now()}`).trim();
    const name = String(req.body?.name || '').trim();
    const scopeType = String(req.body?.scopeType || 'department');
    const scopeValue = String(req.body?.scopeValue || '').trim();
    const rawSteps = Array.isArray(req.body?.steps) ? req.body.steps : [];

    if (!name || !scopeValue || rawSteps.length === 0) {
      res.status(400).json({ error: 'กรุณากรอกชื่อสายอนุมัติ เป้าหมาย และผู้อนุมัติอย่างน้อย 1 ขั้น' });
      return;
    }

    const enrichedSteps = rawSteps.map((s: any, idx: number) => {
      const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(s.approverId) as any;
      return {
        stepOrder: idx + 1,
        approverId: emp ? emp.id : s.approverId,
        approverName: emp ? emp.full_name : s.approverName || s.approverId,
        approverPosition: emp ? emp.position : s.approverPosition || '',
        approverEmail: emp ? emp.email || '' : '',
        label: s.label || (emp ? emp.position : `ขั้นที่ ${idx + 1}`),
      };
    });

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO approval_chains (id, name, scope_type, scope_value, steps_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         scope_type = excluded.scope_type,
         scope_value = excluded.scope_value,
         steps_json = excluded.steps_json,
         updated_at = excluded.updated_at`
    ).run(id, name, scopeType, scopeValue, JSON.stringify(enrichedSteps), now);

    res.json({ chains: getApprovalChains() });
  }
);

app.delete(
  '/api/admin/chains/:id',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    if (req.params.id === 'CHAIN-DEFAULT') {
      res.status(400).json({ error: 'ไม่สามารถลบสายอนุมัติมาตรฐานองค์กรได้' });
      return;
    }
    db.prepare('DELETE FROM approval_chains WHERE id = ?').run(req.params.id);
    res.json({ chains: getApprovalChains() });
  }
);

app.put(
  '/api/admin/settings',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const current = getWorkSettings();
    const b = req.body || {};

    const nextCompanyName = String(b.companyName ?? current.companyName).trim() || 'WorkLeave Enterprise';

    const nextDepartmentCodes = Array.isArray(b.departmentCodes)
      ? normalizeDepartmentCodes(b.departmentCodes)
      : current.departmentCodes;

    db.prepare(
      `UPDATE work_settings SET
        company_name = ?,
        work_start = ?, work_end = ?, break_start = ?, break_end = ?,
        hours_per_day = ?, working_days_json = ?,
        default_annual_days = ?, default_personal_days = ?, default_sick_days = ?,
        allow_over_quota_personal = ?,
        sheets_spreadsheet_id = ?, sheets_spreadsheet_title = ?, sheets_auto_sync = ?,
        line_enabled = 0, line_channel_token = '', line_default_target_id = '', line_webhook_url = '',
        email_enabled = 0,
        department_codes_json = ?,
        saturday_half_day_enabled = ?,
        saturday_work_start = ?,
        saturday_work_end = ?
      WHERE id = 1`
    ).run(
      nextCompanyName,
      String(b.workStart ?? current.workStart),
      String(b.workEnd ?? current.workEnd),
      String(b.breakStart ?? current.breakStart),
      String(b.breakEnd ?? current.breakEnd),
      Number(b.hoursPerDay ?? current.hoursPerDay),
      JSON.stringify(Array.isArray(b.workingDays) ? b.workingDays : current.workingDays),
      Number(b.defaultAnnualDays ?? current.defaultAnnualDays),
      Number(b.defaultPersonalDays ?? current.defaultPersonalDays),
      Number(b.defaultSickDays ?? current.defaultSickDays),
      b.allowOverQuotaPersonal !== undefined
        ? b.allowOverQuotaPersonal
          ? 1
          : 0
        : current.allowOverQuotaPersonal
          ? 1
          : 0,
      String(b.sheetsSpreadsheetId ?? current.sheetsSpreadsheetId).trim(),
      String(b.sheetsSpreadsheetTitle ?? current.sheetsSpreadsheetTitle).trim(),
      b.sheetsAutoSync !== undefined ? (b.sheetsAutoSync ? 1 : 0) : current.sheetsAutoSync ? 1 : 0,
      JSON.stringify(nextDepartmentCodes),
      b.saturdayHalfDayEnabled !== undefined
        ? b.saturdayHalfDayEnabled
          ? 1
          : 0
        : current.saturdayHalfDayEnabled
          ? 1
          : 0,
      String(b.saturdayWorkStart ?? current.saturdayWorkStart).trim() || '08:00',
      String(b.saturdayWorkEnd ?? current.saturdayWorkEnd).trim() || '12:00'
    );

    res.json({ settings: getWorkSettings() });
  }
);

app.post(
  '/api/admin/setup/reset-demo',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const adminUser = req.currentUser!;
    const companyName = String(req.body?.companyName || '').trim();
    const adminFullName = String(req.body?.adminFullName || '').trim();
    const adminNewPin = String(req.body?.adminNewPin || '').trim();
    const removeDemoEmployees = Boolean(req.body?.removeDemoEmployees);

    if (adminNewPin && (adminNewPin.length < 4 || adminNewPin.length > 12)) {
      res.status(400).json({ error: 'PIN ใหม่ของ Admin ต้องมี 4 ถึง 12 ตัวอักษร' });
      return;
    }

    const now = new Date().toISOString();
    const tx = db.transaction(() => {
      if (companyName) {
        db.prepare('UPDATE work_settings SET company_name = ? WHERE id = 1').run(companyName);
      }

      if (adminFullName) {
        db.prepare('UPDATE employees SET full_name = ? WHERE id = ?').run(adminFullName, adminUser.id);
      }

      if (adminNewPin) {
        db.prepare('UPDATE employees SET pin_hash = ? WHERE id = ?').run(
          hashPin(adminNewPin),
          adminUser.id
        );
      }

      db.prepare('DELETE FROM leave_attachments').run();
      db.prepare('DELETE FROM approval_logs').run();
      db.prepare('DELETE FROM leave_requests').run();
      db.prepare('DELETE FROM notification_logs').run();
      db.prepare('DELETE FROM sheets_sync_queue').run();
      db.prepare('UPDATE work_settings SET sheets_last_synced_at = NULL WHERE id = 1').run();

      if (removeDemoEmployees) {
        db.prepare('DELETE FROM sessions WHERE employee_id != ?').run(adminUser.id);
        db.prepare('DELETE FROM employees WHERE id != ?').run(adminUser.id);

        const refreshedAdmin = db
          .prepare('SELECT * FROM employees WHERE id = ?')
          .get(adminUser.id) as any;
        const defaultSteps = [
          {
            stepOrder: 1,
            approverId: adminUser.id,
            approverName: refreshedAdmin?.full_name || adminUser.fullName,
            approverPosition: refreshedAdmin?.position || adminUser.position,
            approverEmail: '',
            label: 'ผู้อนุมัติหลักเริ่มต้น',
          },
        ];

        db.prepare("DELETE FROM approval_chains WHERE id != 'CHAIN-DEFAULT'").run();
        db.prepare(
          `INSERT INTO approval_chains (id, name, scope_type, scope_value, steps_json, updated_at)
           VALUES ('CHAIN-DEFAULT', 'สายอนุมัติมาตรฐานองค์กร', 'default', '*', ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             steps_json = excluded.steps_json,
             updated_at = excluded.updated_at`
        ).run(JSON.stringify(defaultSteps), now);
      }
    });

    tx();

    const updatedAdminRow = db.prepare('SELECT * FROM employees WHERE id = ?').get(adminUser.id);
    res.json({
      ok: true,
      settings: getWorkSettings(),
      employee: mapEmployeeRow(updatedAdminRow),
      chains: getApprovalChains(),
    });
  }
);

app.post(
  '/api/admin/setup/year-reset',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const resetQuotasToDefault = req.body?.resetQuotasToDefault !== false;
    const settings = getWorkSettings();

    const countRow = db.prepare('SELECT COUNT(*) as c FROM leave_requests').get() as { c: number };
    const deletedRequestsCount = Number(countRow?.c || 0);

    const tx = db.transaction(() => {
      db.prepare('DELETE FROM leave_attachments').run();
      db.prepare('DELETE FROM approval_logs').run();
      db.prepare('DELETE FROM leave_requests').run();
      db.prepare('DELETE FROM notification_logs').run();
      db.prepare('DELETE FROM sheets_sync_queue').run();
      db.prepare('UPDATE work_settings SET sheets_last_synced_at = NULL WHERE id = 1').run();

      if (resetQuotasToDefault) {
        const defaultAnnualHours = settings.defaultAnnualDays * settings.hoursPerDay;
        const defaultPersonalHours = settings.defaultPersonalDays * settings.hoursPerDay;
        const defaultSickHours = settings.defaultSickDays * settings.hoursPerDay;
        db.prepare(
          `UPDATE employees
           SET annual_quota_hours = ?, personal_quota_hours = ?, sick_quota_hours = ?`
        ).run(defaultAnnualHours, defaultPersonalHours, defaultSickHours);
      }
    });

    tx();
    enqueueSheetsSync('YEAR_END_RESET', {
      deletedRequestsCount,
      resetQuotasToDefault,
      actorId: req.currentUser!.id,
    });

    res.json({
      ok: true,
      deletedRequestsCount,
      quotasReset: resetQuotasToDefault,
    });
  }
);

app.post(
  '/api/admin/holidays',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const date = String(req.body?.date || '').trim();
    const name = String(req.body?.name || '').trim();
    if (!date || !name) {
      res.status(400).json({ error: 'กรุณาระบุวันที่และชื่อวันหยุด' });
      return;
    }
    const id = `HOL-${Date.now()}`;
    db.prepare(
      `INSERT INTO holidays (id, date, name) VALUES (?, ?, ?)
       ON CONFLICT(date) DO UPDATE SET name = excluded.name`
    ).run(id, date, name);
    res.json({ holidays: getHolidays() });
  }
);

app.post(
  '/api/admin/holidays/bulk',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    const upsertStmt = db.prepare(
      `INSERT INTO holidays (id, date, name) VALUES (?, ?, ?)
       ON CONFLICT(date) DO UPDATE SET name = excluded.name`
    );
    let imported = 0;
    const baseTs = Date.now();
    const tx = db.transaction(() => {
      items.forEach((item: any, idx: number) => {
        const date = String(item?.date || '').trim();
        const name = String(item?.name || '').trim();
        if (!dateRegex.test(date) || !name) return;
        upsertStmt.run(`HOL-${baseTs}-${idx}`, date, name);
        imported += 1;
      });
    });
    tx();
    res.json({ imported, holidays: getHolidays() });
  }
);

app.delete(
  '/api/admin/holidays/:id',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    db.prepare('DELETE FROM holidays WHERE id = ?').run(req.params.id);
    res.json({ holidays: getHolidays() });
  }
);



app.get(
  '/api/admin/reports',
  requireAuth,
  requireRoles('admin', 'hr', 'approver'),
  (_req: AuthenticatedRequest, res: Response) => {
    const byDept = db
      .prepare(
        `SELECT e.department,
                COUNT(DISTINCT e.id) as headcount,
                COALESCE(SUM(CASE WHEN lr.status = 'approved' AND lr.leave_type = 'annual' THEN lr.total_hours ELSE 0 END), 0) as annual_hours,
                COALESCE(SUM(CASE WHEN lr.status = 'approved' AND lr.leave_type = 'personal' THEN lr.total_hours ELSE 0 END), 0) as personal_hours,
                COALESCE(SUM(CASE WHEN lr.status = 'approved' AND lr.leave_type = 'sick' THEN lr.total_hours ELSE 0 END), 0) as sick_hours,
                COALESCE(SUM(CASE WHEN lr.status = 'pending' THEN 1 ELSE 0 END), 0) as pending_requests
         FROM employees e
         LEFT JOIN leave_requests lr ON lr.employee_id = e.id
         WHERE e.active = 1
         GROUP BY e.department
         ORDER BY headcount DESC`
      )
      .all() as any[];

    const summary = db
      .prepare(
        `SELECT
           SUM(CASE WHEN lr.status = 'pending' THEN 1 ELSE 0 END) as pendingCount,
           SUM(CASE WHEN lr.status = 'approved' THEN 1 ELSE 0 END) as approvedCount,
           SUM(CASE WHEN lr.status = 'rejected' THEN 1 ELSE 0 END) as rejectedCount,
           COALESCE(SUM(CASE WHEN lr.status = 'approved' THEN lr.total_hours ELSE 0 END), 0) as totalApprovedHours
         FROM leave_requests lr
         JOIN employees e ON e.id = lr.employee_id
         WHERE e.active = 1`
      )
      .get() as any;

    res.json({ byDept, summary });
  }
);

// ---------- HR OVERVIEW & PENDING FOLLOW-UP ROUTES ----------

app.get(
  '/api/hr/overview',
  requireAuth,
  requireRoles('hr', 'admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const rawEmpType = String(req.query.employmentType || 'all').trim();
    const employmentTypeFilter: 'all' | EmploymentType =
      rawEmpType === 'daily' || rawEmpType === 'monthly' ? rawEmpType : 'all';
    const rawDateFrom = String(req.query.dateFrom || '').trim();
    const rawDateTo = String(req.query.dateTo || '').trim();
    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    const dateFrom = dateRegex.test(rawDateFrom) ? rawDateFrom : '';
    const dateTo = dateRegex.test(rawDateTo) ? rawDateTo : '';
    const hasDateFilter = Boolean(dateFrom || dateTo);

    const settings = getWorkSettings();
    const holidays = getHolidays();

    const computePeriodHours = (startIso: string, endIso: string, fullHours: number): number => {
      if (!hasDateFilter) return fullHours;
      const clampedStart = dateFrom && startIso < `${dateFrom}T00:00` ? `${dateFrom}T${settings.workStart}` : startIso;
      const clampedEnd = dateTo && endIso > `${dateTo}T23:59` ? `${dateTo}T${settings.workEnd}` : endIso;
      if (clampedEnd <= clampedStart) return 0;
      const resCalc = calculateLeaveDuration(clampedStart, clampedEnd, settings, holidays);
      return resCalc.valid ? resCalc.totalHours : 0;
    };

    const empFilterSql =
      employmentTypeFilter !== 'all' ? 'AND e.employment_type = ?' : '';
    const empFilterParams = employmentTypeFilter !== 'all' ? [employmentTypeFilter] : [];

    const rows = db
      .prepare(
        `SELECT lr.*, e.full_name as employee_name, e.position as employee_position,
                e.department as employee_department, e.employment_type as employee_employment_type
         FROM leave_requests lr
         JOIN employees e ON e.id = lr.employee_id
         WHERE e.active = 1 ${empFilterSql}
         ORDER BY lr.created_at DESC`
      )
      .all(...empFilterParams) as any[];

    const allRequests = getLeaveRequestWithLogs(rows);
    const nowMs = Date.now();

    const approverMap = new Map<
      string,
      {
        approverId: string;
        approverName: string;
        approverPosition: string;
        approverEmail: string;
        pendingCount: number;
        totalPendingHours: number;
        oldestCreatedAt: string;
        requestIds: string[];
      }
    >();

    const periodApprovedByEmp = new Map<
      string,
      { annualHours: number; personalHours: number; sickHours: number; totalHours: number }
    >();

    const enrichedRequests: Array<any> = [];
    for (const r of allRequests) {
      const periodHours = computePeriodHours(r.startDatetime, r.endDatetime, r.totalHours);
      if (hasDateFilter && periodHours <= 0) {
        continue;
      }

      if (r.status === 'approved') {
        const cur = periodApprovedByEmp.get(r.employeeId) || {
          annualHours: 0,
          personalHours: 0,
          sickHours: 0,
          totalHours: 0,
        };
        if (r.leaveType === 'annual') cur.annualHours += periodHours;
        if (r.leaveType === 'personal') cur.personalHours += periodHours;
        if (r.leaveType === 'sick') cur.sickHours += periodHours;
        cur.totalHours += periodHours;
        periodApprovedByEmp.set(r.employeeId, cur);
      }

      const currentApprover =
        r.status === 'pending'
          ? r.chainSnapshot.find((s) => s.stepOrder === r.currentStep) || null
          : null;

      const elapsedHours = Math.max(
        0,
        Math.round((nowMs - new Date(r.createdAt).getTime()) / (1000 * 60 * 60))
      );

      if (r.status === 'pending' && currentApprover) {
        const existing = approverMap.get(currentApprover.approverId);
        if (!existing) {
          approverMap.set(currentApprover.approverId, {
            approverId: currentApprover.approverId,
            approverName: currentApprover.approverName,
            approverPosition: currentApprover.approverPosition,
            approverEmail: currentApprover.approverEmail,
            pendingCount: 1,
            totalPendingHours: periodHours,
            oldestCreatedAt: r.createdAt,
            requestIds: [r.id],
          });
        } else {
          existing.pendingCount += 1;
          existing.totalPendingHours = Math.round((existing.totalPendingHours + periodHours) * 100) / 100;
          if (r.createdAt < existing.oldestCreatedAt) {
            existing.oldestCreatedAt = r.createdAt;
          }
          existing.requestIds.push(r.id);
        }
      }

      const actionLogs = (r.logs || []).filter(
        (l: any) => l.action === 'approved' || l.action === 'rejected'
      );
      const latestActionLog = actionLogs.length > 0 ? actionLogs[actionLogs.length - 1] : null;
      const primaryApprover = currentApprover || r.chainSnapshot[0] || null;

      enrichedRequests.push({
        ...r,
        periodHours: Math.round(periodHours * 100) / 100,
        currentApproverId: currentApprover?.approverId || null,
        currentApproverName: currentApprover?.approverName || null,
        currentApproverPosition: currentApprover?.approverPosition || null,
        currentApproverEmail: currentApprover?.approverEmail || null,
        primaryApproverId: primaryApprover?.approverId || null,
        primaryApproverName: primaryApprover?.approverName || null,
        latestActionAt: latestActionLog?.actedAt || null,
        latestActionComment: latestActionLog?.comment || '',
        pendingElapsedHours: r.status === 'pending' ? elapsedHours : 0,
      });
    }

    const empRows = db
      .prepare(
        employmentTypeFilter !== 'all'
          ? 'SELECT * FROM employees WHERE active = 1 AND employment_type = ? ORDER BY id ASC'
          : 'SELECT * FROM employees WHERE active = 1 ORDER BY id ASC'
      )
      .all(...empFilterParams) as any[];

    const round2 = (v: number) => Math.round(v * 100) / 100;

    const employeeSummaries = empRows.map((emp) => {
      const p = periodApprovedByEmp.get(emp.id) || {
        annualHours: 0,
        personalHours: 0,
        sickHours: 0,
        totalHours: 0,
      };
      return {
        employee: mapEmployeeRow(emp),
        balances: getEmployeeBalances(emp.id),
        periodApproved: {
          annualHours: round2(p.annualHours),
          personalHours: round2(p.personalHours),
          sickHours: round2(p.sickHours),
          totalHours: round2(p.totalHours),
        },
      };
    });

    const personalBalMap = new Map<string, ReturnType<typeof getEmployeeBalances>[number]>();
    let overQuotaEmployeeCount = 0;
    let totalPersonalOverQuotaHours = 0;
    for (const s of employeeSummaries) {
      const per = s.balances.find((b) => b.type === 'personal');
      if (per) {
        personalBalMap.set(s.employee.id, per);
        if (per.overQuotaHours > 0 || per.remainingHours < 0) {
          overQuotaEmployeeCount += 1;
          totalPersonalOverQuotaHours += per.usedOverQuotaHours;
        }
      }
    }

    const enrichedRequestsWithBalance = enrichedRequests.map((r) =>
      r.leaveType === 'personal'
        ? { ...r, requesterPersonalBalance: personalBalMap.get(r.employeeId) || null }
        : r
    );

    const pendingCount = enrichedRequestsWithBalance.filter((r) => r.status === 'pending').length;
    const approvedCount = enrichedRequestsWithBalance.filter((r) => r.status === 'approved').length;
    const rejectedCount = enrichedRequestsWithBalance.filter((r) => r.status === 'rejected').length;
    const totalApprovedHours = enrichedRequestsWithBalance
      .filter((r) => r.status === 'approved')
      .reduce((acc, r) => acc + r.periodHours, 0);

    const countsRow = db
      .prepare(
        `SELECT
           SUM(CASE WHEN employment_type != 'daily' THEN 1 ELSE 0 END) as monthlyCount,
           SUM(CASE WHEN employment_type = 'daily' THEN 1 ELSE 0 END) as dailyCount
         FROM employees WHERE active = 1`
      )
      .get() as { monthlyCount: number; dailyCount: number };

    const allApproversMap = new Map<string, { id: string; name: string; pendingCount: number }>();
    for (const r of enrichedRequestsWithBalance) {
      const aid = r.primaryApproverId;
      const aname = r.primaryApproverName;
      if (aid && aname) {
        const cur = allApproversMap.get(aid) || { id: aid, name: aname, pendingCount: 0 };
        if (r.status === 'pending' && r.currentApproverId === aid) {
          cur.pendingCount += 1;
        }
        allApproversMap.set(aid, cur);
      }
      for (const l of r.logs || []) {
        if ((l.action === 'approved' || l.action === 'rejected') && l.approverId && l.approverName) {
          if (!allApproversMap.has(l.approverId)) {
            allApproversMap.set(l.approverId, {
              id: l.approverId,
              name: l.approverName,
              pendingCount: 0,
            });
          }
        }
      }
    }

    const hrDepartments = normalizeDepartmentCodes(
      employeeSummaries.map((s) => s.employee.department)
    );

    res.json({
      period: {
        employmentType: employmentTypeFilter,
        dateFrom: dateFrom || null,
        dateTo: dateTo || null,
        hasDateFilter,
      },
      summary: {
        totalEmployees: empRows.length,
        monthlyCount: Number(countsRow?.monthlyCount || 0),
        dailyCount: Number(countsRow?.dailyCount || 0),
        pendingCount,
        approvedCount,
        rejectedCount,
        totalApprovedHours: round2(totalApprovedHours),
        overQuotaEmployeeCount,
        totalPersonalOverQuotaHours: round2(totalPersonalOverQuotaHours),
      },
      departments: hrDepartments,
      approvers: Array.from(allApproversMap.values()).sort((a, b) =>
        a.name.localeCompare(b.name, 'th')
      ),
      pendingByApprover: Array.from(approverMap.values()).sort(
        (a, b) => b.pendingCount - a.pendingCount
      ),
      requests: enrichedRequestsWithBalance,
      employeeSummaries,
    });
  }
);



// ---------- GOOGLE SHEETS WORKSPACE ROUTES ----------

app.get('/api/sheets/status', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  const settings = getWorkSettings();
  res.json({
    spreadsheetId: settings.sheetsSpreadsheetId,
    spreadsheetTitle: settings.sheetsSpreadsheetTitle,
    autoSync: settings.sheetsAutoSync,
    syncStatus: getSyncQueueStatus(),
  });
});

app.post(
  '/api/sheets/create',
  requireAuth,
  requireRoles('admin'),
  async (req: AuthenticatedRequest, res: Response) => {
    const authHeader = req.header('Authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'กรุณาเชื่อมต่อ Google Account ก่อนสร้าง Google Sheet' });
      return;
    }

    const settings = getWorkSettings();
    const title = String(req.body?.title || `${settings.companyName} — Leave Sync`).trim();
    const created = await createGoogleSpreadsheet(token, title);
    if (!created.ok || !created.spreadsheetId) {
      res.status(400).json({ error: created.error || 'ไม่สามารถสร้าง Spreadsheet ได้' });
      return;
    }

    const syncRes = await syncDataToGoogleSheets(token, created.spreadsheetId);
    res.json({
      spreadsheetId: created.spreadsheetId,
      spreadsheetUrl: created.spreadsheetUrl,
      title: created.title,
      sync: syncRes,
      syncStatus: getSyncQueueStatus(),
    });
  }
);

app.post('/api/sheets/sync', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const authHeader = req.header('Authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'กรุณาเชื่อมต่อ Google Account เพื่อซิงค์ข้อมูล' });
    return;
  }

  const settings = getWorkSettings();
  const spreadsheetId = String(req.body?.spreadsheetId || settings.sheetsSpreadsheetId || '').trim();
  if (!spreadsheetId) {
    res.status(400).json({ error: 'ยังไม่ได้ระบุ Google Spreadsheet ID' });
    return;
  }

  const result = await syncDataToGoogleSheets(token, spreadsheetId);
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'ซิงค์ไม่สำเร็จ' });
    return;
  }

  res.json({
    ...result,
    settings: getWorkSettings(),
    syncStatus: getSyncQueueStatus(),
  });
});

// ---------- VITE / STATIC SERVER ----------

async function startServer() {
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vitePromise: Promise<ViteDevServer> = createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });

    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`WorkLeave Enterprise running at http://localhost:${PORT}`);
  });
}

startServer();
