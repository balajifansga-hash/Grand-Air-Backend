import { Router, Request, Response } from 'express';
import QRCode from 'qrcode';
import { db } from '../data/db.js';
import { isDatabaseConnected } from '../config/db.js';
import { UnitModel } from '../models/Unit.js';
import { ProductModel } from '../models/Product.js';
import { UnitStatus } from '../types.js';
import { emailService } from '../services/email.js';
import { AuthenticatedRequest, requireAdmin, requireRole, verifyAuthToken } from '../middleware/auth.js';
import { publicApiRateLimiter } from '../middleware/rateLimit.js';
import {
  ClaimCashbackSchema,
  MarkCashbackPaidSchema,
  RegisterWarrantySchema,
  RejectCashbackSchema,
  UpdateUnitStatusSchema,
  extractSerialNumber
} from '../validation/schemas.js';

export const unitsRouter = Router();

const ALLOWED_TRANSITIONS: Record<UnitStatus, UnitStatus[]> = {
  manufactured: ['awaiting_qc', 'qc_passed', 'qc_failed'],
  awaiting_qc: ['qc_passed', 'qc_failed'],
  qc_passed: ['packaged', 'dispatched', 'sold'],
  qc_failed: ['awaiting_qc'],
  packaged: ['dispatched', 'sold'],
  dispatched: ['sold', 'in_service'],
  sold: ['in_service'],
  in_service: ['sold']
};

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function maskUpi(upi?: string): string {
  if (!upi) return '';
  const clean = upi.trim();
  if (clean.length <= 4) return '****';
  return `${clean.slice(0, 2)}****${clean.slice(-2)}`;
}

function redactUnitForRole(unit: any, role?: string): any {
  if (role === 'admin' || role === 'management') {
    return unit;
  }
  const { warrantyRegistration, electricianClaim, ...rest } = unit;
  return {
    ...rest,
    isWarrantyRegistered: Boolean(warrantyRegistration?.registeredAt),
    isElectricianClaimed: Boolean(electricianClaim?.claimedAt)
  };
}

// GET all units with optional query filters & pagination
unitsRouter.get('/', requireRole('admin', 'management', 'production', 'quality_control'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { batchId, productId, status, search } = req.query;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
    const role = req.authUser?.role;

    if (isDatabaseConnected()) {
      const filter: any = {};
      if (batchId && typeof batchId === 'string') filter.batchId = batchId;
      if (productId && typeof productId === 'string') filter.productId = productId;
      if (status && typeof status === 'string') filter.status = status;
      if (search && typeof search === 'string' && search.trim().length <= 100) {
        const regex = new RegExp(escapeRegex(search.trim()), 'i');
        filter.$or = [
          { serialNumber: regex },
          { productName: regex },
          { batchNumber: regex },
          { verificationCode: regex }
        ];
      }

      const [total, mongoUnits] = await Promise.all([
        UnitModel.countDocuments(filter),
        UnitModel.find(filter)
          .sort({ createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean()
      ]);

      const safeUnits = mongoUnits.map(u => redactUnitForRole(u, role));
      return res.json({ success: true, count: safeUnits.length, total, page, limit, data: safeUnits });
    }

    let units = db.getUnits();
    if (batchId && typeof batchId === 'string') units = units.filter(u => u.batchId === batchId);
    if (productId && typeof productId === 'string') units = units.filter(u => u.productId === productId);
    if (status && typeof status === 'string') units = units.filter(u => u.status === status);
    if (search && typeof search === 'string') {
      const q = search.toLowerCase();
      units = units.filter(u =>
        u.serialNumber.toLowerCase().includes(q) ||
        u.productName.toLowerCase().includes(q) ||
        u.batchNumber.toLowerCase().includes(q) ||
        u.verificationCode.toLowerCase().includes(q)
      );
    }

    const total = units.length;
    const paged = units.slice((page - 1) * limit, page * limit).map(u => redactUnitForRole(u, role));
    res.json({ success: true, count: paged.length, total, page, limit, data: paged });
  } catch (err: any) {
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: err.message });
  }
});

