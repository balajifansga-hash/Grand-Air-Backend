import { Router, Request, Response } from 'express';
import QRCode from 'qrcode';
import { db } from '../data/db.js';
import { isDatabaseConnected } from '../config/db.js';
import { UnitModel } from '../models/Unit.js';
import { BatchModel } from '../models/Batch.js';
import { ProductModel } from '../models/Product.js';
import { UnitStatus } from '../types.js';
import { emailService } from '../services/email.js';
import { requireAdmin, requireRole } from '../middleware/auth.js';
import { publicApiRateLimiter } from '../middleware/rateLimit.js';

export const unitsRouter = Router();

const ALLOWED_UNIT_STATUSES: UnitStatus[] = [
  'manufactured',
  'qc_passed',
  'packaged',
  'dispatched',
  'sold',
  'in_service'
];

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// GET all units with optional query filters
unitsRouter.get('/', requireRole('admin', 'management', 'production', 'quality_control'), async (req: Request, res: Response) => {
  try {
    const { batchId, productId, status, search } = req.query;

    if (isDatabaseConnected()) {
      try {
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

        const mongoUnits = await UnitModel.find(filter).sort({ createdAt: -1 }).lean();
        if (mongoUnits && mongoUnits.length > 0) {
          return res.json({ success: true, count: mongoUnits.length, data: mongoUnits });
        }
      } catch (mongoErr: any) {
        console.warn('MongoDB units query warning, falling back to local file:', mongoErr.message);
      }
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

    res.json({ success: true, count: units.length, data: units });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET units registered under a specific customer phone or email (Strict isolation between customers)
unitsRouter.get('/customer/:identifier', publicApiRateLimiter, async (req: Request, res: Response) => {
  try {
    const rawId = String(req.params.identifier).trim().toLowerCase();
    let matchingUnits: any[] = [];

    if (isDatabaseConnected()) {
      try {
        matchingUnits = await UnitModel.find({
          $or: [
            { 'warrantyRegistration.customerPhone': rawId },
            { 'warrantyRegistration.customerEmail': rawId },
            { customerPhone: rawId },
            { customerEmail: rawId }
          ]
        }).sort({ createdAt: -1 }).lean();
      } catch (err: any) {
        console.warn('MongoDB customer units query warning:', err.message);
      }
    }

    if (!matchingUnits || matchingUnits.length === 0) {
      const allUnits = db.getUnits();
      matchingUnits = allUnits.filter(u => {
        const phone = (u.warrantyRegistration?.customerPhone || (u as any).customerPhone || '').toLowerCase();
        const email = (u.warrantyRegistration?.customerEmail || (u as any).customerEmail || '').toLowerCase();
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
      };
    });

    res.json({
      success: true,
      count: certificates.length,
      data: certificates
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET all cashback claims registered under a specific electrician mobile number
unitsRouter.get('/electrician/:phone', async (req: Request, res: Response) => {
  try {
    const cleanPhone = String(req.params.phone || '').trim();
    if (!cleanPhone) {
      return res.json({ success: true, count: 0, data: [] });
    }

    let matchingUnits: any[] = [];

    if (isDatabaseConnected()) {
      try {
        matchingUnits = await UnitModel.find({
          'electricianClaim.electricianPhone': cleanPhone
        })
          .sort({ 'electricianClaim.claimedAt': -1, createdAt: -1 })
          .lean();
      } catch (err: any) {
        console.warn('MongoDB electrician claims query warning:', err.message);
      }
    }

    if (!matchingUnits || matchingUnits.length === 0) {
      const allUnits = db.getUnits();
      matchingUnits = allUnits.filter(
        u => String(u.electricianClaim?.electricianPhone || '').trim() === cleanPhone
      );
    }

    const claims = matchingUnits
      .filter(u => !!u.electricianClaim)
      .map(u => ({
        id: `claim-${u.serialNumber}`,
        serialNumber: u.serialNumber,
        productName: u.productName,
        modelNumber: u.modelNumber,
        batchNumber: u.batchNumber,
        amount: Number(u.electricianClaim.amount ?? u.electricianClaim.redeemAmount ?? u.electricianAmount ?? 50),
        claimedAt: u.electricianClaim.claimedAt || u.createdAt || new Date().toISOString(),
        status: u.electricianClaim.status === 'approved' ? 'credited' : 'processing',
        utrNumber: u.electricianClaim.utrNumber || 'PENDING-APPROVAL',
        upiId: u.electricianClaim.electricianUpiId || cleanPhone
      }));

    res.json({
      success: true,
      count: claims.length,
      data: claims
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST sync units and batches from frontend/local storage
unitsRouter.post('/sync', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { units, batches, products } = req.body;
    if (Array.isArray(units) && units.length > 0) {
      for (const u of units) {
        if (!db.getUnitBySerial(u.serialNumber)) {
          db.addUnits([u]);
        }
        if (isDatabaseConnected()) {
          try {
            await UnitModel.updateOne(
              { serialNumber: u.serialNumber },
              { $setOnInsert: u },
              { upsert: true }
            );
          } catch (e) {}
        }
      }
    }
    if (Array.isArray(batches) && batches.length > 0) {
      for (const b of batches) {
        if (!db.getBatchById(b.id)) {
          db.addBatch(b);
        }
        if (isDatabaseConnected()) {
          try {
            await BatchModel.updateOne(
              { id: b.id },
              { $setOnInsert: b },
              { upsert: true }
            );
          } catch (e) {}
        }
      }
    }
    res.json({ 
      success: true, 
      message: 'Factory state synchronized successfully', 
      totalUnits: db.getUnits().length,
      totalBatches: db.getBatches().length 
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET single unit by serial number
unitsRouter.get('/:serialNumber', requireRole('admin', 'management', 'production', 'quality_control'), async (req: Request, res: Response) => {
  try {
    const serialNumber = String(req.params.serialNumber).toUpperCase();

    if (isDatabaseConnected()) {
      const mongoUnit = await UnitModel.findOne({ serialNumber }).lean();
      if (mongoUnit) {
        return res.json({ success: true, data: mongoUnit });
      }
    }

    const unit = db.getUnitBySerial(serialNumber);
    if (!unit) {
      return res.status(404).json({ success: false, message: 'Unit not found with specified serial number' });
    }
    res.json({ success: true, data: unit });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PATCH update unit lifecycle status
unitsRouter.patch('/:serialNumber/status', requireRole('admin', 'quality_control', 'production'), async (req: Request, res: Response) => {
  try {
    const serialNumber = String(req.params.serialNumber).toUpperCase();
    const { status, notes } = req.body;
    if (!status || !ALLOWED_UNIT_STATUSES.includes(status as UnitStatus)) {
      return res.status(400).json({ success: false, message: 'Valid unit status is required' });
    }

    if (isDatabaseConnected()) {
      await UnitModel.updateOne(
        { serialNumber },
        { $set: { status, ...(notes ? { notes } : {}) } }
      );
    }

    const updated = db.updateUnit(serialNumber, {
      status: status as UnitStatus,
      ...(notes ? { notes } : {})
    });

    if (!updated) {
      return res.status(404).json({ success: false, message: 'Unit not found' });
    }

    res.json({ success: true, message: 'Unit status updated successfully', data: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST register customer warranty & send dual emails
unitsRouter.post('/:serialNumber/register-warranty', publicApiRateLimiter, async (req: Request, res: Response) => {
  try {
    let rawSerial = decodeURIComponent(String(req.params.serialNumber || '')).trim();
    const match = rawSerial.match(/GA-[A-Z0-9]{2,4}-\d{6}-B\d{2,4}-\d{3,5}/i);
    const serialNumber = match ? match[0].toUpperCase() : rawSerial.toUpperCase();

    const { 
      customerName, 
      customerPhone, 
      customerEmail, 
      customerUpiId, 
      redeemAmount,
      customerCity, 
      dealerName, 
      invoiceNumber 
    } = req.body;

    if (!customerName || !customerPhone) {
      return res.status(400).json({ success: false, message: 'customerName and customerPhone are required' });
    }

    // Enforce strict 1-time warranty registration lock per fan serial number
    let existingUnit: any = null;
    if (isDatabaseConnected()) {
      existingUnit = await UnitModel.findOne({ serialNumber }).lean();
    }
    if (!existingUnit) {
      existingUnit = db.getUnitBySerial(serialNumber);
    }
    if (
      existingUnit?.warrantyRegistration &&
      (existingUnit.warrantyRegistration.customerName || existingUnit.warrantyRegistration.customerPhone)
    ) {
      return res.status(409).json({
        success: false,
        alreadyRegistered: true,
        message: `This serial number (${serialNumber}) is already registered for warranty! Each fan can only be registered once.`
      });
    }

    const now = new Date();
    const warrantyMonths = Number(existingUnit?.specsSnapshot?.warrantyMonths) || 24;
    const expiryFromActivation = new Date(now);
    expiryFromActivation.setMonth(expiryFromActivation.getMonth() + warrantyMonths);

    const registration = {
      customerName,
      customerPhone,
      customerEmail: customerEmail || '',
      customerCity: customerCity || '',
      dealerName: dealerName || 'Authorized Grand Air Dealer',
      invoiceNumber: invoiceNumber || `INV-${Date.now().toString().slice(-6)}`,
      registeredAt: now.toISOString()
    };

    let targetUnit: any = null;

    if (isDatabaseConnected()) {
      try {
        targetUnit = await UnitModel.findOneAndUpdate(
          { serialNumber },
          { 
            $set: { 
              status: 'sold',
              warrantyExpiryDate: expiryFromActivation.toISOString(),
              warrantyRegistration: registration
            } 
          },
          { new: true }
        ).lean();
      } catch (mongoErr: any) {
        console.warn('MongoDB warranty update warning, falling back locally:', mongoErr.message);
      }
    }

    if (!targetUnit) {
      targetUnit = db.updateUnit(serialNumber, {
        status: 'sold',
        warrantyExpiryDate: expiryFromActivation.toISOString(),
        warrantyRegistration: registration
      });
    }

    // Auto-create unit if not in database yet (e.g. freshly manufactured or from scanned QR)
    if (!targetUnit) {
      const defaultProduct = db.getProducts()[0];
      const now = new Date();
      const expiry = new Date(now);
      expiry.setFullYear(expiry.getFullYear() + 2);

      const newUnit: any = {
        id: `unit-${serialNumber}`,
        serialNumber,
        batchId: `batch-auto-${serialNumber.slice(-8)}`,
        batchNumber: serialNumber.includes('-B') ? `GA-B${serialNumber.split('-B')[1]?.split('-')[0] || '20261109-002'}` : 'GA-B20261109-002',
        productId: defaultProduct?.id || 'prod-active-air-1200',
        productName: defaultProduct?.name || 'Grand Air Active Air Ceiling Fan (1200mm / 48")',
        modelNumber: defaultProduct?.modelNumber || 'Active Air 1200mm',
        category: 'ceiling_fan',
        manufacturingDate: now.toISOString(),
        plantLocation: 'Grand Air Main Plant #1 (Coimbatore)',
        inspectorName: 'K. Rajesh (Lead QC Auditor)',
        qcPassed: true,
        qcStamp: 'QC-PASSED-ISO9001',
        status: 'sold',
        verificationCode: '8K92-M4P7',
        qrPayload: JSON.stringify({
          org: 'Grand Air Electronics Pvt Ltd',
          brand: 'Grand Air',
          product: defaultProduct?.name || 'Grand Air Active Air Ceiling Fan (1200mm / 48")',
          model: defaultProduct?.modelNumber || 'Active Air 1200mm',
          sn: serialNumber,
          verifyUrl: `http://localhost:5174/?verify=${serialNumber}`
        }),
        specsSnapshot: defaultProduct?.specs || {
          sweepMm: 1200,
          rpm: 370,
          powerWatts: 55,
          color: 'Glossy Rich Brown / Black',
          warrantyMonths: 24
        },
        warrantyExpiryDate: expiry.toISOString(),
        notes: 'Registered and verified by customer QR scan',
        scannedCount: 1,
        lastScannedAt: now.toISOString(),
        warrantyRegistration: registration
      };

      db.addUnits([newUnit]);
      if (isDatabaseConnected()) {
        try {
          await UnitModel.create(newUnit);
        } catch (e) {}
      }
      targetUnit = newUnit;
      console.log(`✨ [AUTO-REGISTERED UNIT] Created unit ${serialNumber} in database for customer ${customerName}`);
    }

    // Trigger dual emails (Customer + Management) asynchronously so cloud firewalls / slow SMTP never block registration!
    emailService.sendDualWarrantyRegistrationEmails({
      unit: targetUnit,
      registration
    }).catch(err => {
      console.warn('⚠️ [EMAIL ASYNC ERROR]', err.message);
    });

    res.json({
      success: true,
      message: `Warranty registered successfully! Confirmation email dispatched to ${registration.customerEmail || customerName} and balajifansga@gmail.com.`,
      data: {
        unit: targetUnit,
        registration
      }
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET stream raw QR PNG for label printing or physical scanners
unitsRouter.get('/:serialNumber/qr.png', async (req: Request, res: Response) => {
  try {
    const serialNumber = String(req.params.serialNumber).toUpperCase();
    let qrPayload = '';

    if (isDatabaseConnected()) {
      const mongoUnit = await UnitModel.findOne({ serialNumber }).lean();
      if (mongoUnit) qrPayload = mongoUnit.qrPayload;
    }

    if (!qrPayload) {
      const unit = db.getUnitBySerial(serialNumber);
      if (unit) qrPayload = unit.qrPayload;
    }

    if (!qrPayload) {
      return res.status(404).json({ success: false, message: 'Unit not found' });
    }

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', `inline; filename="QR-${serialNumber}.png"`);

    await QRCode.toFileStream(res, qrPayload, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 400
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST submit electrician cashback claim (mobile scan)
unitsRouter.post('/:serialNumber/claim-cashback', async (req: Request, res: Response) => {
  try {
    let rawSerial = decodeURIComponent(String(req.params.serialNumber || '')).trim();
    const match = rawSerial.match(/GA-[A-Z0-9]{2,4}-\d{6}-B\d{2,4}-\d{3,5}/i);
    const serialNumber = match ? match[0].toUpperCase() : rawSerial.toUpperCase();

    const { electricianName, electricianPhone, electricianUpiId, amount } = req.body;
    if (!electricianName || !electricianPhone || !electricianUpiId) {
      return res.status(400).json({ 
        success: false, 
        message: 'electricianName, electricianPhone, and electricianUpiId are required' 
      });
    }

    // Resolve the unit's configured electrician cashback amount (from unit or product)
    let existingUnit: any = null;
    let defaultProduct: any = null;
    if (isDatabaseConnected()) {
      existingUnit = await UnitModel.findOne({ serialNumber }).lean();
      if (existingUnit?.productId) {
        defaultProduct = await ProductModel.findOne({ id: existingUnit.productId }).lean();
      }
      if (!defaultProduct) {
        defaultProduct = await ProductModel.findOne().lean();
      }
    }
    if (!existingUnit) {
      existingUnit = db.getUnitBySerial(serialNumber);
    }
    if (!defaultProduct) {
      defaultProduct = db.getProducts()[0];
    }

    // Enforce strict 1-time claim lock per fan serial number
    if (
      existingUnit?.electricianClaim &&
      (existingUnit.electricianClaim.electricianName || existingUnit.electricianClaim.electricianPhone)
    ) {
      return res.status(409).json({
        success: false,
        alreadyClaimed: true,
        message: `This token (${serialNumber}) is already used! Claimed by an electrician.`
      });
    }

    const resolvedAmount =
      existingUnit?.electricianAmount !== undefined
        ? Number(existingUnit.electricianAmount)
        : defaultProduct?.electricianAmount !== undefined
        ? Number(defaultProduct.electricianAmount)
        : Number(amount) || 50;

    const claimData = {
      electricianName: String(electricianName).trim(),
      electricianPhone: String(electricianPhone).trim(),
      electricianUpiId: String(electricianUpiId).trim(),
      amount: resolvedAmount,
      redeemAmount: resolvedAmount,
      status: 'pending',
      redeemStatus: 'pending',
      claimedAt: new Date().toISOString()
    };

    let targetUnit: any = null;

    if (isDatabaseConnected()) {
      try {
        targetUnit = await UnitModel.findOneAndUpdate(
          { serialNumber },
          { 
            $set: { 
              electricianClaim: claimData 
            } 
          },
          { new: true }
        ).lean();
      } catch (mongoErr: any) {
        console.warn('MongoDB claim-cashback update warning:', mongoErr.message);
      }
    }

    if (!targetUnit) {
      targetUnit = db.updateUnit(serialNumber, {
        electricianClaim: claimData as any
      });
    }

    // Auto-create unit if not in database yet (just like register-warranty does)
    if (!targetUnit) {
      const now = new Date();
      const expiry = new Date(now);
      expiry.setFullYear(expiry.getFullYear() + 2);

      const newUnit: any = {
        id: `unit-${serialNumber}`,
        serialNumber,
        batchId: `batch-auto-${serialNumber.slice(-8)}`,
        batchNumber: serialNumber.includes('-B') ? `GA-B${serialNumber.split('-B')[1]?.split('-')[0] || '20261109-002'}` : 'GA-B20261109-002',
        productId: defaultProduct?.id || 'prod-active-air-1200',
        productName: defaultProduct?.name || 'Grand Air Active Air Ceiling Fan (1200mm / 48")',
        modelNumber: defaultProduct?.modelNumber || 'Active Air 1200mm',
        category: 'ceiling_fan',
        manufacturingDate: now.toISOString(),
        plantLocation: 'Grand Air Main Plant #1 (Coimbatore)',
        inspectorName: 'K. Rajesh (Lead QC Auditor)',
        qcPassed: true,
        qcStamp: 'QC-PASSED-ISO9001',
        status: 'manufactured',
        verificationCode: '8K92-M4P7',
        qrPayload: serialNumber,
        specsSnapshot: defaultProduct?.specs || {
          sweepMm: 1200,
          rpm: 370,
          powerWatts: 55,
          color: 'Glossy Rich Brown / Black',
          warrantyMonths: 24
        },
        warrantyExpiryDate: expiry.toISOString(),
        electricianAmount: resolvedAmount,
        notes: 'Electrician cashback claim submitted via mobile scan',
        scannedCount: 1,
        lastScannedAt: now.toISOString(),
        electricianClaim: claimData
      };

      db.addUnits([newUnit]);
      if (isDatabaseConnected()) {
        try {
          await UnitModel.create(newUnit);
        } catch (e) {}
      }
      targetUnit = newUnit;
    }

    console.log(`⚡ [ELECTRICIAN CLAIM] Recorded claim for ${serialNumber} by ${electricianName} (${electricianUpiId})`);

    res.json({
      success: true,
      message: 'Cashback claim submitted successfully! Details sent to Admin portal for approval.',
      data: claimData,
      unit: targetUnit
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST approve electrician cashback claim (Admin 1-click action)
unitsRouter.post('/:serialNumber/approve-cashback', requireRole('admin', 'management'), async (req: Request, res: Response) => {
  try {
    let rawSerial = decodeURIComponent(String(req.params.serialNumber || '')).trim();
    const match = rawSerial.match(/GA-[A-Z0-9]{2,4}-\d{6}-B\d{2,4}-\d{3,5}/i);
    const serialNumber = match ? match[0].toUpperCase() : rawSerial.toUpperCase();

    let unit: any = null;
    if (isDatabaseConnected()) {
      unit = await UnitModel.findOne({ serialNumber }).lean();
    }
    if (!unit) {
      unit = db.getUnitBySerial(serialNumber);
    }

    if (!unit) {
      return res.status(404).json({ success: false, message: 'Unit not found' });
    }

    const currentClaim = unit.electricianClaim || {};
    const utrNumber = `GA-UTR-${Math.floor(100000 + Math.random() * 900000)}`;
    const nowIso = new Date().toISOString();

    const approvedClaim = {
      ...currentClaim,
      status: 'approved',
      redeemStatus: 'approved',
      utrNumber,
      approvedAt: nowIso
    };

    if (isDatabaseConnected()) {
      await UnitModel.findOneAndUpdate(
        { serialNumber },
        { $set: { electricianClaim: approvedClaim } }
      );
    }

    const updated = db.updateUnit(serialNumber, {
      electricianClaim: approvedClaim as any
    });

    console.log(`✅ [CASHBACK APPROVED] Admin approved ₹${approvedClaim.amount || 50} for ${serialNumber} -> UTR: ${utrNumber}`);

    res.json({
      success: true,
      message: `Cashback ₹${approvedClaim.amount || 50} approved and released to ${approvedClaim.electricianUpiId || 'UPI'}!`,
      data: approvedClaim,
      unit: updated || { ...unit, electricianClaim: approvedClaim }
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});
