// Shared types for revocable Live Share Links (/share/:token) and in-browser signing.
// Pure TypeScript: imported by both the browser app and the /api/share serverless function.

export type ShareTargetKind = 'package' | 'invoice' | 'budget';

export interface SharePageItem {
  title: string;
  html: string;
  pdf?: string; // Frozen PDF bytes (base64). Older links carry HTML only.
}

export interface SharePayload {
  companyName: string;
  companyLicense?: string;
  jobName: string;
  documentKind: string;
  documentNumber?: string;
  pages: SharePageItem[];
  invoiceTotal?: number;
  budgetId?: string;
}

export type ShareSignature =
  | { mode: 'typed'; text: string }
  | { mode: 'drawn'; dataUrl: string };

export interface ShareLivePayment {
  id: string;
  date: string;
  amount: number;
  method: string;
  reference: string;
}

export interface ShareLinkRow {
  id: string;
  company_id: string;
  target_kind: ShareTargetKind;
  target_id: string;
  job_id: string;
  title: string;
  recipient_name: string;
  recipient_email: string;
  allow_sign: boolean;
  signed_at: string | null;
  signed_by: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublicShareView {
  id: string;
  targetKind: ShareTargetKind;
  targetId: string;
  title: string;
  recipientName: string;
  allowSign: boolean;
  payload: SharePayload;
  livePayments: ShareLivePayment[];
  liveStatus: string | null;
  signedAt: string | null;
  signedBy: string | null;
  signatureData: ShareSignature | null;
  createdAt: string;
  expiresAt: string | null;
}

export interface ShareSignReply {
  signedAt: string;
  signedBy: string;
  approvedBudgetId: string | null;
}