// GET units registered under a specific customer phone or email
unitsRouter.get('/customer/:identifier', publicApiRateLimiter, async (req: Request, res: Response) => {
  try {
    const rawId = decodeURIComponent(String(req.params.identifier || '')).trim().toLowerCase();
    if (!rawId || rawId.length < 5 || rawId.length > 254) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Valid customer identifier is required' });
    }

    // Optional strict OTP ownership enforcement when ENABLE_STRICT_PORTAL_OTP=true
    const authHeader = req.headers.authorization || '';
    const tokenMatch = authHeader.match(/^Bearer\s+(.+)$/i);
    const tokenPayload = tokenMatch ? verifyAuthToken(tokenMatch[1].trim(), { allowPortalRoles: true }) : null;

    if (process.env.ENABLE_STRICT_PORTAL_OTP === 'true') {
      if (!tokenPayload || (tokenPayload.role === 'customer' && tokenPayload.sub !== rawId)) {
        return res.status(401).json({ success: false, code: 'OTP_REQUIRED', message: 'Verified OTP session required.' });
      }
    }

    let matchingUnits: any[] = [];
    if (isDatabaseConnected()) {
      matchingUnits = await UnitModel.find({
        $or: [
          { 'warrantyRegistration.customerPhone': rawId },
          { 'warrantyRegistration.customerEmail': rawId }
        ]
      }).sort({ createdAt: -1 }).lean();
    } else {
      const allUnits = db.getUnits();
      matchingUnits = allUnits.filter(u => {
        const phone = (u.warrantyRegistration?.customerPhone || '').toLowerCase();
        const email = (u.warrantyRegistration?.customerEmail || '').toLowerCase();
        return phone === rawId || email === rawId;
      });
    }

    const certificates = matchingUnits.map(unit => {
      const now = new Date();
      const expiry = new Date(unit.warrantyExpiryDate);
      const isWarrantyActive = expiry > now;
      const remainingDays = Math.max(0, Math.ceil((expiry.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));

      return {
        organization: 'Grand Air Electronics Pvt Ltd',
        productName: unit.productName,
        modelNumber: unit.modelNumber,
        serialNumber: unit.serialNumber,
        verificationCode: unit.verificationCode,
        category: unit.category,
        batchNumber: unit.batchNumber,
        manufacturingDate: unit.manufacturingDate,
        plantLocation: unit.plantLocation,
        qcStamp: unit.qcStamp,
        qcPassed: unit.qcPassed,
        lifecycleStatus: unit.status,
        specs: unit.specsSnapshot,
        warranty: {
          active: isWarrantyActive,
          totalMonths: unit.specsSnapshot?.warrantyMonths || 24,
          expiryDate: unit.warrantyExpiryDate,
          remainingDays
        },
        verificationCount: unit.scannedCount || 1,
        lastScannedAt: unit.lastScannedAt,
        warrantyRegistration: unit.warrantyRegistration
          ? {
              customerName: unit.warrantyRegistration.customerName,
              registeredAt: unit.warrantyRegistration.registeredAt
            }
          : undefined
      };
    });

    res.json({ success: true, count: certificates.length, data: certificates });
  } catch (err: any) {
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: err.message });
  }
});

// GET electrician cashback claims for a specific electrician phone number
unitsRouter.get('/electrician/:phone', publicApiRateLimiter, async (req: Request, res: Response) => {
  try {
    const rawPhone = decodeURIComponent(String(req.params.phone || '')).trim();
    if (!rawPhone || rawPhone.length < 10 || rawPhone.length > 15) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Valid phone number is required' });
    }

    const authHeader = req.headers.authorization || '';
    const tokenMatch = authHeader.match(/^Bearer\s+(.+)$/i);
    const tokenPayload = tokenMatch ? verifyAuthToken(tokenMatch[1].trim(), { allowPortalRoles: true }) : null;

    if (process.env.ENABLE_STRICT_PORTAL_OTP === 'true') {
      if (!tokenPayload || (tokenPayload.role === 'electrician' && tokenPayload.sub !== rawPhone.toLowerCase())) {
        return res.status(401).json({ success: false, code: 'OTP_REQUIRED', message: 'Verified OTP session required.' });
      }
    }

    let matchingUnits: any[] = [];
    if (isDatabaseConnected()) {
      matchingUnits = await UnitModel.find({
        'electricianClaim.electricianPhone': rawPhone
      }).sort({ createdAt: -1 }).lean();
    } else {
      matchingUnits = db.getUnits().filter(
        u => (u.electricianClaim?.electricianPhone || '').trim() === rawPhone
      );
    }

    const claims = matchingUnits.map(unit => {
      const claim = unit.electricianClaim || {};
      return {
        id: unit.id || `claim-${unit.serialNumber}`,
        serialNumber: unit.serialNumber,
        productName: unit.productName,
        modelNumber: unit.modelNumber,
        batchNumber: unit.batchNumber,
        amount: Number(claim.amount ?? unit.electricianAmount ?? 50),
        claimedAt: claim.claimedAt || unit.lastScannedAt || unit.manufacturingDate,
        status: claim.status || 'pending',
        utrNumber: claim.utrNumber || '',
        upiId: maskUpi(claim.electricianUpiId),
        approvedAt: claim.approvedAt,
        paidAt: claim.paidAt
      };
    });

    res.json({ success: true, count: claims.length, data: claims });
  } catch (err: any) {
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: err.message });
  }
});

