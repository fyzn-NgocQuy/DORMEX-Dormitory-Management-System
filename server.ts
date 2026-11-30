import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { createSeedDatabase, loadDatabase, saveDatabase } from './src/server/store';
import {
  applyRegistrationApproval,
  applyStudentTransferOrCheckout,
  canStudentRegisterBed,
  computeInvoiceTotal,
  computeSystemStats,
  generateNextDormCode,
  issueDormCodeToStudent,
  sanitizeUser,
  validateLoginFields,
  validateRegisterFields,
} from './src/utils/dormLogic';
import type {
  BedStatus,
  BuildingCode,
  ModerationStatus,
  RepairCategory,
  RepairStatus,
  Room,
  RoomType,
  UserAccount,
  UserRole,
} from './src/types/dorm';

const PORT = Number(process.env.PORT) || 3000;

interface SessionRecord {
  userId: string;
  role: UserRole;
  createdAt: number;
}

const sessions = new Map<string, SessionRecord>();
const otpStore = new Map<string, { code: string; expiresAt: number }>();

function extractToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return null;
}

interface AuthedRequest extends Request {
  currentUser?: UserAccount;
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục.' });
    return;
  }
  const session = sessions.get(token);
  if (!session) {
    res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' });
    return;
  }
  const db = loadDatabase();
  const user = db.users.find((u) => u.id === session.userId);
  if (!user) {
    res.status(401).json({ error: 'Không tìm thấy tài khoản.' });
    return;
  }
  if (user.status === 'locked') {
    res.status(403).json({ error: 'Tài khoản của bạn đã bị khóa bởi Admin.' });
    return;
  }
  req.currentUser = user;
  next();
}

