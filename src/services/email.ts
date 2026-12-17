import fs from 'fs';
import path from 'path';
import nodemailer from 'nodemailer';
import dotenv from 'dotenv';
import { isDatabaseConnected } from '../config/db.js';
import { EmailLogModel } from '../models/EmailLog.js';

dotenv.config();

export interface EmailRecord {
  id: string;
  recipientType: 'customer' | 'management';
  to: string;
  from: string;
  subject: string;
  html: string;
  serialNumber: string;
  customerName: string;
  sentAt: string;
  status: 'queued' | 'accepted' | 'delivered' | 'bounced' | 'failed';
  provider?: string;
  error?: string;
}

const EMAIL_LOG_FILE = path.resolve(process.cwd(), 'data', 'email_logs.json');

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim()) && email.length <= 254;
}

function getEmailCredentials() {
  const user = (process.env.EMAIL_USER || process.env.MANAGEMENT_EMAIL || '').trim();
  const pass = (process.env.EMAIL_PASS || process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  return { user, pass };
}

async function sendHttpsApiEmail(options: {
  from: string;
  to: string;
  subject: string;
  html: string;
}): Promise<{ success: boolean; provider?: string; error?: string }> {
  const brevoKey = process.env.BREVO_API_KEY?.trim();
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const senderEmail = process.env.EMAIL_USER?.trim() || 'noreply@grandair.in';

  if (brevoKey) {
    try {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': brevoKey,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          sender: { name: 'Grand Air Electronics', email: senderEmail },
          to: [{ email: options.to }],
          subject: options.subject,
          htmlContent: options.html
        }),
        signal: AbortSignal.timeout(8000)
      });
      if (res.ok) {
        return { success: true, provider: 'Brevo API' };
      }
      const errData: any = await res.json().catch(() => ({}));
      return { success: false, provider: 'Brevo API', error: errData?.message || res.statusText };
    } catch (e: any) {
      return { success: false, provider: 'Brevo API', error: e.message };
    }
  }

  if (resendKey) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: process.env.EMAIL_FROM || `Grand Air <${senderEmail}>`,
          to: [options.to],
          subject: options.subject,
          html: options.html
        }),
        signal: AbortSignal.timeout(8000)
      });
      if (res.ok) {
        return { success: true, provider: 'Resend API' };
      }
      const errData: any = await res.json().catch(() => ({}));
      return { success: false, provider: 'Resend API', error: errData?.message || res.statusText };
    } catch (e: any) {
      return { success: false, provider: 'Resend API', error: e.message };
    }
  }

  return { success: false, error: 'No HTTPS email API configured' };
}

async function sendNodemailerSmtp(options: {
  from: string;
  to: string;
  subject: string;
  html: string;
}): Promise<{ success: boolean; provider?: string; error?: string }> {
  const { user, pass } = getEmailCredentials();
  if (!user || !pass) {
    return { success: false, error: 'SMTP credentials are not configured in environment variables.' };
  }

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.SMTP_PORT) || 465,
    secure: (Number(process.env.SMTP_PORT) || 465) === 465,
    auth: { user, pass },
    tls: {
      minVersion: 'TLSv1.2',
      rejectUnauthorized: true
    },
    connectionTimeout: 10000,
    socketTimeout: 15000
  });

  try {
    await transporter.sendMail({
      from: options.from,
      to: options.to,
      subject: options.subject,
      html: options.html
    });
    return { success: true, provider: 'Nodemailer SMTPS' };
  } catch (err: any) {
    return { success: false, provider: 'Nodemailer SMTPS', error: err.message };
  }
}

async function sendUnifiedEmail(options: {
  from: string;
  to: string;
  subject: string;
  html: string;
}): Promise<{ success: boolean; provider?: string; error?: string }> {
  if (!isValidEmail(options.to)) {
    return { success: false, error: 'Invalid recipient email address' };
  }

  if (process.env.RESEND_API_KEY || process.env.BREVO_API_KEY) {
    const httpRes = await sendHttpsApiEmail(options);
    if (httpRes.success) return httpRes;
    if (process.env.RENDER) return httpRes;
  }

  return await sendNodemailerSmtp(options);
}

class EmailService {
  private emails: EmailRecord[] = [];

  constructor() {
    this.loadLogs();
  }

  private loadLogs() {
    try {
      if (fs.existsSync(EMAIL_LOG_FILE)) {
        const raw = fs.readFileSync(EMAIL_LOG_FILE, 'utf-8');
        this.emails = JSON.parse(raw);
      }
    } catch {
      this.emails = [];
    }
  }