// POST sync/import state (Admin-only, non-destructive upsert by serialNumber)
unitsRouter.post('/sync', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { units, batches, products } = req.body;
    if (!isDatabaseConnected()) {
      return res.json({ success: true, message: 'Development local mode sync acknowledged' });
    }

    const { BatchModel } = await import('../models/Batch.js');
    let syncedUnits = 0;

    if (Array.isArray(products)) {
      for (const p of products) {
        if (p?.id) {
          await ProductModel.updateOne({ id: p.id }, { $setOnInsert: p }, { upsert: true });
        }
      }
    }

    if (Array.isArray(batches)) {
      for (const b of batches) {
        if (b?.id) {
          await BatchModel.updateOne({ id: b.id }, { $setOnInsert: b }, { upsert: true });
        }
      }
    }

    if (Array.isArray(units)) {
      for (const u of units) {
        if (u?.serialNumber) {
          await UnitModel.updateOne({ serialNumber: u.serialNumber }, { $setOnInsert: u }, { upsert: true });
          syncedUnits++;
        }
      }
    }

    res.json({ success: true, message: `Synced ${syncedUnits} units safely without overwriting existing records.` });
  } catch (err: any) {
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: err.message });
  }
});

// GET single unit by serial number (Staff only)
unitsRouter.get('/:serialNumber', requireRole('admin', 'management', 'production', 'quality_control'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const serialNumber = extractSerialNumber(String(req.params.serialNumber));
    const role = req.authUser?.role;

    const unit = isDatabaseConnected()
      ? await UnitModel.findOne({ serialNumber }).lean()
      : db.getUnitBySerial(serialNumber);

    if (!unit) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Unit not found with specified serial number' });
    }
    res.json({ success: true, data: redactUnitForRole(unit, role) });
  } catch (err: any) {
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: err.message });
  }
});

// PATCH update unit lifecycle status (with state-transition & role checks)
unitsRouter.patch('/:serialNumber/status', requireRole('admin', 'quality_control', 'production'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const serialNumber = extractSerialNumber(String(req.params.serialNumber));
    const parsed = UpdateUnitStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Valid unit status is required'
      });
    }

    const { status, notes, reason } = parsed.data;
    const role = req.authUser?.role || 'production';
    const actor = req.authUser?.sub || role;

    // Only QC or Admin can approve/reject QC
    if ((status === 'qc_passed' || status === 'qc_failed') && role !== 'admin' && role !== 'quality_control') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        message: 'Only Quality Control or Admin can record QC pass/fail.'
      });
    }

    const existing = isDatabaseConnected()
      ? await UnitModel.findOne({ serialNumber }).lean()
      : db.getUnitBySerial(serialNumber);

    if (!existing) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Unit not found' });
    }

    const currentStatus = existing.status as UnitStatus;
    const allowedNext = ALLOWED_TRANSITIONS[currentStatus] || [];
    if (status !== currentStatus && !allowedNext.includes(status)) {
      return res.status(409).json({
        success: false,
        code: 'INVALID_TRANSITION',
        message: `Cannot transition unit from "${currentStatus}" to "${status}".`
      });
    }

    const historyEntry = {
      status,
      changedBy: actor,
      role,
      reason: reason || notes || `Status updated to ${status}`,
      timestamp: new Date().toISOString()
    };

    const qcUpdate: Record<string, any> = {};
    if (status === 'qc_passed') {
      qcUpdate.qcPassed = true;
      qcUpdate.qcStamp = 'QC-PASSED-ISO9001';
    } else if (status === 'qc_failed') {
      qcUpdate.qcPassed = false;
      qcUpdate.qcStamp = 'QC-FAILED';
    }

    let updated: any = null;
    if (isDatabaseConnected()) {
      updated = await UnitModel.findOneAndUpdate(
        { serialNumber },
        {
          $set: { status, ...(notes ? { notes } : {}), ...qcUpdate },
          $push: { statusHistory: historyEntry }
        },
        { new: true }
      ).lean();
    } else {
      updated = db.updateUnit(serialNumber, {
        status: status as UnitStatus,
        ...(notes ? { notes } : {}),
        ...qcUpdate
      });
    }

    res.json({ success: true, message: 'Unit status updated successfully', data: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: err.message });
  }
});

