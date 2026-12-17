import { z } from 'zod';

export const SERIAL_NUMBER_REGEX = /^GA-[A-Z0-9]{2,4}-\d{6}-B\d{2,4}-\d{3,5}$/i;
export const PHONE_REGEX = /^\+?[0-9]{10,15}$/;
export const UPI_ID_REGEX = /^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z0-9]{2,32}$/;

export function extractSerialNumber(raw: string): string {
  const decoded = decodeURIComponent(String(raw || '')).trim();
  const match = decoded.match(/GA-[A-Z0-9]{2,4}-\d{6}-B\d{2,4}-\d{3,5}/i);
  return match ? match[0].toUpperCase() : decoded.toUpperCase();
}

export const ProductSpecsSchema = z.object({
  sweepMm: z.number().int().min(100).max(5000).optional(),
  bladeCount: z.number().int().min(1).max(12).optional(),
  motorType: z.string().trim().min(1).max(150).optional(),
  rpm: z.number().int().min(50).max(5000).optional(),
  powerWatts: z.number().min(1).max(2000).optional(),
  airDeliveryCmm: z.number().min(1).max(5000).optional(),
  voltage: z.string().trim().max(64).optional(),
  color: z.string().trim().max(100).optional(),
  hasRemote: z.boolean().optional(),
  warrantyMonths: z.number().int().min(1).max(120).optional()
});

export const CreateProductSchema = z.object({
  name: z.string().trim().min(2).max(200),
  category: z.enum(['ceiling_fan', 'table_fan', 'pedestal_fan', 'exhaust_fan', 'wall_fan', 'industrial_fan']),
  sku: z.string().trim().min(2).max(64).optional(),
  modelNumber: z.string().trim().min(2).max(100).optional(),
  description: z.string().trim().max(1000).optional(),
  price: z.number().min(0).max(1000000).optional(),
  electricianAmount: z.number().min(0).max(10000).optional(),
  imageUrl: z.string().trim().max(500).optional(),
  specs: ProductSpecsSchema.optional(),
  status: z.enum(['active', 'draft', 'discontinued']).optional()
});

export const UpdateProductSchema = z.object({
  name: z.string().trim().min(2).max(200).optional(),
  category: z.enum(['ceiling_fan', 'table_fan', 'pedestal_fan', 'exhaust_fan', 'wall_fan', 'industrial_fan']).optional(),
  sku: z.string().trim().min(2).max(64).optional(),
  modelNumber: z.string().trim().min(2).max(100).optional(),
  description: z.string().trim().max(1000).optional(),
  electricianAmount: z.number().min(0).max(10000).optional(),
  imageUrl: z.string().trim().max(500).optional(),
  specs: ProductSpecsSchema.optional(),
  status: z.enum(['active', 'draft', 'discontinued']).optional()
}).strict();

export const ManufactureBatchSchema = z.object({
  productId: z.string().trim().min(1).max(100),
  quantity: z.number().int().min(1).max(1000),
  plantLocation: z.string().trim().max(150).optional(),
  assemblyLine: z.string().trim().max(150).optional(),
  inspectorName: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().trim().max(128).optional()
}).strict();

export const UpdateUnitStatusSchema = z.object({
  status: z.enum([
    'manufactured',
    'awaiting_qc',
    'qc_passed',
    'qc_failed',
    'packaged',
    'dispatched',
    'sold',
    'in_service'
  ]),
  notes: z.string().trim().max(500).optional(),
  reason: z.string().trim().max(300).optional()
}).strict();

export const RegisterWarrantySchema = z.object({
  customerName: z.string().trim().min(2).max(120),
  customerPhone: z.string().trim().regex(PHONE_REGEX, 'Valid 10-15 digit mobile number is required'),
  customerEmail: z.string().trim().email().max(254).optional().or(z.literal('')),
  customerAddress: z.string().trim().max(300).optional(),
  customerCity: z.string().trim().max(100).optional(),
  dealerName: z.string().trim().max(120).optional(),
  invoiceNumber: z.string().trim().max(64).optional()
});

export const ClaimCashbackSchema = z.object({
  electricianName: z.string().trim().min(2).max(120),
  electricianPhone: z.string().trim().regex(PHONE_REGEX, 'Valid 10-15 digit mobile number is required'),
  electricianUpiId: z
    .string()
    .trim()
    .refine(
      (val) => UPI_ID_REGEX.test(val) || PHONE_REGEX.test(val),
      'Valid UPI ID (e.g. name@upi) or 10-digit UPI mobile number is required'
    )
});

export const MarkCashbackPaidSchema = z.object({
  utrNumber: z.string().trim().min(6).max(64).regex(/^[A-Za-z0-9\-_]+$/, 'Invalid bank/UPI reference format')
}).strict();

export const RejectCashbackSchema = z.object({
  reason: z.string().trim().min(3).max(300)
}).strict();