function requireRole(roles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.currentUser || !roles.includes(req.currentUser.role)) {
      res.status(403).json({ error: 'Bạn không có quyền thực hiện thao tác này.' });
      return;
    }
    next();
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // Ensure initial DB exists
  loadDatabase();

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'DORMEX UTC2' });
  });

  // Public portal data
  app.get('/api/public', (_req, res) => {
    const db = loadDatabase();
    const stats = computeSystemStats(db);
    res.json({
      buildings: db.buildings,
      buildingStats: stats.buildingStats,
      summary: {
        totalBeds: stats.totalBeds,
        availableBeds: stats.availableBeds,
        occupiedBeds: stats.occupiedBeds,
        totalRooms: stats.totalRooms,
      },
      news: db.news.filter((n) => n.moderationStatus === 'approved'),
      notices: db.notices.filter((n) => n.moderationStatus === 'approved'),
      events: db.events.filter((e) => e.moderationStatus === 'approved'),
      forumPosts: db.forumPosts.filter((p) => p.moderationStatus === 'approved'),
    });
  });

  // Auth: Send OTP
  app.post('/api/auth/send-otp', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) {
      res.status(400).json({ error: 'Vui lòng nhập email để nhận mã OTP.' });
      return;
    }
    const code = String(Math.floor(100000 + Math.random() * 900000));
    otpStore.set(email, { code, expiresAt: Date.now() + 10 * 60 * 1000 });
    res.json({
      message: `Mã OTP xác thực đã được gửi tới ${email}.`,
      demoOtpPreview: code,
    });
  });

  // Auth: Register (Student or Staff)
  app.post('/api/auth/register', (req, res) => {
    const {
      role = 'student',
      fullName = '',
      classOrDepartment = '',
      email = '',
      cccd = '',
      code = '',
      otp = '',
      password = '',
      confirmPassword = '',
      phone = '',
      gender = 'Nam',
      hometown = '',
    } = req.body || {};

    if (role !== 'student' && role !== 'staff') {
      res.status(400).json({ error: 'Chỉ hỗ trợ đăng ký tài khoản Sinh viên hoặc Nhân viên quản lý.' });
      return;
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const otpEntry = otpStore.get(normalizedEmail);
    const errors = validateRegisterFields({
      role,
      fullName: String(fullName),
      classOrDepartment: String(classOrDepartment),
      email: normalizedEmail,
      cccd: String(cccd),
      code: String(code),
      otp: String(otp),
      expectedOtp: otpEntry?.code,
      password: String(password),
      confirmPassword: String(confirmPassword),
    });

    if (!otpEntry) {
      errors.otp = 'Vui lòng bấm "Gửi OTP" trước khi hoàn tất đăng ký.';
    } else if (Date.now() > otpEntry.expiresAt) {
      errors.otp = 'Mã OTP đã hết hạn. Vui lòng gửi lại.';
    }

    if (Object.keys(errors).length > 0) {
      res.status(400).json({ error: Object.values(errors)[0], errors });
      return;
    }

    const db = loadDatabase();
    if (db.users.some((u) => u.email.toLowerCase() === normalizedEmail)) {
      res.status(409).json({ error: 'Email này đã được đăng ký trong hệ thống.' });
      return;
    }
    if (role === 'staff' && db.users.some((u) => u.cccd === String(cccd).trim())) {
      res.status(409).json({ error: 'Số CCCD này đã tồn tại trong hệ thống.' });
      return;
    }

    const newUser: UserAccount = {
      id: `${role}-${Date.now()}`,
      role,
      fullName: String(fullName).trim(),
      email: normalizedEmail,
      password: String(password),
      cccd: String(cccd).trim() || undefined,
      studentCode: undefined,
      staffCode: role === 'staff' ? String(code).trim() : undefined,
      className: role === 'student' ? String(classOrDepartment).trim() : undefined,
      department: role === 'staff' ? String(classOrDepartment).trim() : undefined,
      phone: String(phone).trim() || '0900000000',
      gender: gender === 'Nữ' ? 'Nữ' : 'Nam',
      hometown: String(hometown).trim() || 'TP. Hồ Chí Minh',
      status: 'active',
      createdAt: new Date().toISOString(),
    };

    db.users.push(newUser);
    saveDatabase(db);
    otpStore.delete(normalizedEmail);

    const token = `tok_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    sessions.set(token, { userId: newUser.id, role: newUser.role, createdAt: Date.now() });

    res.status(201).json({
      token,
      user: sanitizeUser(newUser),
    });
  });

  // Auth: Login
  app.post('/api/auth/login', (req, res) => {
    const role = (req.body?.role || 'student') as UserRole;
    const identifier = String(req.body?.identifier || '').trim();
    const password = String(req.body?.password || '');

    const errors = validateLoginFields({ role, identifier, password });
    if (Object.keys(errors).length > 0) {
      res.status(400).json({ error: Object.values(errors)[0], errors });
      return;
    }

    const db = loadDatabase();
    const normalizedId = identifier.toLowerCase();
    const user = db.users.find(
      (u) =>
        u.role === role &&
        (u.email.toLowerCase() === normalizedId ||
          (u.cccd && u.cccd === identifier) ||
          (u.staffCode && u.staffCode.toLowerCase() === normalizedId))
    );

    if (!user || user.password !== password) {
      res.status(401).json({ error: 'Thông tin đăng nhập hoặc mật khẩu không chính xác.' });
      return;
    }
    if (user.status === 'locked') {
      res.status(403).json({ error: 'Tài khoản này đang bị khóa. Vui lòng liên hệ Admin.' });
      return;
    }

    const token = `tok_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    sessions.set(token, { userId: user.id, role: user.role, createdAt: Date.now() });

    res.json({
      token,
      user: sanitizeUser(user),
    });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: sanitizeUser(req.currentUser!) });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = extractToken(req);
    if (token) sessions.delete(token);
    res.json({ ok: true });
  });

  // Update own profile
  app.put('/api/users/me', requireAuth, (req: AuthedRequest, res) => {
    const db = loadDatabase();
    const user = db.users.find((u) => u.id === req.currentUser!.id);
    if (!user) {
      res.status(404).json({ error: 'Không tìm thấy người dùng.' });
      return;
    }

    const { fullName, phone, className, department, hometown, cccd, gender } = req.body || {};
    if (typeof fullName === 'string' && fullName.trim().length >= 2) {
      user.fullName = fullName.trim();
    }
    if (typeof phone === 'string' && phone.trim()) user.phone = phone.trim();
    if (typeof hometown === 'string' && hometown.trim()) user.hometown = hometown.trim();
    if (typeof cccd === 'string' && cccd.trim()) user.cccd = cccd.trim();
    if (gender === 'Nam' || gender === 'Nữ') user.gender = gender;
    if (user.role === 'student' && typeof className === 'string' && className.trim()) {
      user.className = className.trim();
    }
    if (user.role === 'staff' && typeof department === 'string' && department.trim()) {
      user.department = department.trim();
    }

    // Also update occupant name on current bed if occupied
    if (user.currentRoomId && user.currentBedId) {
      const room = db.rooms.find((r) => r.id === user.currentRoomId);
      const bed = room?.beds.find((b) => b.id === user.currentBedId);
      if (bed) {
        bed.occupantName = user.fullName;
      }
    }

    saveDatabase(db);
    res.json({ user: sanitizeUser(user) });
  });

  // Rooms & Beds
  app.get('/api/rooms', requireAuth, (_req, res) => {
    const db = loadDatabase();
    res.json({ buildings: db.buildings, rooms: db.rooms });
  });

  // Student submits room registration
  app.post('/api/registrations', requireAuth, requireRole(['student']), (req: AuthedRequest, res) => {
    const { roomId, bedId, semester = 'HK2 2026 - 2027', note = '' } = req.body || {};
    const db = loadDatabase();
    const student = db.users.find((u) => u.id === req.currentUser!.id);
    if (!student) {
      res.status(404).json({ error: 'Không tìm thấy sinh viên.' });
      return;
    }

    const room = db.rooms.find((r) => r.id === roomId);
    const bed = room?.beds.find((b) => b.id === bedId);
    if (!room || !bed) {
      res.status(404).json({ error: 'Phòng hoặc giường không tồn tại.' });
      return;
    }

    const check = canStudentRegisterBed({
      student,
      room,
      bed,
      existingRegistrations: db.registrations,
    });
    if (check.ok === false) {
      res.status(400).json({ error: check.error });
      return;
    }

    const reg = {
      id: `REG-${Date.now()}`,
      studentId: student.id,
      studentName: student.fullName,
      studentCode: student.studentCode!,
      studentEmail: student.email,
      className: student.className || 'UTC2',
      gender: student.gender,
      roomId: room.id,
      roomNumber: room.roomNumber,
      buildingCode: room.buildingCode,
      bedId: bed.id,
      bedLabel: bed.label,
      semester: String(semester),
      note: String(note).trim(),
      status: 'pending' as const,
      createdAt: new Date().toISOString(),
    };

    db.registrations.unshift(reg);
    saveDatabase(db);
    res.status(201).json({ registration: reg });
  });

  app.get('/api/registrations', requireAuth, (req: AuthedRequest, res) => {
    const db = loadDatabase();
    if (req.currentUser!.role === 'student') {
      res.json({
        registrations: db.registrations.filter((r) => r.studentId === req.currentUser!.id),
      });
      return;
    }
    res.json({ registrations: db.registrations });
  });

  app.post('/api/registrations/:id/cancel', requireAuth, requireRole(['student']), (req: AuthedRequest, res) => {
    const db = loadDatabase();
    const reg = db.registrations.find(
      (r) => r.id === req.params.id && r.studentId === req.currentUser!.id
    );
    if (!reg) {
      res.status(404).json({ error: 'Không tìm thấy đơn đăng ký.' });
      return;
    }
    if (reg.status !== 'pending') {
      res.status(400).json({ error: 'Chỉ có thể hủy đơn đang ở trạng thái chờ duyệt.' });
      return;
    }
    reg.status = 'cancelled';
    saveDatabase(db);
    res.json({ registration: reg });
  });

  // Staff processes registration
  app.post(
    '/api/registrations/:id/process',
    requireAuth,
    requireRole(['staff', 'admin']),
    (req: AuthedRequest, res) => {
      const { decision, rejectReason } = req.body || {};
      if (decision !== 'approved' && decision !== 'rejected') {
        res.status(400).json({ error: 'Quyết định không hợp lệ.' });
        return;
      }

      const db = loadDatabase();
      const result = applyRegistrationApproval({
        db,
        registrationId: req.params.id,
        decision,
        staffName: req.currentUser!.fullName,
        rejectReason,
        nowIso: new Date().toISOString(),
      });

      if (result.ok === false) {
        res.status(400).json({ error: result.error });
        return;
      }
      saveDatabase(db);
      res.json({
        registration: result.registration,
        generatedInvoice: result.generatedInvoice,
      });
    }
  );

  // Staff executes room transfer or checkout
  app.get('/api/transfers', requireAuth, requireRole(['staff', 'admin']), (_req, res) => {
    const db = loadDatabase();
    res.json({ transfers: db.transfers });
  });

  app.post('/api/transfers', requireAuth, requireRole(['staff', 'admin']), (req: AuthedRequest, res) => {
    const { studentId, actionType, targetRoomId, targetBedId, reason = '' } = req.body || {};
    if (actionType !== 'transfer' && actionType !== 'checkout') {
      res.status(400).json({ error: 'Loại thao tác phải là chuyển phòng hoặc trả phòng.' });
      return;
    }
    const db = loadDatabase();
    const result = applyStudentTransferOrCheckout({
      db,
      studentId,
      actionType,
      targetRoomId,
      targetBedId,
      reason: String(reason),
      staffName: req.currentUser!.fullName,
      nowIso: new Date().toISOString(),
    });
    if (result.ok === false) {
      res.status(400).json({ error: result.error });
      return;
    }
    saveDatabase(db);
    res.json({ transfers: db.transfers });
  });

  // Invoices & Payments
  app.get('/api/invoices', requireAuth, (req: AuthedRequest, res) => {
    const db = loadDatabase();
    if (req.currentUser!.role === 'student') {
      res.json({ invoices: db.invoices.filter((i) => i.studentId === req.currentUser!.id) });
      return;
    }
    res.json({ invoices: db.invoices });
  });

  app.post('/api/invoices/:id/pay', requireAuth, (req: AuthedRequest, res) => {
    const db = loadDatabase();
    const inv = db.invoices.find((i) => i.id === req.params.id);
    if (!inv) {
      res.status(404).json({ error: 'Không tìm thấy hóa đơn.' });
      return;
    }
    if (req.currentUser!.role === 'student' && inv.studentId !== req.currentUser!.id) {
      res.status(403).json({ error: 'Bạn không thể thanh toán hóa đơn của sinh viên khác.' });
      return;
    }
    if (inv.status === 'paid') {
      res.status(400).json({ error: 'Hóa đơn này đã được thanh toán.' });
      return;
    }

    inv.status = 'paid';
    inv.paidAt = new Date().toISOString();
    inv.paymentMethod = String(req.body?.paymentMethod || 'Chuyển khoản VietQR');
    saveDatabase(db);
    res.json({ invoice: inv });
  });

  app.post('/api/invoices', requireAuth, requireRole(['staff', 'admin']), (req: AuthedRequest, res) => {
    const {
      studentId,
      title,
      period,
      roomFee = 0,
      electricityFee = 0,
      waterFee = 0,
      serviceFee = 30000,
      dueDate = '2026-12-20',
    } = req.body || {};
    const db = loadDatabase();
    const student = db.users.find((u) => u.id === studentId && u.role === 'student');
    if (!student || !student.currentRoomId) {
      res.status(400).json({ error: 'Sinh viên chưa có phòng nội trú để lập hóa đơn.' });
      return;
    }
    const room = db.rooms.find((r) => r.id === student.currentRoomId);
    if (!room) {
      res.status(404).json({ error: 'Không tìm thấy phòng.' });
      return;
    }
    const inv = {
      id: `INV-${Date.now()}`,
      studentId: student.id,
      studentName: student.fullName,
      roomId: room.id,
      roomNumber: room.roomNumber,
      buildingCode: room.buildingCode,
      title: String(title || `Hóa đơn tháng ${period || '12/2026'}`),
      period: String(period || '12/2026'),
      roomFee: Number(roomFee),
      electricityFee: Number(electricityFee),
      waterFee: Number(waterFee),
      serviceFee: Number(serviceFee),
      totalAmount: computeInvoiceTotal({
        roomFee: Number(roomFee),
        electricityFee: Number(electricityFee),
        waterFee: Number(waterFee),
        serviceFee: Number(serviceFee),
      }),
      status: 'unpaid' as const,
      dueDate: String(dueDate),
    };
    db.invoices.unshift(inv);
    saveDatabase(db);
    res.status(201).json({ invoice: inv });
  });

  // Repairs
  app.get('/api/repairs', requireAuth, (req: AuthedRequest, res) => {
    const db = loadDatabase();
    if (req.currentUser!.role === 'student') {
      res.json({ repairs: db.repairs.filter((r) => r.reporterId === req.currentUser!.id) });
      return;
    }
    res.json({ repairs: db.repairs });
  });

  app.post('/api/repairs', requireAuth, (req: AuthedRequest, res) => {
    if (req.currentUser!.role === 'student' && !req.currentUser!.studentCode?.trim()) {
      res.status(403).json({
        error:
          'Tài khoản chưa được cấp Mã số nội trú. Vui lòng liên hệ Nhân viên quản lý hoặc Admin để được cấp mã trước khi gửi báo cáo sự cố.',
      });
      return;
    }
    const { category, title, description, priority = 'Bình thường', roomId } = req.body || {};
    if (!String(title || '').trim() || !String(description || '').trim()) {
      res.status(400).json({ error: 'Vui lòng nhập tiêu đề và mô tả sự cố hư hỏng.' });
      return;
    }

    const db = loadDatabase();
    const targetRoomId = roomId || req.currentUser!.currentRoomId;
    const room = db.rooms.find((r) => r.id === targetRoomId);
    if (!room) {
      res.status(400).json({ error: 'Vui lòng chọn phòng gặp sự cố.' });
      return;
    }

    const repair = {
      id: `REP-${Date.now()}`,
      reporterId: req.currentUser!.id,
      reporterName: req.currentUser!.fullName,
      roomId: room.id,
      roomNumber: room.roomNumber,
      buildingCode: room.buildingCode,
      category: (category || 'Nội thất / Giường') as RepairCategory,
      title: String(title).trim(),
      description: String(description).trim(),
      priority: (priority === 'Khẩn cấp' ? 'Khẩn cấp' : 'Bình thường') as 'Bình thường' | 'Khẩn cấp',
      status: 'pending' as const,
      createdAt: new Date().toISOString(),
    };
    db.repairs.unshift(repair);
    saveDatabase(db);
    res.status(201).json({ repair });
  });

  app.patch('/api/repairs/:id', requireAuth, requireRole(['staff', 'admin']), (req: AuthedRequest, res) => {
    const { status, assignedTo, resolutionNote } = req.body || {};
    const db = loadDatabase();
    const repair = db.repairs.find((r) => r.id === req.params.id);
    if (!repair) {
      res.status(404).json({ error: 'Không tìm thấy báo cáo sửa chữa.' });
      return;
    }
    if (status === 'pending' || status === 'in_progress' || status === 'completed') {
      repair.status = status as RepairStatus;
    }
    if (typeof assignedTo === 'string') repair.assignedTo = assignedTo.trim();
    if (typeof resolutionNote === 'string') repair.resolutionNote = resolutionNote.trim();
    repair.updatedAt = new Date().toISOString();
    saveDatabase(db);
    res.json({ repair });
  });

  // Notices & Content
  app.get('/api/notices', requireAuth, (req: AuthedRequest, res) => {
    const db = loadDatabase();
    if (req.currentUser!.role === 'student') {
      res.json({ notices: db.notices.filter((n) => n.moderationStatus === 'approved') });
      return;
    }
    res.json({ notices: db.notices });
  });

  app.post('/api/notices', requireAuth, requireRole(['staff', 'admin']), (req: AuthedRequest, res) => {
    const { title, content, category = 'Thông báo', deadline = '' } = req.body || {};
    if (!String(title || '').trim() || !String(content || '').trim()) {
      res.status(400).json({ error: 'Vui lòng nhập đầy đủ tiêu đề và nội dung thông báo.' });
      return;
    }
    const db = loadDatabase();
    const notice = {
      id: `NOT-${Date.now()}`,
      title: String(title).trim(),
      content: String(content).trim(),
      category: (category === 'Khẩn cấp' || category === 'Quy định' ? category : 'Thông báo') as
        | 'Khẩn cấp'
        | 'Quy định'
        | 'Thông báo',
      authorId: req.currentUser!.id,
      authorName: req.currentUser!.fullName,
      authorRole: req.currentUser!.role,
      // Staff notices wait for Admin moderation unless posted directly by Admin
      moderationStatus: (req.currentUser!.role === 'admin' ? 'approved' : 'pending') as ModerationStatus,
      deadline: String(deadline).trim() || undefined,
      createdAt: new Date().toISOString(),
    };
    db.notices.unshift(notice);
    saveDatabase(db);
    res.status(201).json({ notice });
  });

  app.post('/api/forum', requireAuth, (req: AuthedRequest, res) => {
    if (req.currentUser!.role === 'student' && !req.currentUser!.studentCode?.trim()) {
      res.status(403).json({
        error:
          'Tài khoản chưa được cấp Mã số nội trú. Vui lòng liên hệ Nhân viên quản lý hoặc Admin để được cấp mã trước khi tương tác trong diễn đàn.',
      });
      return;
    }
    const { title, content } = req.body || {};
    if (!String(title || '').trim() || !String(content || '').trim()) {
      res.status(400).json({ error: 'Vui lòng nhập tiêu đề và nội dung bài viết.' });
      return;
    }
    const db = loadDatabase();
    const post = {
      id: `FRM-${Date.now()}`,
      authorId: req.currentUser!.id,
      authorName: req.currentUser!.fullName,
      authorClass: req.currentUser!.className || req.currentUser!.department || 'UTC2',
      title: String(title).trim(),
      content: String(content).trim(),
      createdAt: 'Vừa xong',
      moderationStatus: (req.currentUser!.role === 'admin' ? 'approved' : 'pending') as ModerationStatus,
      repliesCount: 0,
    };
    db.forumPosts.unshift(post);
    saveDatabase(db);
    res.status(201).json({ post });
  });

  // Staff & Admin: Dorm Code Issuance Module
  app.post('/api/dorm-codes/issue', requireAuth, requireRole(['staff', 'admin']), (req: AuthedRequest, res) => {
    const { studentId, mode = 'auto', customCode } = req.body || {};
    const db = loadDatabase();
    const result = issueDormCodeToStudent({
      db,
      studentId: String(studentId || ''),
      issuerName: req.currentUser!.fullName,
      mode: mode === 'manual' ? 'manual' : 'auto',
      customCode: typeof customCode === 'string' ? customCode : undefined,
      nowIso: new Date().toISOString(),
    });
    if (result.ok === false) {
      res.status(400).json({ error: result.error });
      return;
    }
    saveDatabase(db);
    res.json({ student: sanitizeUser(result.student), issuedCode: result.issuedCode });
  });

  app.post(
    '/api/dorm-codes/issue-batch',
    requireAuth,
    requireRole(['staff', 'admin']),
    (req: AuthedRequest, res) => {
      const db = loadDatabase();
      const unissued = db.users.filter((u) => u.role === 'student' && !u.studentCode?.trim());
      const nowIso = new Date().toISOString();
      let count = 0;
      for (const stu of unissued) {
        stu.studentCode = generateNextDormCode(db.users);
        stu.dormCodeIssuedBy = req.currentUser!.fullName;
        stu.dormCodeIssuedAt = nowIso;
        count += 1;
      }
      saveDatabase(db);
      res.json({
        issuedCount: count,
        students: db.users.filter((u) => u.role === 'student').map(sanitizeUser),
      });
    }
  );

  // Staff: Manage Students
  app.get('/api/staff/students', requireAuth, requireRole(['staff', 'admin']), (_req, res) => {
    const db = loadDatabase();
    res.json({
      students: db.users.filter((u) => u.role === 'student').map(sanitizeUser),
    });
  });

  app.post('/api/staff/students', requireAuth, requireRole(['staff', 'admin']), (req: AuthedRequest, res) => {
    const {
      fullName,
      email,
      studentCode = '',
      className,
      phone = '',
      gender = 'Nam',
      hometown = 'TP.HCM',
      cccd = '',
    } = req.body || {};
    if (!String(fullName || '').trim() || !String(email || '').trim()) {
      res.status(400).json({ error: 'Vui lòng nhập họ tên và email sinh viên.' });
      return;
    }
    const db = loadDatabase();
    if (db.users.some((u) => u.email.toLowerCase() === String(email).trim().toLowerCase())) {
      res.status(409).json({ error: 'Email sinh viên đã tồn tại.' });
      return;
    }
    const rawCode = String(studentCode || '').trim();
    const newStudent: UserAccount = {
      id: `stu-${Date.now()}`,
      role: 'student',
      fullName: String(fullName).trim(),
      email: String(email).trim().toLowerCase(),
      password: 'Dormex@2026',
      studentCode: rawCode || undefined,
      dormCodeIssuedBy: rawCode ? req.currentUser!.fullName : undefined,
      dormCodeIssuedAt: rawCode ? new Date().toISOString() : undefined,
      className: String(className || 'UTC2').trim(),
      phone: String(phone).trim() || '0900000000',
      gender: gender === 'Nữ' ? 'Nữ' : 'Nam',
      hometown: String(hometown).trim(),
      cccd: String(cccd).trim() || undefined,
      status: 'active',
      createdAt: new Date().toISOString(),
    };
    db.users.push(newStudent);
    saveDatabase(db);
    res.status(201).json({ student: sanitizeUser(newStudent) });
  });

  app.put('/api/staff/students/:id', requireAuth, requireRole(['staff', 'admin']), (req, res) => {
    const db = loadDatabase();
    const stu = db.users.find((u) => u.id === req.params.id && u.role === 'student');
    if (!stu) {
      res.status(404).json({ error: 'Không tìm thấy sinh viên.' });
      return;
    }
    const { fullName, className, phone, hometown, studentCode, gender, cccd } = req.body || {};
    if (typeof fullName === 'string' && fullName.trim()) stu.fullName = fullName.trim();
    if (typeof className === 'string' && className.trim()) stu.className = className.trim();
    if (typeof phone === 'string' && phone.trim()) stu.phone = phone.trim();
    if (typeof hometown === 'string' && hometown.trim()) stu.hometown = hometown.trim();
    if (typeof studentCode === 'string' && studentCode.trim()) stu.studentCode = studentCode.trim();
    if (typeof cccd === 'string') stu.cccd = cccd.trim();
    if (gender === 'Nam' || gender === 'Nữ') stu.gender = gender;

    if (stu.currentRoomId && stu.currentBedId) {
      const room = db.rooms.find((r) => r.id === stu.currentRoomId);
      const bed = room?.beds.find((b) => b.id === stu.currentBedId);
      if (bed) {
        bed.occupantName = stu.fullName;
        bed.occupantCode = stu.studentCode;
      }
    }

    saveDatabase(db);
    res.json({ student: sanitizeUser(stu) });
  });

  // Staff: Manage Rooms & Beds
  app.post('/api/staff/rooms', requireAuth, requireRole(['staff', 'admin']), (req, res) => {
    const {
      buildingCode = 'A',
      roomNumber,
      floor = 1,
      genderType = 'Nam',
      roomType = '4 giường (Máy lạnh)',
      monthlyFee = 650000,
      bedCount = 4,
    } = req.body || {};
    if (!String(roomNumber || '').trim()) {
      res.status(400).json({ error: 'Vui lòng nhập số phòng.' });
      return;
    }
    const db = loadDatabase();
    const id = `${buildingCode}-${String(roomNumber).trim()}`;
    if (db.rooms.some((r) => r.id === id || r.roomNumber === String(roomNumber).trim())) {
      res.status(409).json({ error: 'Mã phòng này đã tồn tại.' });
      return;
    }
    const count = Math.min(8, Math.max(2, Number(bedCount) || 4));
    const beds = Array.from({ length: count }, (_, idx) => ({
      id: `${id}-G${idx + 1}`,
      label: `G${idx + 1}`,
      status: 'available' as BedStatus,
    }));

    const newRoom: Room = {
      id,
      buildingCode: buildingCode as BuildingCode,
      roomNumber: String(roomNumber).trim(),
      floor: Number(floor) || 1,
      genderType: genderType === 'Nữ' ? 'Nữ' : 'Nam',
      roomType: roomType as RoomType,
      monthlyFee: Number(monthlyFee) || 400000,
      beds,
    };
    db.rooms.push(newRoom);
    saveDatabase(db);
    res.status(201).json({ room: newRoom });
  });

  app.put('/api/staff/rooms/:id', requireAuth, requireRole(['staff', 'admin']), (req, res) => {
    const db = loadDatabase();
    const room = db.rooms.find((r) => r.id === req.params.id);
    if (!room) {
      res.status(404).json({ error: 'Không tìm thấy phòng.' });
      return;
    }
    const { monthlyFee, genderType, roomType } = req.body || {};
    if (monthlyFee !== undefined && Number(monthlyFee) > 0) room.monthlyFee = Number(monthlyFee);
    if (genderType === 'Nam' || genderType === 'Nữ') room.genderType = genderType;
    if (typeof roomType === 'string' && roomType.trim()) room.roomType = roomType as RoomType;
    saveDatabase(db);
    res.json({ room });
  });

  app.patch(
    '/api/staff/beds/:roomId/:bedId',
    requireAuth,
    requireRole(['staff', 'admin']),
    (req, res) => {
      const db = loadDatabase();
      const room = db.rooms.find((r) => r.id === req.params.roomId);
      const bed = room?.beds.find((b) => b.id === req.params.bedId);
      if (!room || !bed) {
        res.status(404).json({ error: 'Không tìm thấy giường.' });
        return;
      }
      if (bed.status === 'occupied') {
        res.status(400).json({ error: 'Giường đang có sinh viên ở. Vui lòng chuyển/trả phòng trước.' });
        return;
      }
      const nextStatus = req.body?.status === 'maintenance' ? 'maintenance' : 'available';
      bed.status = nextStatus;
      saveDatabase(db);
      res.json({ room });
    }
  );

  // Admin: Accounts Management
  app.get('/api/admin/accounts', requireAuth, requireRole(['admin']), (_req, res) => {
    const db = loadDatabase();
    res.json({ accounts: db.users.map(sanitizeUser) });
  });

  app.post('/api/admin/accounts', requireAuth, requireRole(['admin']), (req, res) => {
    const {
      role = 'staff',
      fullName,
      email,
      password = 'Dormex@2026',
      cccd = '',
      code = '',
      classOrDepartment = '',
      phone = '0900000000',
      gender = 'Nam',
    } = req.body || {};
    if (!String(fullName || '').trim() || !String(email || '').trim()) {
      res.status(400).json({ error: 'Vui lòng nhập đầy đủ họ tên và email.' });
      return;
    }
    const db = loadDatabase();
    const normalizedEmail = String(email).trim().toLowerCase();
    if (db.users.some((u) => u.email.toLowerCase() === normalizedEmail)) {
      res.status(409).json({ error: 'Email đã tồn tại.' });
      return;
    }
    const rawCode = String(code || '').trim();
    const account: UserAccount = {
      id: `${role}-${Date.now()}`,
      role: role as UserRole,
      fullName: String(fullName).trim(),
      email: normalizedEmail,
      password: String(password),
      cccd: String(cccd).trim() || undefined,
      studentCode: role === 'student' ? rawCode || undefined : undefined,
      dormCodeIssuedBy: role === 'student' && rawCode ? 'Admin' : undefined,
      dormCodeIssuedAt: role === 'student' && rawCode ? new Date().toISOString() : undefined,
      staffCode: role !== 'student' ? rawCode || `NV-${Date.now().toString().slice(-4)}` : undefined,
      className: role === 'student' ? String(classOrDepartment).trim() || 'UTC2' : undefined,
      department: role !== 'student' ? String(classOrDepartment).trim() || 'Quản lý KTX' : undefined,
      phone: String(phone).trim(),
      gender: gender === 'Nữ' ? 'Nữ' : 'Nam',
      hometown: 'TP.HCM',
      status: 'active',
      createdAt: new Date().toISOString(),
    };
    db.users.push(account);
    saveDatabase(db);
    res.status(201).json({ account: sanitizeUser(account) });
  });

  app.patch('/api/admin/accounts/:id', requireAuth, requireRole(['admin']), (req: AuthedRequest, res) => {
    const db = loadDatabase();
    const acc = db.users.find((u) => u.id === req.params.id);
    if (!acc) {
      res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
      return;
    }
    if (acc.id === req.currentUser!.id && req.body?.status === 'locked') {
      res.status(400).json({ error: 'Không thể tự khóa tài khoản Admin đang đăng nhập.' });
      return;
    }
    if (req.body?.status === 'active' || req.body?.status === 'locked') {
      acc.status = req.body.status;
    }
    if (req.body?.role === 'student' || req.body?.role === 'staff' || req.body?.role === 'admin') {
      acc.role = req.body.role;
    }
    if (typeof req.body?.fullName === 'string' && req.body.fullName.trim()) {
      acc.fullName = req.body.fullName.trim();
    }
    saveDatabase(db);
    res.json({ account: sanitizeUser(acc) });
  });

  app.delete('/api/admin/accounts/:id', requireAuth, requireRole(['admin']), (req: AuthedRequest, res) => {
    if (req.params.id === req.currentUser!.id) {
      res.status(400).json({ error: 'Không thể xóa tài khoản đang đăng nhập.' });
      return;
    }
    const db = loadDatabase();
    const idx = db.users.findIndex((u) => u.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
      return;
    }
    const [removed] = db.users.splice(idx, 1);
    if (removed.currentRoomId && removed.currentBedId) {
      const room = db.rooms.find((r) => r.id === removed.currentRoomId);
      const bed = room?.beds.find((b) => b.id === removed.currentBedId);
      if (bed) {
        bed.status = 'available';
        delete bed.occupantUserId;
        delete bed.occupantName;
        delete bed.occupantCode;
      }
    }
    saveDatabase(db);
    res.json({ ok: true });
  });

  // Admin: Content Moderation & Edit / Delete
  app.get('/api/admin/content', requireAuth, requireRole(['admin']), (_req, res) => {
    const db = loadDatabase();
    res.json({
      notices: db.notices,
      news: db.news,
      events: db.events,
      forumPosts: db.forumPosts,
    });
  });

  app.patch('/api/admin/content/:type/:id', requireAuth, requireRole(['admin']), (req, res) => {
    const { type, id } = req.params;
    const { title, content, summary, location, moderationStatus } = req.body || {};
    const db = loadDatabase();

    if (type === 'notice') {
      const item = db.notices.find((n) => n.id === id);
      if (!item) {
        res.status(404).json({ error: 'Không tìm thấy thông báo.' });
        return;
      }
      if (typeof title === 'string' && title.trim()) item.title = title.trim();
      if (typeof content === 'string' && content.trim()) item.content = content.trim();
      if (moderationStatus === 'approved' || moderationStatus === 'rejected' || moderationStatus === 'pending') {
        item.moderationStatus = moderationStatus;
      }
      saveDatabase(db);
      res.json({ item });
      return;
    }

    if (type === 'forum') {
      const item = db.forumPosts.find((p) => p.id === id);
      if (!item) {
        res.status(404).json({ error: 'Không tìm thấy bài viết.' });
        return;
      }
      if (typeof title === 'string' && title.trim()) item.title = title.trim();
      if (typeof content === 'string' && content.trim()) item.content = content.trim();
      if (moderationStatus === 'approved' || moderationStatus === 'rejected' || moderationStatus === 'pending') {
        item.moderationStatus = moderationStatus;
      }
      saveDatabase(db);
      res.json({ item });
      return;
    }

    if (type === 'news') {
      const item = db.news.find((n) => n.id === id);
      if (!item) {
        res.status(404).json({ error: 'Không tìm thấy tin tức.' });
        return;
      }
      if (typeof title === 'string' && title.trim()) item.title = title.trim();
      if (typeof summary === 'string' && summary.trim()) item.summary = summary.trim();
      if (typeof content === 'string' && content.trim()) item.content = content.trim();
      if (moderationStatus === 'approved' || moderationStatus === 'rejected' || moderationStatus === 'pending') {
        item.moderationStatus = moderationStatus;
      }
      saveDatabase(db);
      res.json({ item });
      return;
    }

    if (type === 'event') {
      const item = db.events.find((e) => e.id === id);
      if (!item) {
        res.status(404).json({ error: 'Không tìm thấy sự kiện.' });
        return;
      }
      if (typeof title === 'string' && title.trim()) item.title = title.trim();
      if (typeof location === 'string' && location.trim()) item.location = location.trim();
      if (typeof content === 'string' && content.trim()) item.description = content.trim();
      if (moderationStatus === 'approved' || moderationStatus === 'rejected' || moderationStatus === 'pending') {
        item.moderationStatus = moderationStatus;
      }
      saveDatabase(db);
      res.json({ item });
      return;
    }

    res.status(400).json({ error: 'Loại nội dung không hợp lệ.' });
  });

  app.delete('/api/admin/content/:type/:id', requireAuth, requireRole(['admin']), (req, res) => {
    const { type, id } = req.params;
    const db = loadDatabase();

    if (type === 'notice') {
      db.notices = db.notices.filter((n) => n.id !== id);
    } else if (type === 'forum') {
      db.forumPosts = db.forumPosts.filter((p) => p.id !== id);
    } else if (type === 'news') {
      db.news = db.news.filter((n) => n.id !== id);
    } else if (type === 'event') {
      db.events = db.events.filter((e) => e.id !== id);
    } else {
      res.status(400).json({ error: 'Loại nội dung không hợp lệ.' });
      return;
    }

    saveDatabase(db);
    res.json({ ok: true });
  });

  // Admin: System Statistics & Data Management
  app.get('/api/admin/stats', requireAuth, requireRole(['admin', 'staff']), (_req, res) => {
    const db = loadDatabase();
    res.json({ stats: computeSystemStats(db) });
  });

  app.get('/api/admin/export', requireAuth, requireRole(['admin']), (_req, res) => {
    const db = loadDatabase();
    const safeDb = {
      ...db,
      users: db.users.map(sanitizeUser),
    };
    res.json({ exportedAt: new Date().toISOString(), database: safeDb });
  });

  app.post('/api/admin/reset', requireAuth, requireRole(['admin']), (_req, res) => {
    const seed = createSeedDatabase();
    saveDatabase(seed);
    res.json({ ok: true, stats: computeSystemStats(seed) });
  });

  // Vite middleware in dev, static dist in production
  const distDir = path.resolve(process.cwd(), 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distDir);

  if (isProd) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.get(['/', '/*.html'], async (req, res, next) => {
      try {
        const entryPath = path.resolve(process.cwd(), 'vite-entry.html');
        const template = fs.readFileSync(entryPath, 'utf-8');
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DORMEX UTC2 server running on http://localhost:${PORT}`);
  });
}

startServer();