// POST register customer warranty (atomic, strictly requires existing manufactured unit)
unitsRouter.post('/:serialNumber/register-warranty', publicApiRateLimiter, async (req: Request, res: Response) => {
  try {
    const serialNumber = extractSerialNumber(String(req.params.serialNumber));
    const parsed = RegisterWarrantySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Valid customer details are required'
      });
    }

    const {
      customerName,
      customerPhone,
      customerEmail,
      customerAddress,
      customerCity,
      dealerName,
      invoiceNumber
    } = parsed.data;

    const existingUnit = isDatabaseConnected()
      ? await UnitModel.findOne({ serialNumber }).lean()
      : db.getUnitBySerial(serialNumber);

    if (!existingUnit) {
      return res.status(404).json({
        success: false,
        code: 'SERIAL_NOT_FOUND',
        message: `Serial number "${serialNumber}" was not found in Grand Air official manufacturing records.`
      });
    }

    if (existingUnit.status === 'qc_failed') {
      return res.status(409).json({
        success: false,
        code: 'UNIT_INELIGIBLE',
        message: 'This unit failed quality inspection and cannot be registered.'
      });
    }

    if (
      existingUnit.warrantyRegistration &&
      (existingUnit.warrantyRegistration.registeredAt || existingUnit.warrantyRegistration.customerPhone)
    ) {
      return res.status(409).json({
        success: false,
        alreadyRegistered: true,
        code: 'ALREADY_REGISTERED',
        message: `This serial number (${serialNumber}) is already registered for warranty! Each fan can only be registered once.`
      });
    }

    const now = new Date();
    const warrantyMonths = Number(existingUnit.specsSnapshot?.warrantyMonths) || 24;
    const expiryFromActivation = new Date(now);
    expiryFromActivation.setMonth(expiryFromActivation.getMonth() + warrantyMonths);

    const registration = {
      customerName,
      customerPhone,
      customerEmail: customerEmail || '',
      customerAddress: customerAddress || '',
      customerCity: customerCity || '',
      dealerName: dealerName || 'Authorized Grand Air Dealer',
      invoiceNumber: invoiceNumber || `INV-${Date.now().toString().slice(-6)}`,
      registeredAt: now.toISOString()
    };

    let targetUnit: any = null;
    if (isDatabaseConnected()) {
      targetUnit = await UnitModel.findOneAndUpdate(
        {
          serialNumber,
          'warrantyRegistration.registeredAt': { $exists: false }
        },
        {
          $set: {
            status: 'sold',
            warrantyExpiryDate: expiryFromActivation.toISOString(),
            warrantyRegistration: registration
          },
          $push: {
            statusHistory: {
              status: 'sold',
              changedBy: customerPhone,
              role: 'customer',
              reason: 'Customer warranty activated',
              timestamp: now.toISOString()
            }
          }
        },
        { new: true }
      ).lean();

      if (!targetUnit) {
        return res.status(409).json({
          success: false,
          alreadyRegistered: true,
          code: 'ALREADY_REGISTERED',
          message: `This serial number (${serialNumber}) is already registered for warranty!`
        });
      }
    } else {
      targetUnit = db.updateUnit(serialNumber, {
        status: 'sold',
        warrantyExpiryDate: expiryFromActivation.toISOString(),
        warrantyRegistration: registration
      });
    }

    // Trigger dual emails asynchronously; never block registration on email delivery
    emailService.sendDualWarrantyRegistrationEmails({
      unit: targetUnit,
      registration
    }).catch(err => {
      console.warn('⚠️ [EMAIL ASYNC ERROR]', err.message);
    });

    res.json({
      success: true,
      message: 'Warranty registered successfully!',
      data: {
        serialNumber: targetUnit.serialNumber,
        productName: targetUnit.productName,
        warrantyExpiryDate: targetUnit.warrantyExpiryDate,
        registration: {
          customerName: registration.customerName,
          customerPhone: registration.customerPhone,
          customerEmail: registration.customerEmail,
          customerAddress: registration.customerAddress,
          registeredAt: registration.registeredAt
        }
      }
    });
  } catch (err: any) {
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: err.message });
  }
});

