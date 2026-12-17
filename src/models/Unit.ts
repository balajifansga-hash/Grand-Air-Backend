import mongoose, { Schema, Document } from 'mongoose';
import { ProductCategory, UnitStatus, StatusHistoryEntry } from '../types.js';

export interface IUnit extends Document {
  id: string;
  serialNumber: string;
  batchId: string;
  batchNumber: string;
  productId: string;
  productName: string;
  modelNumber: string;
  category: ProductCategory;
  manufacturingDate: string;
  plantLocation: string;
  inspectorName: string;
  qcPassed: boolean;
  qcStamp: string;
  status: UnitStatus;
  verificationCode: string;
  qrPayload: string;
  qrDataUrl?: string;
  specsSnapshot: {
    sweepMm: number;
    rpm: number;
    powerWatts: number;
    color: string;
    warrantyMonths: number;
  };
  warrantyExpiryDate: string;
  electricianAmount?: number;
  notes?: string;
  statusHistory?: StatusHistoryEntry[];
  scannedCount: number;
  lastScannedAt?: string;
  warrantyRegistration?: {
    customerName: string;
    customerPhone: string;
    customerEmail?: string;
    customerUpiId?: string;
    redeemAmount?: number;
    redeemStatus?: string;
    customerCity?: string;
    dealerName?: string;
    invoiceNumber?: string;
    registeredAt: string;
  };
  electricianClaim?: {
    electricianName: string;
    electricianPhone: string;
    electricianUpiId: string;
    amount: number;
    redeemAmount?: number;
    status: string;
    redeemStatus?: string;
    utrNumber?: string;
    claimedAt: string;
    approvedBy?: string;
    approvedAt?: string;
    paidBy?: string;
    paidAt?: string;
    rejectedBy?: string;
    rejectedAt?: string;
    rejectionReason?: string;
  };
}

const UnitSchema = new Schema<IUnit>({
  id: { type: String, required: true, unique: true, maxlength: 120 },
  serialNumber: { type: String, required: true, unique: true, index: true, maxlength: 64 },
  batchId: { type: String, required: true, index: true, maxlength: 100 },
  batchNumber: { type: String, required: true, index: true, maxlength: 64 },
  productId: { type: String, required: true, index: true, maxlength: 100 },
  productName: { type: String, required: true, maxlength: 200 },
  modelNumber: { type: String, required: true, maxlength: 100 },
  category: {
    type: String,
    enum: ['ceiling_fan', 'table_fan', 'pedestal_fan', 'exhaust_fan', 'wall_fan', 'industrial_fan'],
    default: 'ceiling_fan'
  },
  manufacturingDate: { type: String, required: true, maxlength: 64 },
  plantLocation: { type: String, default: 'Grand Air Main Plant #1 (Coimbatore)', maxlength: 150 },
  inspectorName: { type: String, default: 'K. Rajesh (Lead QC Auditor)', maxlength: 120 },
  qcPassed: { type: Boolean, default: true },
  qcStamp: { type: String, default: 'QC-PASSED-ISO9001', maxlength: 64 },
  status: {
    type: String,
    enum: ['manufactured', 'awaiting_qc', 'qc_passed', 'qc_failed', 'packaged', 'dispatched', 'sold', 'in_service'],
    default: 'manufactured',
    index: true
  },
  verificationCode: { type: String, required: true, maxlength: 32 },
  qrPayload: { type: String, required: true, maxlength: 256 },
  qrDataUrl: { type: String },
  specsSnapshot: {
    sweepMm: { type: Number, default: 1200, min: 100, max: 5000 },
    rpm: { type: Number, default: 370, min: 50, max: 5000 },
    powerWatts: { type: Number, default: 55, min: 1, max: 2000 },
    color: { type: String, default: 'Glossy Rich Brown / Black', maxlength: 100 },
    warrantyMonths: { type: Number, default: 24, min: 1, max: 120 }
  },
  warrantyExpiryDate: { type: String, required: true, maxlength: 64 },
  electricianAmount: { type: Number, default: 50, min: 0, max: 10000 },
  notes: { type: String, maxlength: 500 },
  statusHistory: [{
    status: { type: String, required: true },
    changedBy: { type: String, required: true, maxlength: 64 },
    role: { type: String, required: true, maxlength: 32 },
    reason: { type: String, maxlength: 300 },
    timestamp: { type: String, required: true }
  }],
  scannedCount: { type: Number, default: 0, min: 0 },
  lastScannedAt: { type: String, maxlength: 64 },
  warrantyRegistration: {
    customerName: { type: String, maxlength: 120 },
    customerPhone: { type: String, maxlength: 24, index: true },
    customerEmail: { type: String, maxlength: 254 },
    customerUpiId: { type: String, maxlength: 100 },
    redeemAmount: { type: Number, min: 0, max: 10000 },
    redeemStatus: { type: String, maxlength: 32 },
    customerCity: { type: String, maxlength: 100 },
    dealerName: { type: String, maxlength: 120 },
    invoiceNumber: { type: String, maxlength: 64 },
    registeredAt: { type: String, maxlength: 64 }
  },
  electricianClaim: {
    electricianName: { type: String, maxlength: 120 },
    electricianPhone: { type: String, maxlength: 24, index: true },
    electricianUpiId: { type: String, maxlength: 100 },
    amount: { type: Number, default: 50, min: 0, max: 10000 },
    redeemAmount: { type: Number, default: 50, min: 0, max: 10000 },
    status: { type: String, enum: ['pending', 'under_review', 'approved', 'processing', 'paid', 'rejected', 'failed'], default: 'pending' },
    redeemStatus: { type: String, enum: ['pending', 'under_review', 'approved', 'processing', 'paid', 'rejected', 'failed'], default: 'pending' },
    utrNumber: { type: String, maxlength: 64 },
    claimedAt: { type: String, maxlength: 64 },
    approvedBy: { type: String, maxlength: 64 },
    approvedAt: { type: String, maxlength: 64 },
    paidBy: { type: String, maxlength: 64 },
    paidAt: { type: String, maxlength: 64 },
    rejectedBy: { type: String, maxlength: 64 },
    rejectedAt: { type: String, maxlength: 64 },
    rejectionReason: { type: String, maxlength: 300 }
  }
}, { timestamps: true });

export const UnitModel = mongoose.model<IUnit>('Unit', UnitSchema);

