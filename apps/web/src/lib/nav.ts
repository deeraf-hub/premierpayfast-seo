import {
  Activity,
  BarChart3,
  Bot,
  CalendarDays,
  ClipboardCheck,
  FileBarChart,
  FileText,
  Gauge,
  LayoutDashboard,
  Link2,
  ListChecks,
  Package,
  PlugZap,
  Search,
  Settings,
  Sparkles,
  Swords,
  TrendingUp,
  Workflow,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Module key used by the data-source registry, for the "live / not connected" dot. */
  module?: string;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  {
    label: "Overview",
    items: [{ href: "/", label: "Executive Overview", icon: LayoutDashboard }],
  },
  {
    label: "Search performance",
    items: [
      { href: "/technical-audit", label: "Technical SEO Audit", icon: ClipboardCheck, module: "crawler" },
      { href: "/keywords", label: "Keyword Research", icon: Search, module: "keywords" },
      { href: "/rank-tracker", label: "Rank Tracker", icon: TrendingUp, module: "ranks" },
      { href: "/competitors", label: "Competitor Intelligence", icon: Swords, module: "competitors" },
      { href: "/products", label: "Product SEO", icon: Package, module: "products" },
      { href: "/search-console", label: "Google Search Console", icon: BarChart3, module: "gsc" },
      { href: "/analytics", label: "Google Analytics", icon: Activity, module: "ga4" },
    ],
  },
  {
    label: "Content & authority",
    items: [
      { href: "/content", label: "Content Intelligence", icon: FileText, module: "content" },
      { href: "/calendar", label: "Content Calendar", icon: CalendarDays, module: "calendar" },
      { href: "/backlinks", label: "Backlink Monitor", icon: Link2, module: "backlinks" },
      { href: "/performance", label: "Website Performance", icon: Gauge, module: "performance" },
      { href: "/ai-visibility", label: "AI Search Visibility", icon: Sparkles, module: "ai-visibility" },
      { href: "/assistant", label: "AI SEO Assistant", icon: Bot },
    ],
  },
  {
    label: "Operations",
    items: [
      { href: "/tasks", label: "Tasks & Recommendations", icon: ListChecks },
      { href: "/automation", label: "Automation Center", icon: Workflow },
      { href: "/reports", label: "Reports", icon: FileBarChart },
      { href: "/integrations", label: "Integrations", icon: PlugZap },
      { href: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

export const NAV_FLAT: NavItem[] = NAV.flatMap((g) => g.items);
