export type InvestmentPosition = {
  symbol: string;
  assetClass: string;
  marketValue?: number;
  currency?: string;
};

export type InvestmentActivity = {
  id: string;
  symbol: string | null;
  type: 'BUY' | 'SELL' | 'DEPOSIT' | 'WITHDRAWAL' | 'OTHER';
  time: string;
  quantity?: number;
  price?: number;
  currency?: string;
};

export type AccountValuation = {
  id: string;
  amount: number;
  currency: string;
  transactionsThrough: string | null;
};

export type InvestmentSnapshot = {
  updatedAt: string;
  positions: InvestmentPosition[];
  activities: InvestmentActivity[];
  /** Private, internal observations used only to calculate portfolio performance. */
  valuations?: AccountValuation[];
  performance?: {
    changePercent: number;
    periodStart: string;
    periodEnd: string;
    topContributorSymbol?: string;
    confirmed?: true;
  };
};

export type ProviderCredentials = { userId: string; userSecret: string };
export type ProviderConnection = {
  id: string;
  name: string;
  readOnly: boolean;
  disabled: boolean;
  createdAt?: string;
};

export interface InvestmentProvider {
  register(userId: string): Promise<ProviderCredentials>;
  start(credentials: ProviderCredentials, callback: string, reconnect?: string): Promise<string>;
  list(credentials: ProviderCredentials): Promise<ProviderConnection[]>;
  disconnect(credentials: ProviderCredentials, connectionId: string): Promise<void>;
  refresh?(credentials: ProviderCredentials, connectionId: string, signal: AbortSignal): Promise<void>;
  snapshot(credentials: ProviderCredentials, connectionId: string, signal: AbortSignal): Promise<{
    snapshot: InvestmentSnapshot | null;
    pending: boolean;
  }>;
}

/** Callers may expose this fixed message, never raw provider/storage exceptions. */
export class InvestmentError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'InvestmentError';
  }
}