  private async persistLog(record: EmailRecord) {
    this.emails.unshift(record);
    if (this.emails.length > 500) this.emails.length = 500;

    if (isDatabaseConnected()) {
      await EmailLogModel.create({
        id: record.id,
        recipientType: record.recipientType,
        to: record.to,
        from: record.from,
        subject: record.subject,
        serialNumber: record.serialNumber,
        customerName: record.customerName,
        sentAt: record.sentAt,
        status: record.status,
        provider: record.provider,
        error: record.error
      }).catch(() => {});
      return;
    }

    try {
      const dir = path.dirname(EMAIL_LOG_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(EMAIL_LOG_FILE, JSON.stringify(this.emails, null, 2), 'utf-8');
    } catch {
      // Ignore dev disk write errors
    }
  }

  public getEmails(): EmailRecord[] {
    return this.emails;
  }

  public async testEmailDelivery(targetEmail: string = process.env.MANAGEMENT_EMAIL || '') {
    if (!isValidEmail(targetEmail)) {
      return { success: false, error: 'Invalid or missing target email address' };
    }
    const safeTarget = escapeHtml(targetEmail);
    const sender = process.env.EMAIL_USER || process.env.MANAGEMENT_EMAIL || 'noreply@grandair.in';
    const html = `
      <div style="font-family: Arial, sans-serif; padding: 24px; border: 2px solid #2563eb; border-radius: 16px; max-width: 550px; margin: 0 auto; background: #ffffff;">
        <h2 style="color: #2563eb; margin: 0 0 12px;">Grand Air Email Dispatch Test</h2>
        <p style="color: #334155; font-size: 14px;">Target: ${safeTarget}</p>
        <p style="color: #64748b; font-size: 12px;">Timestamp: ${new Date().toISOString()}</p>
      </div>
    `;
    return await sendUnifiedEmail({
      from: sender,
      to: targetEmail,
      subject: `Grand Air Email Test - ${new Date().toISOString()}`,
      html
    });
  }

  public async sendDualWarrantyRegistrationEmails(params: {
    unit: any;
    registration: {
      customerName: string;
      customerPhone: string;
      customerEmail?: string;
      customerAddress?: string;
      customerCity?: string;
      registeredAt?: string;
    };
  }): Promise<{ customerEmail?: EmailRecord; managementEmail?: EmailRecord }> {
    const { unit, registration } = params;
    const now = new Date().toISOString();
    const sender = process.env.EMAIL_USER || 'noreply@grandair.in';
    const mgmtTargetEmail = (process.env.MANAGEMENT_EMAIL || '').trim();
    const result: { customerEmail?: EmailRecord; managementEmail?: EmailRecord } = {};

    // Only email customer if a valid customerEmail was genuinely provided (never invent one)
    if (registration.customerEmail && isValidEmail(registration.customerEmail)) {
      const custHtml = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px;">
          <h2 style="color: #1d4ed8;">Grand Air — 24-Month Warranty Activated</h2>
          <p>Dear <strong>${escapeHtml(registration.customerName)}</strong>,</p>
          <p>Your Grand Air product warranty has been activated.</p>
          <ul>
            <li><strong>Model:</strong> ${escapeHtml(unit.productName)}</li>
            <li><strong>Serial Number:</strong> ${escapeHtml(unit.serialNumber)}</li>
            <li><strong>Warranty Expiry:</strong> ${escapeHtml(new Date(unit.warrantyExpiryDate).toLocaleDateString())}</li>
          </ul>
        </div>
      `;
      const res = await sendUnifiedEmail({
        from: `Grand Air Care <${sender}>`,
        to: registration.customerEmail,
        subject: `Grand Air Warranty Activated [${unit.serialNumber}]`,
        html: custHtml
      });

      const custRecord: EmailRecord = {
        id: `email-cust-${Date.now()}`,
        recipientType: 'customer',
        to: registration.customerEmail,
        from: sender,
        subject: `Grand Air Warranty Activated [${unit.serialNumber}]`,
        html: custHtml,
        serialNumber: unit.serialNumber,
        customerName: registration.customerName,
        sentAt: now,
        status: res.success ? 'delivered' : 'failed',
        provider: res.provider,
        error: res.error
      };
      await this.persistLog(custRecord);
      result.customerEmail = custRecord;
    }

    if (mgmtTargetEmail && isValidEmail(mgmtTargetEmail)) {
      const mgmtHtml = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px;">
          <h2>New Warranty Registration</h2>
          <p><strong>Customer:</strong> ${escapeHtml(registration.customerName)} (${escapeHtml(registration.customerPhone)})</p>
          <p><strong>Address:</strong> ${escapeHtml(registration.customerAddress || registration.customerCity || 'N/A')}</p>
          <p><strong>Model:</strong> ${escapeHtml(unit.productName)}</p>
          <p><strong>Serial Number:</strong> ${escapeHtml(unit.serialNumber)}</p>
        </div>
      `;
      const res = await sendUnifiedEmail({
        from: `Grand Air System <${sender}>`,
        to: mgmtTargetEmail,
        subject: `[Admin] Warranty Registered: ${unit.serialNumber}`,
        html: mgmtHtml
      });

      const mgmtRecord: EmailRecord = {
        id: `email-mgmt-${Date.now()}`,
        recipientType: 'management',
        to: mgmtTargetEmail,
        from: sender,
        subject: `[Admin] Warranty Registered: ${unit.serialNumber}`,
        html: mgmtHtml,
        serialNumber: unit.serialNumber,
        customerName: registration.customerName,
        sentAt: now,
        status: res.success ? 'delivered' : 'failed',
        provider: res.provider,
        error: res.error
      };
      await this.persistLog(mgmtRecord);
      result.managementEmail = mgmtRecord;
    }

    return result;
  }
}

export const emailService = new EmailService();
