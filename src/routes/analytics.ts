import { Router, Request, Response } from 'express';
import { db } from '../data/db.js';
import { isDatabaseConnected } from '../config/db.js';
import { ProductModel } from '../models/Product.js';
import { BatchModel } from '../models/Batch.js';
import { UnitModel } from '../models/Unit.js';
import { ProductCategory } from '../types.js';
import { requireRole } from '../middleware/auth.js';

export const analyticsRouter = Router();

analyticsRouter.get('/', requireRole('admin', 'management', 'production', 'quality_control'), async (_req: Request, res: Response) => {
  try {
    if (isDatabaseConnected()) {
      const nowIso = new Date().toISOString();
      const [productsCount, batchesCount, agg] = await Promise.all([
        ProductModel.countDocuments(),
        BatchModel.countDocuments(),
        UnitModel.aggregate([
          {
            $group: {
              _id: '$category',
              total: { $sum: 1 },
              activeWarranty: {
                $sum: {
                  $cond: [{ $gt: ['$warrantyExpiryDate', nowIso] }, 1, 0]
                }
              },
              passedQc: {
                $sum: { $cond: ['$qcPassed', 1, 0] }
              }
            }
          }
        ])
      ]);

      const categoryBreakdown: Record<ProductCategory, number> = {
        ceiling_fan: 0,
        table_fan: 0,
        pedestal_fan: 0,
        exhaust_fan: 0,
        wall_fan: 0,
        industrial_fan: 0
      };

      let totalUnits = 0;
      let activeWarranty = 0;
      let passedQc = 0;

      for (const row of agg) {
        const cat = row._id as ProductCategory;
        if (cat in categoryBreakdown) {
          categoryBreakdown[cat] = row.total;
        }
        totalUnits += row.total;
        activeWarranty += row.activeWarranty;
        passedQc += row.passedQc;
      }

      const qcPassRate = totalUnits > 0 ? Math.round((passedQc / totalUnits) * 100) : 100;

      return res.json({
        success: true,
        data: {
          totalProducts: productsCount,
          totalUnitsManufactured: totalUnits,
          totalBatches: batchesCount,
          activeWarrantyCount: activeWarranty,
          qcPassRate,
          categoryBreakdown
        }
      });
    }

    const summary = db.getAnalytics();
    res.json({ success: true, data: summary });
  } catch (err: any) {
    res.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: err.message });
  }
});
