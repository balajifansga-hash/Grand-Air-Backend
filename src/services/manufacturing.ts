import crypto from 'crypto';
import QRCode from 'qrcode';
import mongoose from 'mongoose';
import { db } from '../data/db.js';
import { isDatabaseConnected } from '../config/db.js';
import { ProductModel } from '../models/Product.js';
import { BatchModel } from '../models/Batch.js';
import { UnitModel } from '../models/Unit.js';
import { CounterModel, IdempotencyModel } from '../models/Counter.js';
import { ManufacturingBatch, ProductUnit, ProductCategory } from '../types.js';

function generateToken(): string {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += chars.charAt(bytes[i] % chars.length);
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

function getCategoryCode(cat: ProductCategory): string {
  switch (cat) {
    case 'ceiling_fan': return 'CF';
    case 'table_fan': return 'TF';
    case 'pedestal_fan': return 'PF';
    case 'exhaust_fan': return 'EF';
    case 'wall_fan': return 'WF';
    case 'industrial_fan': return 'IF';
    default: return 'CF';
  }
}

async function nextSequenceRange(counterId: string, count: number): Promise<number> {
  const counter = await CounterModel.findOneAndUpdate(
    { _id: counterId },
    { $inc: { seq: count } },
    { upsert: true, new: true }
  ).lean();
  return counter.seq;
}

export interface ManufactureParams {
  productId: string;
  quantity: number;
  plantLocation?: string;
  assemblyLine?: string;
  inspectorName?: string;
  notes?: string;
  idempotencyKey?: string;
  actor?: string;
  actorRole?: string;
}

export async function manufactureProductBatch(params: ManufactureParams): Promise<{
  batch: ManufacturingBatch;
  units: ProductUnit[];
}> {
  const mongoReady = isDatabaseConnected();
  if (process.env.NODE_ENV === 'production' && !mongoReady) {
    throw new Error('Primary MongoDB database is unavailable in production.');
  }

  // Idempotency check to prevent duplicate manufacturing on retries/double-clicks
  if (mongoReady && params.idempotencyKey) {
    const existing = await IdempotencyModel.findOne({ key: params.idempotencyKey }).lean();
    if (existing && existing.response) {
      return existing.response as unknown as { batch: ManufacturingBatch; units: ProductUnit[] };
    }
  }

  const qty = Math.floor(Number(params.quantity));
  if (!Number.isInteger(qty) || qty < 1 || qty > 1000) {
    throw new Error('Quantity must be an integer between 1 and 1000.');
  }

  let product: any = null;
  if (mongoReady) {
    const filter = mongoose.isValidObjectId(params.productId)
      ? { $or: [{ id: params.productId }, { _id: params.productId }] }
      : { id: params.productId };
    product = await ProductModel.findOne(filter).lean();
  } else {
    product = db.getProductById(params.productId);
  }

  if (!product) {
    throw new Error(`Product "${params.productId}" not found.`);
  }

  const now = new Date();
  const yearMonth = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
  const day = String(now.getDate()).padStart(2, '0');
  const catCode = getCategoryCode(product.category);

  let batchSeq: number;
  let endUnitSeq: number;

  if (mongoReady) {
    // Initialize counters from existing counts if this is the first run
    const existingBatchCounter = await CounterModel.findById('batch_global').lean();
    if (!existingBatchCounter) {
      const existingBatches = await BatchModel.countDocuments();
      await CounterModel.findOneAndUpdate(
        { _id: 'batch_global' },
        { $setOnInsert: { seq: existingBatches } },
        { upsert: true }
      );
    }

    const unitCounterId = `unit_${catCode}`;
    const existingUnitCounter = await CounterModel.findById(unitCounterId).lean();
    if (!existingUnitCounter) {
      const existingUnits = await UnitModel.countDocuments({ category: product.category });
      await CounterModel.findOneAndUpdate(
        { _id: unitCounterId },
        { $setOnInsert: { seq: existingUnits } },
        { upsert: true }
      );
    }

    batchSeq = await nextSequenceRange('batch_global', 1);
    endUnitSeq = await nextSequenceRange(unitCounterId, qty);
  } else {
    batchSeq = db.getBatches().length + 1;
    endUnitSeq = db.getUnits().filter(u => u.category === product.category).length + qty;
  }

  const startUnitSeq = endUnitSeq - qty;
  const batchNumber = `GA-B${yearMonth}${day}-${String(batchSeq).padStart(3, '0')}`;
  const batchId = `batch-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

  const plantLocation = params.plantLocation?.trim() || 'Grand Air Main Plant #1 (Coimbatore)';
  const assemblyLine = params.assemblyLine?.trim() || 'Line 1 - Active Air Ceiling Fan Assembly';
  const inspectorName = params.inspectorName?.trim() || 'K. Rajesh (Lead QC Auditor)';
  const actor = params.actor || 'production';
  const actorRole = params.actorRole || 'production';

  const newUnits: ProductUnit[] = [];
  const unitIds: string[] = [];

  for (let i = 1; i <= qty; i++) {
    const seq = startUnitSeq + i;
    const serialNumber = `GA-${catCode}-${yearMonth}-B${String(batchSeq).padStart(2, '0')}-${String(seq).padStart(4, '0')}`;
    const vcode = generateToken();
    const uId = `unit-${serialNumber}-${crypto.randomBytes(3).toString('hex')}`;
    unitIds.push(uId);

    const qrPayload = serialNumber;
    const qrDataUrl = await QRCode.toDataURL(qrPayload, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 300,
      color: {
        dark: '#0f172a',
        light: '#ffffff'
      }
    });

    const warrantyMonths = Number(product.specs?.warrantyMonths) || 24;
    const expiry = new Date(now);
    expiry.setMonth(expiry.getMonth() + warrantyMonths);

    const unit: ProductUnit = {
      id: uId,
      serialNumber,
      batchId,
      batchNumber,
      productId: product.id,
      productName: product.name,
      modelNumber: product.modelNumber,
      category: product.category,
      manufacturingDate: now.toISOString(),
      plantLocation,
      inspectorName,
      qcPassed: false,
      qcStamp: 'AWAITING-QC',
      status: 'manufactured',
      verificationCode: vcode,
      qrPayload,
      qrDataUrl,
      specsSnapshot: {
        sweepMm: product.specs.sweepMm,
        rpm: product.specs.rpm,
        powerWatts: product.specs.powerWatts,
        color: product.specs.color,
        warrantyMonths
      },
      warrantyExpiryDate: expiry.toISOString(),
      electricianAmount: product.electricianAmount !== undefined ? Number(product.electricianAmount) : 50,
      notes: params.notes || `Batch ${batchNumber} production run`,
      statusHistory: [
        {
          status: 'manufactured',
          changedBy: actor,
          role: actorRole,
          reason: `Manufactured in batch ${batchNumber}`,
          timestamp: now.toISOString()
        }
      ],
      scannedCount: 0
    };

    newUnits.push(unit);
  }

  const batch: ManufacturingBatch = {
    id: batchId,
    batchNumber,
    productId: product.id,
    productName: product.name,
    category: product.category,
    quantity: qty,
    plantLocation,
    assemblyLine,
    inspectorName,
    status: 'completed',
    serialRangeStart: newUnits[0].serialNumber,
    serialRangeEnd: newUnits[newUnits.length - 1].serialNumber,
    createdAt: now.toISOString(),
    unitIds
  };

  if (mongoReady) {
    try {
      await UnitModel.insertMany(newUnits, { ordered: true });
      await BatchModel.create(batch);
      await ProductModel.updateOne(
        { id: product.id },
        {
          $inc: {
            totalManufactured: qty,
            inStock: qty
          }
        }
      );

      if (params.idempotencyKey) {
        await IdempotencyModel.create({
          key: params.idempotencyKey,
          operation: 'manufacture',
          response: { batch, units: newUnits }
        }).catch(() => {});
      }
    } catch (err) {
      // Compensating cleanup if batch or inventory update failed after insertMany
      await UnitModel.deleteMany({ batchId }).catch(() => {});
      await BatchModel.deleteOne({ id: batchId }).catch(() => {});
      throw err;
    }
  } else {
    // Development-only local JSON persistence
    db.addUnits(newUnits);
    db.addBatch(batch);
    db.updateProduct(product.id, {
      totalManufactured: (product.totalManufactured || 0) + qty,
      inStock: (product.inStock || 0) + qty
    });
  }

  return { batch, units: newUnits };
}