// GET stream raw QR PNG for label printing
unitsRouter.get('/:serialNumber/qr.png', async (req: Request, res: Response) => {
  try {
    const serialNumber = extractSerialNumber(String(req.params.serialNumber));
    const unit = isDatabaseConnected()
      ? await UnitModel.findOne({ serialNumber }).lean()
      : db.getUnitBySerial(serialNumber);

    if (!unit?.qrPayload) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Unit not found' });
    }

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', `inline; filename="QR-${serialNumber}.png"`);

    await QRCode.toFileStream(res, unit.qrPayload, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 400
    });
  } catch (err: any) {
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: err.message });
  }
});

// POST submit electrician cashback claim (atomic, strictly requires existing unit, server-calculated reward)
unitsRouter.post('/:serialNumber/claim-cashback', publicApiRateLimiter, async (req: Request, res: Response) => {
  try {
    const serialNumber = extractSerialNumber(String(req.params.serialNumber));
    const parsed = ClaimCashbackSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Valid electrician details and UPI ID are required'
      });
    }

    const { electricianName, electricianPhone, electricianUpiId } = parsed.data;

    const existingUnit = isDatabaseConnected()
      ? await UnitModel.findOne({ serialNumber }).lean()
      : db.getUnitBySerial(serialNumber);

    if (!existingUnit) {
      return res.status(404).json({
        success: false,
        code: 'SERIAL_NOT_FOUND',
        message: `Serial number "${serialNumber}" is not a registered Grand Air manufactured unit.`
      });
    }

    if (existingUnit.status === 'qc_failed') {
      return res.status(409).json({
        success: false,
        code: 'UNIT_INELIGIBLE',
        message: 'This unit failed quality inspection and is not eligible for cashback.'
      });
    }

    if (
      existingUnit.electricianClaim &&
      (existingUnit.electricianClaim.claimedAt || existingUnit.electricianClaim.electricianPhone)
    ) {
      return res.status(409).json({
        success: false,
        alreadyClaimed: true,
        code: 'ALREADY_CLAIMED',
        message: `This token (${serialNumber}) is already used! Each fan can only be claimed once.`
      });
    }

    let product: any = null;
    if (isDatabaseConnected()) {
      product = await ProductModel.findOne({ id: existingUnit.productId }).lean();
    } else {
      product = db.getProductById(existingUnit.productId);
    }

    // Server-side authoritative reward calculation (never trust client-supplied amount)
    const resolvedAmount =
      existingUnit.electricianAmount !== undefined
        ? Number(existingUnit.electricianAmount)
        : product?.electricianAmount !== undefined
        ? Number(product.electricianAmount)
        : 50;

    const claimData = {
      electricianName,
      electricianPhone,
      electricianUpiId,
      amount: resolvedAmount,
      redeemAmount: resolvedAmount,
      status: 'pending',
      redeemStatus: 'pending',
      claimedAt: new Date().toISOString()
    };

    let targetUnit: any = null;
    if (isDatabaseConnected()) {
      targetUnit = await UnitModel.findOneAndUpdate(
        {
          serialNumber,
          'electricianClaim.claimedAt': { $exists: false }
        },
        { $set: { electricianClaim: claimData } },
        { new: true }
      ).lean();

      if (!targetUnit) {
        return res.status(409).json({
          success: false,
          alreadyClaimed: true,
          code: 'ALREADY_CLAIMED',
          message: `This token (${serialNumber}) is already used!`
        });
      }
    } else {
      targetUnit = db.updateUnit(serialNumber, {
        electricianClaim: claimData as any
      });
    }

    res.json({
      success: true,
      message: 'Cashback claim submitted successfully! Pending Admin approval.',
      data: {
        serialNumber,
        amount: resolvedAmount,
        status: 'pending',
        claimedAt: claimData.claimedAt
      }
    });
  } catch (err: any) {
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: err.message });
  }
});

