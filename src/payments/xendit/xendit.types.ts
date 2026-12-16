export interface XenditPaymentRequestSnapshot {
  paymentRequestId: string;
  businessId: string;
  referenceId: string;
  type: string;
  country: string;
  currency: string;
  requestAmount: number;
  captureMethod: string;
  channelCode: string;
  status: string;
  expiresAt: Date | null;
  qrString: string | null;
}

export type XenditCreateResult =
  | {
      kind: 'created';
      providerRequestId: string;
      qrString: string;
      expiresAt: Date;
    }
  | { kind: 'rejected'; httpStatus: number }
  | { kind: 'uncertain'; providerRequestId: string | null };

export type XenditLookupResult =
  | { kind: 'found'; snapshot: XenditPaymentRequestSnapshot }
  | { kind: 'notFound' }
  | { kind: 'transient' };
