import mongoose, { Schema, Document } from 'mongoose';

export interface IEmailLog extends Document {
  id: string;
  recipientType: 'customer' | 'management';
  to: string;
  from: string;
  subject: string;
  serialNumber: string;
  customerName: string;
  sentAt: string;
  status: 'queued' | 'accepted' | 'delivered' | 'bounced' | 'failed';
  provider?: string;
  error?: string;
}

const EmailLogSchema = new Schema<IEmailLog>({
  id: { type: String, required: true, unique: true, maxlength: 100 },
  recipientType: { type: String, enum: ['customer', 'management'], required: true },
  to: { type: String, required: true, maxlength: 254 },
  from: { type: String, required: true, maxlength: 254 },
  subject: { type: String, required: true, maxlength: 300 },
  serialNumber: { type: String, required: true, index: true, maxlength: 64 },
  customerName: { type: String, required: true, maxlength: 120 },
  sentAt: { type: String, required: true },
  status: { type: String, enum: ['queued', 'accepted', 'delivered', 'bounced', 'failed'], default: 'queued' },
  provider: { type: String, maxlength: 64 },
  error: { type: String, maxlength: 500 }
}, { timestamps: true });

export const EmailLogModel = mongoose.model<IEmailLog>('EmailLog', EmailLogSchema);
