export type ProductCategory = 
  | 'ceiling_fan'
  | 'table_fan'
  | 'pedestal_fan'
  | 'exhaust_fan'
  | 'wall_fan'
  | 'industrial_fan';

export type ProductStatus = 'active' | 'draft' | 'discontinued';

export interface ProductSpecs {
  sweepMm: number;
  bladeCount: number;
  motorType: string;
  rpm: number;
  powerWatts: number;
  airDeliveryCmm: number;
  voltage: string;
  color: string;
  hasRemote: boolean;
  warrantyMonths: number;
}

export interface Product {
  id: string;
  sku: string;
  modelNumber: string;
  name: string;
  category: ProductCategory;
  description: string;
  price?: number;
  electricianAmount?: number;
  imageUrl: string;
  specs: ProductSpecs;
  status: ProductStatus;
  totalManufactured: number;
  inStock: number;
  createdAt: string;
  updatedAt: string;
}

export type UnitStatus = 
  | 'manufactured' 
  | 'awaiting_qc'
  | 'qc_passed' 
  | 'qc_failed'
  | 'packaged' 
  | 'dispatched' 
  | 'sold' 
  | 'in_service';

export interface StatusHistoryEntry {
  status: UnitStatus;
  changedBy: string;
  role: string;
  reason?: string;
  timestamp: string;
}

export type CashbackStatus =
  | 'pending'
  | 'under_review'
  | 'approved'
  | 'processing'
  | 'paid'
  | 'rejected'
  | 'failed';

export interface WarrantyRegistration {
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
}

export interface ElectricianClaim {
  electricianName: string;
  electricianPhone: string;
  electricianUpiId: string;
  amount: number;
  redeemAmount?: number;
  status: CashbackStatus | string;
  redeemStatus?: CashbackStatus | string;
  utrNumber?: string;
  claimedAt: string;
  approvedBy?: string;
  approvedAt?: string;
  paidBy?: string;
  paidAt?: string;
  rejectedBy?: string;
  rejectedAt?: string;
  rejectionReason?: string;
}

export interface ProductUnit {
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
  qrDataUrl?: string; // Base64 PNG generated on server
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
  warrantyRegistration?: WarrantyRegistration;
  electricianClaim?: ElectricianClaim;
}

export interface ManufacturingBatch {
  id: string;
  batchNumber: string;
  productId: string;
  productName: string;
  category: ProductCategory;
  quantity: number;
  plantLocation: string;
  assemblyLine: string;
  inspectorName: string;
  status: 'completed' | 'in_progress' | 'cancelled';
  serialRangeStart: string;
  serialRangeEnd: string;
  createdAt: string;
  unitIds: string[];
}

export interface AnalyticsSummary {
  totalProducts: number;
  totalUnitsManufactured: number;
  totalBatches: number;
  activeWarrantyCount: number;
  qcPassRate: number;
  categoryBreakdown: Record<ProductCategory, number>;
}

