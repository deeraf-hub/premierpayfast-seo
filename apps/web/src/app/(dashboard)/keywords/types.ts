// Response shapes of the keywords API (apps/api/src/modules/keywords).

export interface ScoreComponent {
  key: string;
  label: string;
  weight: number;
  available: boolean;
  value: number | null;
  input: string;
}

export interface KeywordDto {
  id: number;
  keyword: string;
  intent: string | null;
  intentSource: string | null;
  volume: number | null;
  difficulty: number | null;
  cpc: number | null;
  cpcCurrency: string | null;
  competition: number | null;
  volumeSource: string | null;
  dataAvailable: { volume: boolean; difficulty: boolean; cpc: boolean; ranking: boolean };
  clusterId: number | null;
  clusterName: string | null;
  product: string | null;
  targetUrl: string | null;
  recommendedUrl: string | null;
  businessRelevance: number | null;
  opportunityScore: number | null;
  priority: string | null;
  scoreBreakdown: { coverage: number; confidence: string; provisional: boolean; missing: string[]; components: ScoreComponent[] };
  isTracked: boolean;
  isBranded: boolean;
  isSeed: boolean;
  source: string;
  sourceLabel: string;
  notes: string | null;
  currentPosition: number | null;
  previousPosition: number | null;
  positionChange: number | null;
  positionSource: string | null;
  positionLabel: string | null;
  currentUrl: string | null;
  gsc: { clicks: number | null; impressions: number | null; ctr: number | null; position: number | null } | null;
  lastEnrichedAt: string | null;
  lastRankCheckAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DataSourceState {
  module: string;
  source: string;
  lastSyncAt: string | null;
  lastError: string | null;
  meta: Record<string, unknown>;
}

export interface KeywordList {
  items: KeywordDto[];
  total: number;
  page: number;
  pageSize: number;
  dataSource: DataSourceState;
  integrations: { dataforseo: boolean; gscData: boolean };
  scoringMethod: string;
}

export interface KeywordSummary {
  total: number;
  tracked: number;
  withVolume: number;
  withDifficulty: number;
  top3: number;
  top10: number;
  highPriority: number;
  unclustered: number;
  totalVolume: number | null;
  totalVolumeNote: string | null;
  bySource: Array<{ source: string; label: string; count: number }>;
  byProduct: Array<{ product: string | null; count: number }>;
  byIntent: Array<{ intent: string | null; count: number }>;
  dataSource: DataSourceState;
}

export interface ClusterDto {
  id: number;
  name: string;
  product: string | null;
  description: string | null;
  createdAt: string;
  keywords: number;
  tracked: number;
  withVolume: number;
  totalVolume: number | null;
  avgOpportunityScore: number | null;
  avgPosition: number | null;
}

export interface ScoringDoc {
  method: {
    name: string;
    formula: string;
    components: Array<{ key: string; weight: number; value: string }>;
    priority: string;
    notes: string;
  };
  clusterRules: Array<{ cluster: string; product: string | null; pattern: string }>;
  sources: Record<string, string>;
}

export interface KeywordDetail extends KeywordDto {
  history: Array<{ check_date: string; checked_at: string; position: number | null; url: string | null; source: string; device: string; serp_features: string[]; competitors: Array<{ domain: string; position: number; url: string }> }>;
  competitorPositions: Array<{ name: string; domain: string; position: number | null; url: string | null; volume: number | null; checked_at: string }>;
}

export const PRODUCTS = [
  { key: "onecheckout", name: "OneCheckout" },
  { key: "paypos", name: "PayPOS" },
  { key: "paylink", name: "PayLink" },
  { key: "1bill", name: "1Bill" },
  { key: "raastpay", name: "RaastPay" },
];

export const INTENTS = ["informational", "commercial", "transactional", "navigational"];

export function productName(key: string | null | undefined): string {
  return PRODUCTS.find((p) => p.key === key)?.name ?? (key || "—");
}
