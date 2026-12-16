import mongoose, { Schema, Document } from 'mongoose';
import { ProductCategory } from '../types.js';

export interface IBatch extends Document {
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

const BatchSchema = new Schema<IBatch>({
  id: { type: String, required: true, unique: true, maxlength: 100 },
  batchNumber: { type: String, required: true, unique: true, maxlength: 64 },
  productId: { type: String, required: true, index: true, maxlength: 100 },
  productName: { type: String, required: true, maxlength: 200 },
  category: {
    type: String,
    enum: ['ceiling_fan', 'table_fan', 'pedestal_fan', 'exhaust_fan', 'wall_fan', 'industrial_fan'],
    default: 'ceiling_fan'
  },
  quantity: { type: Number, required: true, min: 1, max: 1000 },
  plantLocation: { type: String, default: 'Grand Air Main Plant #1 (Coimbatore)', maxlength: 150 },
  assemblyLine: { type: String, default: 'Line 1 - Active Air Ceiling Fan Assembly', maxlength: 150 },
  inspectorName: { type: String, default: 'K. Rajesh (Lead QC Auditor)', maxlength: 120 },
  status: { type: String, enum: ['completed', 'in_progress', 'cancelled'], default: 'completed', index: true },
  serialRangeStart: { type: String, required: true, maxlength: 64 },
  serialRangeEnd: { type: String, required: true, maxlength: 64 },
  unitIds: [{ type: String, maxlength: 120 }]
}, { timestamps: true });

export const BatchModel = mongoose.model<IBatch>('Batch', BatchSchema);

