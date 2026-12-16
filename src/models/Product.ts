import mongoose, { Schema, Document } from 'mongoose';
import { ProductSpecs, ProductCategory, ProductStatus } from '../types.js';

export interface IProduct extends Document {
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

const ProductSchema = new Schema<IProduct>({
  id: { type: String, required: true, unique: true, maxlength: 100 },
  sku: { type: String, required: true, unique: true, maxlength: 64 },
  modelNumber: { type: String, required: true, maxlength: 100 },
  name: { type: String, required: true, maxlength: 200 },
  category: {
    type: String,
    required: true,
    enum: ['ceiling_fan', 'table_fan', 'pedestal_fan', 'exhaust_fan', 'wall_fan', 'industrial_fan'],
    default: 'ceiling_fan'
  },
  description: { type: String, default: '', maxlength: 1000 },
  price: { type: Number, default: 0, min: 0, max: 1000000 },
  electricianAmount: { type: Number, default: 50, min: 0, max: 10000 },
  imageUrl: { type: String, default: '/active-air-fan.jpg', maxlength: 500 },
  specs: {
    sweepMm: { type: Number, required: true, default: 1200, min: 100, max: 5000 },
    bladeCount: { type: Number, default: 3, min: 1, max: 12 },
    motorType: { type: String, default: 'Heavy Duty 100% Copper Winding Motor', maxlength: 150 },
    rpm: { type: Number, default: 370, min: 50, max: 5000 },
    powerWatts: { type: Number, default: 55, min: 1, max: 2000 },
    airDeliveryCmm: { type: Number, default: 270, min: 1, max: 5000 },
    voltage: { type: String, default: '220-240V, 50Hz', maxlength: 64 },
    color: { type: String, default: 'Glossy Rich Brown / Black', maxlength: 100 },
    hasRemote: { type: Boolean, default: false },
    warrantyMonths: { type: Number, default: 24, min: 1, max: 120 }
  },
  status: { type: String, enum: ['active', 'draft', 'discontinued'], default: 'active', index: true },
  totalManufactured: { type: Number, default: 0, min: 0 },
  inStock: { type: Number, default: 0, min: 0 }
}, { timestamps: true });

export const ProductModel = mongoose.model<IProduct>('Product', ProductSchema);

