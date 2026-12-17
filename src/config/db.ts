import mongoose from 'mongoose';
import dns from 'node:dns';
import dotenv from 'dotenv';
import { ProductModel } from '../models/Product.js';
import { db as fileDb } from '../data/db.js';

dotenv.config();

// Optional DNS override for environments where local ISP DNS struggles with SRV lookups
if (process.env.USE_PUBLIC_DNS === 'true') {
  try {
    dns.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);
  } catch {
    // Ignore DNS override errors
  }
}

let isMongoConnected = false;
let listenersRegistered = false;

function isProductionEnv(): boolean {
  return process.env.NODE_ENV === 'production';
}

function validateMongoUri(rawUri: string | undefined): string | null {
  if (!rawUri) return null;
  const uri = rawUri.trim();
  if (!uri) return null;
  if (!/^mongodb(\+srv)?:\/\//i.test(uri)) {
    return null;
  }
  if (uri.includes('<db_password>') || uri.includes('<username>') || uri.includes('<password>')) {
    return null;
  }
  return uri;
}

function getSafeClusterLabel(uri: string): string {
  try {
    const atIndex = uri.indexOf('@');
    if (atIndex === -1) return 'MongoDB Instance';
    return uri.slice(atIndex + 1).split('/')[0].split('?')[0] || 'Atlas Cluster';
  } catch {
    return 'MongoDB Cluster';
  }
}

export const connectMongoDB = async (): Promise<boolean> => {
  if (process.env.SKIP_MONGO === 'true' && !isProductionEnv()) {
    console.warn('ℹ️ [TEST] SKIP_MONGO=true — using isolated local dev store.');
    return false;
  }

  const uri = validateMongoUri(process.env.MONGODB_URI);

  if (!uri) {
    if (isProductionEnv()) {
      console.error('❌ [FATAL] Valid MONGODB_URI environment variable is required in production.');
      throw new Error('Missing or invalid MONGODB_URI in production environment.');
    }
    console.warn('ℹ️ [DEV] No valid MONGODB_URI found. Running with local JSON development fallback.');
    return false;
  }

  try {
    console.log('⏳ Connecting to MongoDB Atlas...');

    if (!listenersRegistered) {
      listenersRegistered = true;

      mongoose.connection.on('connected', () => {
        isMongoConnected = true;
      });

      mongoose.connection.on('reconnected', () => {
        isMongoConnected = true;
        console.log('🔄 MongoDB Atlas reconnected.');
      });

      mongoose.connection.on('error', (err) => {
        console.error('⚠️ MongoDB Atlas runtime error:', err.message);
      });

      mongoose.connection.on('disconnected', () => {
        isMongoConnected = false;
        if (isProductionEnv()) {
          console.error('❌ MongoDB Atlas disconnected in production!');
        } else {
          console.warn('⚠️ [DEV] MongoDB Atlas disconnected.');
        }
      });
    }

    const isSrv = uri.startsWith('mongodb+srv://');
    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 10000,
      socketTimeoutMS: 45000,
      maxPoolSize: 20,
      minPoolSize: 2,
      retryWrites: true,
      ...(isSrv ? { tls: true } : {})
    });

    isMongoConnected = true;
    const clusterHost = getSafeClusterLabel(uri);
    console.log('=======================================================');
    console.log('🍃 MongoDB Atlas Connected Successfully!');
    console.log(`📦 Cluster: ${clusterHost} (TLS enabled)`);
    console.log('=======================================================');

    const productCount = await ProductModel.countDocuments();
    if (productCount === 0) {
      console.log('📦 Seeding default Active Air Ceiling Fan models into MongoDB Atlas...');
      const defaultProducts = fileDb.getProducts();
      for (const p of defaultProducts) {
        await ProductModel.create(p);
      }
    }
    console.log(`✅ MongoDB Atlas Ready (${await ProductModel.countDocuments()} products in catalog)`);
    return true;
  } catch (err: any) {
    isMongoConnected = false;
    console.error('❌ MongoDB Atlas Connection Error:', err.message);
    if (isProductionEnv()) {
      console.error('❌ [FATAL] Refusing to start without MongoDB connection in production.');
      throw err;
    }
    console.warn('⚠️ [DEV] Falling back to local disk storage for development only.');
    return false;
  }
};

export const disconnectMongoDB = async (): Promise<void> => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    isMongoConnected = false;
  }
};

export const isDatabaseConnected = (): boolean => {
  return isMongoConnected && mongoose.connection.readyState === 1;
};
