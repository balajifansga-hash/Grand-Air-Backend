import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { db } from '../data/db.js';
import { isDatabaseConnected } from '../config/db.js';
import { ProductModel } from '../models/Product.js';
import { requireAdmin, requireRole } from '../middleware/auth.js';
import { CreateProductSchema, UpdateProductSchema } from '../validation/schemas.js';

export const productsRouter = Router();

// GET all products
productsRouter.get('/', requireRole('admin', 'management', 'production', 'quality_control'), async (_req: Request, res: Response) => {
  try {
    if (isDatabaseConnected()) {
      const mongoProducts = await ProductModel.find().lean();
      const normalized = mongoProducts.map((p: any) => ({
        ...p,
        id: p.id || String(p._id)
      }));
      return res.json({ success: true, count: normalized.length, data: normalized });
    }
    const products = db.getProducts();
    res.json({ success: true, count: products.length, data: products });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET single product
productsRouter.get('/:id', requireRole('admin', 'management', 'production', 'quality_control'), async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    if (isDatabaseConnected()) {
      const product = await ProductModel.findOne({ id }).lean();
      if (product) {
        return res.json({ success: true, data: product });
      }
    }
    const product = db.getProductById(id);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }
    res.json({ success: true, data: product });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST new product
productsRouter.post('/', requireRole('admin', 'production'), async (req: Request, res: Response) => {
  try {
    const parsed = CreateProductSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid product payload'
      });
    }
    const { name, category, sku, modelNumber, description, price, electricianAmount, imageUrl, specs, status } = parsed.data;

    const payload = {
      name,
      category,
      sku: sku || `GA-${category.substring(0, 2).toUpperCase()}-${Date.now().toString().slice(-4)}`,
      modelNumber: modelNumber || `GA-MODEL-${Date.now().toString().slice(-4)}`,
      description: description || '',
      price: Number(price) || 0,
      electricianAmount: electricianAmount !== undefined ? Number(electricianAmount) : 50,
      imageUrl: imageUrl || '/active-air-fan.jpg',
      specs: {
        sweepMm: specs?.sweepMm ?? 1200,
        bladeCount: specs?.bladeCount ?? 3,
        motorType: specs?.motorType ?? 'Heavy Duty 100% Copper Winding Motor',
        rpm: specs?.rpm ?? 370,
        powerWatts: specs?.powerWatts ?? 55,
        airDeliveryCmm: specs?.airDeliveryCmm ?? 270,
        voltage: specs?.voltage ?? '220V - 240V ~ 50Hz',
        color: specs?.color ?? 'Glossy Rich Brown / Black',
        hasRemote: specs?.hasRemote ?? false,
        warrantyMonths: specs?.warrantyMonths ?? 24
      },
      status: status || 'active'
    };

    const newProduct = db.addProduct(payload);

    if (isDatabaseConnected()) {
      await ProductModel.create(newProduct);
    }

    res.status(201).json({ success: true, message: 'Product created successfully', data: newProduct });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT update product (Zod strict schema + allowlisted fields to prevent mass assignment)
productsRouter.put('/:id', requireRole('admin', 'production'), async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id).trim();
    const parsed = UpdateProductSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid or unexpected fields in update payload'
      });
    }
    const safeUpdates = parsed.data;
    if (Object.keys(safeUpdates).length === 0) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'No valid updatable fields provided' });
    }
    let updated: any = null;

    if (isDatabaseConnected()) {
      const filter = mongoose.isValidObjectId(id) ? { $or: [{ id }, { _id: id }] } : { id };
      const mongoUpdated = await ProductModel.findOneAndUpdate(
        filter,
        { $set: safeUpdates },
        { new: true, runValidators: true }
      ).lean();
      if (mongoUpdated) {
        updated = mongoUpdated;
      }
    }

    const localUpdated = db.updateProduct(id, safeUpdates as any);
    if (!updated) {
      updated = localUpdated;
    }

    if (!updated) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    res.json({ success: true, message: 'Product updated successfully', data: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// DELETE product
productsRouter.delete('/:id', requireAdmin, async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    if (isDatabaseConnected()) {
      const filter = mongoose.isValidObjectId(id) ? { $or: [{ id }, { _id: id }] } : { id };
      await ProductModel.deleteOne(filter);
    }
    db.deleteProduct(id);
    res.json({ success: true, message: 'Product deleted from catalog' });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});
