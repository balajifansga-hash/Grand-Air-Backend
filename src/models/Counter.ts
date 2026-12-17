import mongoose, { Schema, Document } from 'mongoose';

export interface ICounter extends Document<string> {
  _id: string;
  seq: number;
}

const CounterSchema = new Schema<ICounter>({
  _id: { type: String, required: true },
  seq: { type: Number, required: true, default: 0 }
});

export const CounterModel = mongoose.model<ICounter>('Counter', CounterSchema);

export interface IIdempotencyRecord extends Document {
  key: string;
  operation: string;
  response: Record<string, unknown>;
  createdAt: Date;
}

const IdempotencySchema = new Schema<IIdempotencyRecord>({
  key: { type: String, required: true, unique: true, maxlength: 128 },
  operation: { type: String, required: true, maxlength: 64 },
  response: { type: Schema.Types.Mixed, required: true },
  createdAt: { type: Date, default: Date.now, expires: 86400 }
});

export const IdempotencyModel = mongoose.model<IIdempotencyRecord>('IdempotencyRecord', IdempotencySchema);