// POST approve electrician cashback claim (Admin/Management only, does NOT invent a fake UTR)
unitsRouter.post('/:serialNumber/approve-cashback', requireRole('admin', 'management'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const serialNumber = extractSerialNumber(String(req.params.serialNumber));
    const actor = req.authUser?.sub || 'admin';
    const nowIso = new Date().toISOString();

    const unit = isDatabaseConnected()
      ? await UnitModel.findOne({ serialNumber }).lean()
      : db.getUnitBySerial(serialNumber);

    if (!unit) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Unit not found' });
    }
    if (!unit.electricianClaim?.claimedAt && !unit.electricianClaim?.electricianPhone) {
      return res.status(400).json({ success: false, code: 'NO_CLAIM', message: 'No electrician cashback claim exists for this unit' });
    }
    if (unit.electricianClaim.status === 'paid') {
      return res.status(409).json({ success: false, code: 'ALREADY_PAID', message: 'Claim has already been paid' });
    }

    const approvedClaim = {
      ...unit.electricianClaim,
      status: 'approved',
      redeemStatus: 'approved',
      approvedBy: actor,
      approvedAt: nowIso
    };

    const updated = isDatabaseConnected()
      ? await UnitModel.findOneAndUpdate(
          { serialNumber },
          { $set: { electricianClaim: approvedClaim } },
          { new: true }
        ).lean()
      : db.updateUnit(serialNumber, { electricianClaim: approvedClaim as any });

    res.json({
      success: true,
      message: 'Electrician cashback claim approved (awaiting bank/UPI payout confirmation).',
      data: updated
    });
  } catch (err: any) {
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: err.message });
  }
});

// POST mark approved cashback claim as paid with a verified bank/UPI reference
unitsRouter.post('/:serialNumber/mark-paid', requireRole('admin', 'management'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const serialNumber = extractSerialNumber(String(req.params.serialNumber));
    const parsed = MarkCashbackPaidSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'A verified bank/UPI reference (utrNumber) is required'
      });
    }

    const { utrNumber } = parsed.data;
    const actor = req.authUser?.sub || 'admin';
    const nowIso = new Date().toISOString();

    const unit = isDatabaseConnected()
      ? await UnitModel.findOne({ serialNumber }).lean()
      : db.getUnitBySerial(serialNumber);

    if (!unit || !unit.electricianClaim) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Claim not found' });
    }
    if (unit.electricianClaim.status === 'paid') {
      return res.status(409).json({ success: false, code: 'ALREADY_PAID', message: 'Claim has already been marked paid' });
    }
    if (unit.electricianClaim.status !== 'approved' && unit.electricianClaim.status !== 'processing') {
      return res.status(409).json({ success: false, code: 'NOT_APPROVED', message: 'Claim must be approved before marking paid' });
    }

    const paidClaim = {
      ...unit.electricianClaim,
      status: 'paid',
      redeemStatus: 'paid',
      utrNumber,
      paidBy: actor,
      paidAt: nowIso
    };

    const updated = isDatabaseConnected()
      ? await UnitModel.findOneAndUpdate(
          { serialNumber, 'electricianClaim.status': { $in: ['approved', 'processing'] } },
          { $set: { electricianClaim: paidClaim } },
          { new: true }
        ).lean()
      : db.updateUnit(serialNumber, { electricianClaim: paidClaim as any });

    res.json({
      success: true,
      message: `Cashback payout confirmed with reference ${utrNumber}.`,
      data: updated
    });
  } catch (err: any) {
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: err.message });
  }
});

// POST reject electrician cashback claim
unitsRouter.post('/:serialNumber/reject-cashback', requireRole('admin', 'management'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const serialNumber = extractSerialNumber(String(req.params.serialNumber));
    const parsed = RejectCashbackSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Rejection reason is required'
      });
    }

    const actor = req.authUser?.sub || 'admin';
    const nowIso = new Date().toISOString();

    const unit = isDatabaseConnected()
      ? await UnitModel.findOne({ serialNumber }).lean()
      : db.getUnitBySerial(serialNumber);

    if (!unit || !unit.electricianClaim) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Claim not found' });
    }
    if (unit.electricianClaim.status === 'paid') {
      return res.status(409).json({ success: false, code: 'ALREADY_PAID', message: 'Cannot reject a claim that has already been paid' });
    }

    const rejectedClaim = {
      ...unit.electricianClaim,
      status: 'rejected',
      redeemStatus: 'rejected',
      rejectedBy: actor,
      rejectedAt: nowIso,
      rejectionReason: parsed.data.reason
    };

    const updated = isDatabaseConnected()
      ? await UnitModel.findOneAndUpdate(
          { serialNumber },
          { $set: { electricianClaim: rejectedClaim } },
          { new: true }
        ).lean()
      : db.updateUnit(serialNumber, { electricianClaim: rejectedClaim as any });

    res.json({
      success: true,
      message: 'Cashback claim rejected.',
      data: updated
    });
  } catch (err: any) {
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: err.message });
  }
});
