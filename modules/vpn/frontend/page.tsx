"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  Activity,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Copy,
  Cpu,
  ExternalLink,
  Gauge,
  Globe,
  HardDrive,
  Layers,
  Network,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Settings,
  Shield,
  Snowflake,
  Sparkles,
  Star,
  Sun,
  Ticket,
  Trash2,
  User,
  Wifi,
  X,
  Zap,
} from "lucide-react";
import { apiFetch, formatBytes } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace-context";

type SectionKey = "overview" | "nodes" | "store" | "orders";
type NodeSubTab = "io" | "clients";
type StoreSubTab = "packages" | "coupons" | "settings";
type OrderSubTab = "orders" | "users";
type PkgCategory = "payg" | "weekly" | "monthly" | "quarterly" | "yearly";
type OutboundProto = "socks" | "http" | "vless" | "shadowsocks" | "trojan";
type InboundProto = "vless" | "shadowsocks" | "socks" | "http";

interface VpnOrder {
  id: number;
  order_no: string;
  user_id: number;
  user_email: string;
  package_id: number;
  package_name: string;
  traffic_gb: number;
  duration_days: number;
  limit_ip?: number;
  speed_limit_mbps?: number;
  amount: number;
  original_amount?: number;
  discount_amount?: number;
  coupon_code?: string;
  status: string;
  pay_note: string;
  admin_note: string;
  delivered_at: string;
  created_at: string;
}

interface VpnPackage {
  id: number;
  name: string;
  category: PkgCategory;
  traffic_gb: number;
  duration_days: number;
  limit_ip: number;
  speed_limit_mbps?: number;
  price: number;
  badge: string;
  description: string;
  enabled: number;
  sort_order: number;
}

interface VpnCoupon {
  id: number;
  code: string;
  discount_type: "percent" | "fixed";
  discount_value: number;
  min_amount: number;
  max_uses: number;
  used_count: number;
  expires_at: string;
  enabled: number;
  note: string;
  created_at: string;
}

interface VpnUser {
  id: number;
  email: string;
  nickname: string;
  xui_client_email: string;
  xui_sub_id: string;
  created_at: string;
  used_bytes: number;
  total_bytes: number;
  expiry_ms: number;
  speed_limit_mbps?: number;
  sub_url: string;
  sub_clash_url?: string;
}

interface VpnClient {
  id: number;
  email: string;
  uuid: string;
  subId: string;
  sub_url: string;
  sub_clash_url: string;
  flow: string;
  enable: boolean;
  online: boolean;
  up: number;
  down: number;
  total: number;
  expiryTime: number;
  limitIp?: number;
  speed_limit_mbps?: number;
  comment: string;
  inboundIds: number[];
}

interface VpnInbound {
  id: number;
  remark: string;
  tag?: string;
  listen?: string;
  port: number;
  protocol: string;
  network?: string;
  security?: string;
  is_default?: boolean;
  enable: boolean;
  up: number;
  down: number;
}

interface VpnOutbound {
  tag: string;
  protocol: string;
  is_default: boolean;
  builtin: boolean;
  address: string;
  port: number;
  username: string;
  has_password?: boolean;
  has_uuid?: boolean;
  flow: string;
  security: string;
  sni: string;
  public_key: string;
  short_id: string;
  network: string;
  path: string;
  method: string;
  domains: string[];
  raw_summary: string;
}

interface VpnOverview {
  success: boolean;
  stats: {
    total_orders: number;
    paid_amount: number;
    review_count: number;
    delivered_count: number;
    user_count: number;
    client_count: number;
    online_count: number;
    active_coupons: number;
  };
  system: {
    cpu_pct: number;
    cpu_cores: number;
    load: [number, number, number];
    mem_used: number;
    mem_total: number;
    mem_pct: number;
    disk_used: number;
    disk_total: number;
    disk_pct: number;
    uptime_seconds: number;
    congestion: string;
    services: Record<string, boolean>;
  };
  orders: VpnOrder[];
  packages: VpnPackage[];
  coupons: VpnCoupon[];
  users: VpnUser[];
  clients: VpnClient[];
  inbounds: VpnInbound[];
  outbounds?: VpnOutbound[];
  default_outbound?: string;
  speed_engine?: {
    enabled: boolean;
    interface: string;
    limited_clients: number;
    active_shaped_ips: number;
    last_sync: string;
    last_error?: string;
  };
  settings: Record<string, string>;
}

const CAT_LABEL: Record<string, string> = {
  payg: "按量",
  weekly: "周包",
  monthly: "月包",
  quarterly: "季包",
  yearly: "年包",
};

const PROTO_LABEL: Record<string, string> = {
  socks: "SOCKS5 代理",
  http: "HTTP 代理",
  vless: "VLESS",
  shadowsocks: "Shadowsocks",
  trojan: "Trojan",
  freedom: "本机直连",
  blackhole: "拦截黑洞",
};

const SECTION_TITLE: Record<SectionKey, string> = {
  overview: "系统概览",
  nodes: "节点管理",
  store: "商城商品",
  orders: "订单与客户",
};

const STATUS_META: Record<string, { label: string; cls: string }> = {
  pending: { label: "待支付", cls: "bg-amber-500/15 text-amber-600 dark:text-amber-400" },
  paid_review: { label: "待审核", cls: "bg-sky-500/15 text-sky-600 dark:text-sky-400" },
  paid: { label: "已支付", cls: "bg-sky-500/15 text-sky-600 dark:text-sky-400" },
  delivered: { label: "已开通", cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" },
  cancelled: { label: "已取消", cls: "bg-slate-500/15 text-slate-500" },
  refunded: { label: "已退款", cls: "bg-rose-500/15 text-rose-500" },
};

function fmtExpiry(ms: number): string {
  if (!ms || ms <= 0) return "不限时";
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function fmtUptime(sec: number): string {
  if (!sec || sec <= 0) return "-";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}天 ${h}小时`;
  return `${h}小时 ${m}分`;
}

function resolveSection(pathname: string): SectionKey {
  if (
    pathname.startsWith("/vpn/nodes") ||
    pathname.startsWith("/vpn/outbounds") ||
    pathname.startsWith("/vpn/clients")
  ) {
    return "nodes";
  }
  if (
    pathname.startsWith("/vpn/store") ||
    pathname.startsWith("/vpn/packages") ||
    pathname.startsWith("/vpn/coupons")
  ) {
    return "store";
  }
  if (pathname.startsWith("/vpn/orders") || pathname.startsWith("/vpn/users")) {
    return "orders";
  }
  return "overview";
}

export default function VpnConsolePage() {
  const pathname = usePathname();
  const section = resolveSection(pathname);
  const { setTopBarContent, showToast } = useWorkspace();

  const [tone, setTone] = useState<"warm" | "cool">("warm");
  const [data, setData] = useState<VpnOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [probeMap, setProbeMap] = useState<Record<string, { ok: boolean; text: string }>>({});

  // Secondary tab states per primary section
  const [nodeSub, setNodeSub] = useState<NodeSubTab>("io");
  const [storeSub, setStoreSub] = useState<StoreSubTab>("packages");
  const [orderSub, setOrderSub] = useState<OrderSubTab>("orders");

  useEffect(() => {
    if (pathname.startsWith("/vpn/clients")) setNodeSub("clients");
    else if (pathname.startsWith("/vpn/nodes") || pathname.startsWith("/vpn/outbounds")) setNodeSub("io");
    if (pathname.startsWith("/vpn/coupons")) setStoreSub("coupons");
    else if (pathname.startsWith("/vpn/store") || pathname.startsWith("/vpn/packages")) setStoreSub("packages");
    if (pathname.startsWith("/vpn/users")) setOrderSub("users");
    else if (pathname.startsWith("/vpn/orders")) setOrderSub("orders");
  }, [pathname]);

  // Order filters
  const [orderStatus, setOrderStatus] = useState("all");
  const [orderQuery, setOrderQuery] = useState("");

  // Settings form
  const [settingsForm, setSettingsForm] = useState({
    site_title: "",
    notify_admin_email: "",
    pay_qr_url: "",
    pay_notice: "",
  });

  // Modals
  const [couponModal, setCouponModal] = useState(false);
  const [couponForm, setCouponForm] = useState({
    code: "",
    discount_type: "percent" as "percent" | "fixed",
    discount_value: "85",
    min_amount: "0",
    max_uses: "10",
    expires_at: "",
    note: "",
  });

  const [pkgModal, setPkgModal] = useState<{
    id?: number;
    name: string;
    category: PkgCategory;
    traffic_gb: string;
    duration_days: string;
    limit_ip: string;
    speed_limit_mbps: string;
    price: string;
    badge: string;
    sort_order: string;
    enabled: boolean;
    description: string;
  } | null>(null);

  const [clientModal, setClientModal] = useState(false);
  const [clientForm, setClientForm] = useState({
    email: "",
    traffic_gb: "100",
    duration_days: "30",
    limit_ip: "2",
    speed_limit_mbps: "100",
    comment: "",
  });

  const [grantModal, setGrantModal] = useState<{
    user: VpnUser;
    traffic_gb: string;
    duration_days: string;
    limit_ip: string;
    speed_limit_mbps: string;
  } | null>(null);

  // Single & bulk client speed limit state
  const [selectedClients, setSelectedClients] = useState<string[]>([]);
  const [bulkSpeedMbps, setBulkSpeedMbps] = useState("100");
  const [speedModal, setSpeedModal] = useState<{ email: string; mbps: string } | null>(null);

  const [outboundModal, setOutboundModal] = useState<{
    isEdit: boolean;
    tag: string;
    protocol: OutboundProto;
    address: string;
    port: string;
    username: string;
    password: string;
    uuid: string;
    flow: string;
    security: string;
    sni: string;
    public_key: string;
    short_id: string;
    network: string;
    path: string;
    method: string;
    domainsText: string;
    set_default: boolean;
  } | null>(null);

  const [inboundModal, setInboundModal] = useState(false);
  const [inboundForm, setInboundForm] = useState({
    remark: "",
    protocol: "vless" as InboundProto,
    listen: "",
    port: "34435",
    network: "tcp",
    security: "reality",
    sni: "www.bing.com",
    path: "/",
    method: "aes-256-gcm",
    username: "",
    password: "",
  });

  useEffect(() => {
    try {
      const saved = localStorage.getItem("wiki_vpn_tone");
      if (saved === "warm" || saved === "cool") setTone(saved);
    } catch {
      // ignore
    }
  }, []);

  const switchTone = useCallback((next: "warm" | "cool") => {
    setTone(next);
    try {
      localStorage.setItem("wiki_vpn_tone", next);
    } catch {
      // ignore
    }
  }, []);

  const copyText = useCallback(
    (text: string, label: string) => {
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(() => showToast(`${label} 已复制`));
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
        showToast(`${label} 已复制`);
      }
    },
    [showToast]
  );

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (orderStatus && orderStatus !== "all") qs.set("status", orderStatus);
      if (orderQuery.trim()) qs.set("q", orderQuery.trim());
      const res = await apiFetch<VpnOverview>(
        `/api/vpn-admin/overview${qs.toString() ? `?${qs.toString()}` : ""}`
      );
      setData(res);
      setSettingsForm({
        site_title: res.settings?.site_title || "",
        notify_admin_email: res.settings?.notify_admin_email || "",
        pay_qr_url: res.settings?.pay_qr_url || "",
        pay_notice: res.settings?.pay_notice || "",
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "加载 VPN 控制台失败");
    } finally {
      setLoading(false);
    }
  }, [orderStatus, orderQuery, showToast]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const accentBtn =
    tone === "warm"
      ? "bg-gradient-to-r from-amber-500 to-orange-600 text-white shadow-sm hover:brightness-105"
      : "bg-gradient-to-r from-sky-500 to-blue-600 text-white shadow-sm hover:brightness-105";

  const accentBadge =
    tone === "warm"
      ? "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300"
      : "border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300";

  const cardSurface =
    tone === "warm"
      ? "border-amber-500/20 bg-[var(--surface)]"
      : "border-sky-500/20 bg-[var(--surface)]";

  useEffect(() => {
    setTopBarContent(
      <>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold ${accentBadge}`}
          >
            <Globe className="h-3.5 w-3.5" />
            VPN 控制台 · {SECTION_TITLE[section]}
          </span>
          {data?.default_outbound && (
            <span className="hidden items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 font-mono text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 sm:inline-flex">
              <Network className="h-3 w-3" />
              默认出口: {data.default_outbound}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <div className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--bg)] p-0.5 text-[11px] font-semibold">
            <button
              type="button"
              onClick={() => switchTone("warm")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition ${
                tone === "warm"
                  ? "bg-amber-500 text-white"
                  : "text-[var(--muted)] hover:text-[var(--text-strong)]"
              }`}
            >
              <Sun className="h-3 w-3" /> 暖色
            </button>
            <button
              type="button"
              onClick={() => switchTone("cool")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition ${
                tone === "cool"
                  ? "bg-sky-600 text-white"
                  : "text-[var(--muted)] hover:text-[var(--text-strong)]"
              }`}
            >
              <Snowflake className="h-3 w-3" /> 冷色
            </button>
          </div>
          <a
            href="https://vpn.wanxze.space/?preview=1"
            target="_blank"
            rel="noreferrer"
            className="hidden items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)] sm:inline-flex"
          >
            客户商城 <ExternalLink className="h-3 w-3" />
          </a>
          <button
            type="button"
            onClick={loadOverview}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            刷新
          </button>
        </div>
      </>
    );
    return () => setTopBarContent(null);
  }, [section, tone, loading, data?.default_outbound, accentBadge, loadOverview, setTopBarContent, switchTone]);

  async function runAction(key: string, fn: () => Promise<void>) {
    setBusyKey(key);
    try {
      await fn();
      await loadOverview();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleApproveOrder(o: VpnOrder) {
    if (!window.confirm(`确认收到订单 ${o.order_no}（¥${o.amount.toFixed(2)}）并自动发放 ${o.traffic_gb}GB 流量？`)) {
      return;
    }
    await runAction(`approve-${o.id}`, async () => {
      const r = await apiFetch<{ msg?: string }>(`/api/vpn-admin/orders/${o.id}/approve`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      showToast(r.msg || "订单已审批并自动到账");
    });
  }

  async function handleDeleteOrder(id: number) {
    if (!window.confirm("确认删除该订单？")) return;
    await runAction(`del-order-${id}`, async () => {
      await apiFetch(`/api/vpn-admin/orders/${id}`, { method: "DELETE" });
      showToast("订单已删除");
    });
  }

  async function handleCreateCoupon(e: FormEvent) {
    e.preventDefault();
    await runAction("create-coupon", async () => {
      const r = await apiFetch<{ coupon?: VpnCoupon; code?: string; msg?: string }>("/api/vpn-admin/coupons", {
        method: "POST",
        body: JSON.stringify({
          code: couponForm.code.trim().toUpperCase(),
          discount_type: couponForm.discount_type,
          discount_value: Number(couponForm.discount_value || 0),
          min_amount: Number(couponForm.min_amount || 0),
          max_uses: Number(couponForm.max_uses || 0),
          expires_at: couponForm.expires_at.trim(),
          note: couponForm.note.trim(),
          enabled: true,
        }),
      });
      showToast(`优惠券已发放：${r.coupon?.code || r.code || ""}`);
      setCouponModal(false);
      setCouponForm({
        code: "",
        discount_type: "percent",
        discount_value: "85",
        min_amount: "0",
        max_uses: "10",
        expires_at: "",
        note: "",
      });
    });
  }

  async function handleSavePackage(e: FormEvent) {
    e.preventDefault();
    if (!pkgModal) return;
    await runAction("save-pkg", async () => {
      const payload = {
        name: pkgModal.name.trim(),
        category: pkgModal.category,
        traffic_gb: Number(pkgModal.traffic_gb || 0),
        duration_days: Number(pkgModal.duration_days || 0),
        limit_ip: Math.max(0, Number(pkgModal.limit_ip || 0)),
        speed_limit_mbps: Math.max(0, Number(pkgModal.speed_limit_mbps || 0)),
        price: Number(pkgModal.price || 0),
        badge: pkgModal.badge.trim(),
        sort_order: Number(pkgModal.sort_order || 0),
        enabled: pkgModal.enabled,
        description: pkgModal.description.trim(),
      };
      if (pkgModal.id) {
        await apiFetch(`/api/vpn-admin/packages/${pkgModal.id}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch("/api/vpn-admin/packages", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }
      showToast("流量包已保存");
      setPkgModal(null);
    });
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    await runAction("save-settings", async () => {
      await apiFetch("/api/vpn-admin/settings", {
        method: "POST",
        body: JSON.stringify(settingsForm),
      });
      showToast("商城与收款设置已保存");
    });
  }

  async function handleCreateClient(e: FormEvent) {
    e.preventDefault();
    await runAction("create-client", async () => {
      await apiFetch("/api/vpn-admin/clients", {
        method: "POST",
        body: JSON.stringify({
          email: clientForm.email.trim(),
          traffic_gb: Number(clientForm.traffic_gb || 0),
          duration_days: Number(clientForm.duration_days || 0),
          limit_ip: Number(clientForm.limit_ip || 0),
          speed_limit_mbps: Math.max(0, Number(clientForm.speed_limit_mbps || 0)),
          comment: clientForm.comment.trim(),
        }),
      });
      showToast("客户端账号已创建");
      setClientModal(false);
      setClientForm({ email: "", traffic_gb: "100", duration_days: "30", limit_ip: "2", speed_limit_mbps: "100", comment: "" });
    });
  }

  async function handleGrantUser(e: FormEvent) {
    e.preventDefault();
    if (!grantModal) return;
    await runAction(`grant-${grantModal.user.id}`, async () => {
      const body: Record<string, number> = {
        traffic_gb: Number(grantModal.traffic_gb || 0),
        duration_days: Number(grantModal.duration_days || 0),
      };
      if (grantModal.limit_ip.trim() !== "") {
        body.limit_ip = Math.max(0, Number(grantModal.limit_ip));
      }
      if (grantModal.speed_limit_mbps.trim() !== "") {
        body.speed_limit_mbps = Math.max(0, Number(grantModal.speed_limit_mbps));
      }
      await apiFetch(`/api/vpn-admin/users/${grantModal.user.id}/grant`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      showToast(`已为 ${grantModal.user.email} 发放流量`);
      setGrantModal(null);
    });
  }

  async function handleSaveSingleSpeed(e: FormEvent) {
    e.preventDefault();
    if (!speedModal) return;
    const mbps = Math.max(0, Math.round(Number(speedModal.mbps || 0)));
    await runAction(`spd-${speedModal.email}`, async () => {
      const r = await apiFetch<{ msg?: string }>(
        `/api/vpn-admin/clients/${encodeURIComponent(speedModal.email)}/speed-limit`,
        { method: "POST", body: JSON.stringify({ speed_limit_mbps: mbps }) }
      );
      showToast(r.msg || "限速已更新");
      setSpeedModal(null);
    });
  }

  async function handleBulkSpeedApply(overrideMbps?: number) {
    if (selectedClients.length === 0) return;
    const mbps =
      typeof overrideMbps === "number"
        ? overrideMbps
        : Math.max(0, Math.round(Number(bulkSpeedMbps || 0)));
    await runAction("bulk-speed", async () => {
      const r = await apiFetch<{ msg?: string }>("/api/vpn-admin/clients/bulk-speed-limit", {
        method: "POST",
        body: JSON.stringify({ emails: selectedClients, speed_limit_mbps: mbps }),
      });
      showToast(r.msg || "批量限速已生效");
      setSelectedClients([]);
    });
  }

  async function handleSaveOutbound(e: FormEvent) {
    e.preventDefault();
    if (!outboundModal) return;
    const domains = outboundModal.domainsText
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const payload = {
      tag: outboundModal.tag.trim(),
      protocol: outboundModal.protocol,
      address: outboundModal.address.trim(),
      port: Number(outboundModal.port || 0),
      username: outboundModal.username.trim(),
      password: outboundModal.password,
      uuid: outboundModal.uuid.trim(),
      flow: outboundModal.flow.trim(),
      security: outboundModal.security,
      sni: outboundModal.sni.trim(),
      public_key: outboundModal.public_key.trim(),
      short_id: outboundModal.short_id.trim(),
      network: outboundModal.network,
      path: outboundModal.path.trim(),
      method: outboundModal.method.trim(),
      domains,
      set_default: outboundModal.set_default,
    };
    await runAction("save-outbound", async () => {
      if (outboundModal.isEdit) {
        await apiFetch(`/api/vpn-admin/outbounds/${encodeURIComponent(outboundModal.tag)}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        showToast(`出口节点 ${outboundModal.tag} 已更新并重载 Xray`);
      } else {
        await apiFetch("/api/vpn-admin/outbounds", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        showToast(`出口节点 ${payload.tag} 已添加并重载 Xray`);
      }
      setOutboundModal(null);
    });
  }

  async function handleCreateInbound(e: FormEvent) {
    e.preventDefault();
    await runAction("create-inbound", async () => {
      const r = await apiFetch<{ msg?: string }>("/api/vpn-admin/inbounds", {
        method: "POST",
        body: JSON.stringify({
          remark: inboundForm.remark.trim(),
          protocol: inboundForm.protocol,
          listen: inboundForm.listen.trim(),
          port: Number(inboundForm.port || 0),
          network: inboundForm.network,
          security: inboundForm.security,
          sni: inboundForm.sni.trim(),
          path: inboundForm.path.trim(),
          method: inboundForm.method,
          username: inboundForm.username.trim(),
          password: inboundForm.password,
          enable: true,
        }),
      });
      showToast(r.msg || "入站协议已创建");
      setInboundModal(false);
      setInboundForm({
        remark: "",
        protocol: "vless",
        listen: "",
        port: "34435",
        network: "tcp",
        security: "reality",
        sni: "www.bing.com",
        path: "/",
        method: "aes-256-gcm",
        username: "",
        password: "",
      });
    });
  }

  async function handleTestOutbound(tag: string) {
    setBusyKey(`test-ob-${tag}`);
    try {
      const r = await apiFetch<{ msg?: string; latency_ms?: number; exit_ip?: string; location?: string }>(
        `/api/vpn-admin/outbounds/${encodeURIComponent(tag)}/test`,
        { method: "POST" }
      );
      const txt = r.exit_ip
        ? `${r.exit_ip}${r.location ? ` (${r.location})` : ""} · ${r.latency_ms}ms`
        : r.msg || `${r.latency_ms}ms`;
      setProbeMap((prev) => ({ ...prev, [tag]: { ok: true, text: txt } }));
      showToast(r.msg || `节点 ${tag} 连通正常`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "连通测试失败";
      setProbeMap((prev) => ({ ...prev, [tag]: { ok: false, text: msg } }));
      showToast(msg);
    } finally {
      setBusyKey(null);
    }
  }

  const stats = data?.stats;
  const sys = data?.system;
  const outbounds = data?.outbounds || [];
  const inbounds = data?.inbounds || [];
  const clients = data?.clients || [];
  const packages = data?.packages || [];
  const coupons = data?.coupons || [];
  const orders = data?.orders || [];
  const users = data?.users || [];
  const customOutboundCount = outbounds.filter((o) => !o.builtin).length;
  const pendingReviewOrders = orders.filter(
    (o) => o.status === "paid_review" || o.status === "pending"
  );

  // Helper for DevOps-style Secondary Navigation Bar (二级导航栏)
  function renderSecondaryBar<T extends string>(
    items: Array<{ id: T; label: string; Icon: typeof Shield; count?: number }>,
    activeId: T,
    onSelect: (id: T) => void
  ) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {items.map(({ id, label, Icon, count }) => {
            const active = activeId === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelect(id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? accentBtn
                    : "text-[var(--text)] hover:bg-[var(--surface-2)]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
                {typeof count === "number" && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none ${
                      active
                        ? "bg-white/20 text-white"
                        : "bg-[var(--surface-2)] text-[var(--muted)]"
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* ============================================================
          PRIMARY SECTION 1: 系统概览 (/vpn)
         ============================================================ */}
      {section === "overview" && (
        <div className="space-y-5">
          {/* KPI Strip */}
          <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            <div className={`rounded-2xl border p-4 ${cardSurface}`}>
              <div className="text-xs text-[var(--muted)]">待审核 / 待支付</div>
              <div className="mt-1.5 font-mono text-2xl font-bold text-amber-500">
                {stats?.review_count ?? "--"}
              </div>
            </div>
            <div className={`rounded-2xl border p-4 ${cardSurface}`}>
              <div className="text-xs text-[var(--muted)]">累计成交额</div>
              <div className="mt-1.5 font-mono text-2xl font-bold text-emerald-500">
                ¥{Number(stats?.paid_amount || 0).toFixed(2)}
              </div>
            </div>
            <div className={`rounded-2xl border p-4 ${cardSurface}`}>
              <div className="text-xs text-[var(--muted)]">当前默认出口</div>
              <div className="mt-1.5 truncate font-mono text-xl font-bold text-[var(--text-strong)]">
                {data?.default_outbound || "direct"}
              </div>
            </div>
            <div className={`rounded-2xl border p-4 ${cardSurface}`}>
              <div className="text-xs text-[var(--muted)]">入站 / 自定义出口</div>
              <div className="mt-1.5 font-mono text-2xl font-bold text-[var(--text-strong)]">
                {inbounds.length} / {customOutboundCount}
              </div>
            </div>
            <div className={`rounded-2xl border p-4 ${cardSurface}`}>
              <div className="text-xs text-[var(--muted)]">客户端 / 在线</div>
              <div className="mt-1.5 font-mono text-2xl font-bold text-[var(--text-strong)]">
                {stats?.client_count ?? "--"}
                <span className="ml-1.5 text-sm font-semibold text-emerald-500">
                  ({stats?.online_count ?? 0} 在线)
                </span>
              </div>
            </div>
            <div className={`rounded-2xl border p-4 ${cardSurface}`}>
              <div className="text-xs text-[var(--muted)]">注册客户 / 优惠券</div>
              <div className="mt-1.5 font-mono text-2xl font-bold text-[var(--text-strong)]">
                {stats?.user_count ?? "--"}
                <span className="ml-1.5 text-sm font-normal text-[var(--muted)]">
                  / {stats?.active_coupons ?? 0} 券
                </span>
              </div>
            </div>
          </div>

          {/* VPS System Telemetry */}
          <div className={`rounded-2xl border p-5 ${cardSurface}`}>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Server className="h-4 w-4 text-[var(--accent)]" />
                <h2 className="text-sm font-bold text-[var(--text-strong)]">
                  VPS 节点实时遥测（vps-la）
                </h2>
                <span className="rounded-full border border-[var(--border)] px-2 py-0.5 font-mono text-[11px] text-[var(--muted)]">
                  TCP: {sys?.congestion || "bbr"} · 运行 {fmtUptime(sys?.uptime_seconds || 0)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href="https://vpn.wanxze.space/?preview=1"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
                >
                  打开客户商城 <ExternalLink className="h-3 w-3" />
                </a>
                <button
                  type="button"
                  disabled={busyKey === "restart-xray"}
                  onClick={() => {
                    if (!window.confirm("确认重启 Xray 核心服务？")) return;
                    runAction("restart-xray", async () => {
                      await apiFetch("/api/vpn-admin/xray/restart", { method: "POST" });
                      showToast("Xray 服务已重启");
                    });
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold ${accentBtn}`}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  重启 Xray
                </button>
              </div>
            </div>

            <div className="grid gap-3.5 md:grid-cols-3">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3.5">
                <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                  <span className="inline-flex items-center gap-1">
                    <Cpu className="h-3.5 w-3.5" /> CPU ({sys?.cpu_cores || 0} 核)
                  </span>
                  <span className="font-mono font-bold text-[var(--text-strong)]">
                    {(sys?.cpu_pct || 0).toFixed(1)}%
                  </span>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
                  <div
                    className={`h-full rounded-full ${tone === "warm" ? "bg-amber-500" : "bg-sky-500"}`}
                    style={{ width: `${Math.min(100, sys?.cpu_pct || 0)}%` }}
                  />
                </div>
                <div className="mt-1.5 font-mono text-[11px] text-[var(--muted)]">
                  Load: {(sys?.load || [0, 0, 0]).map((v) => Number(v).toFixed(2)).join(" / ")}
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3.5">
                <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                  <span>内存占用</span>
                  <span className="font-mono font-bold text-[var(--text-strong)]">
                    {(sys?.mem_pct || 0).toFixed(1)}%
                  </span>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
                  <div
                    className={`h-full rounded-full ${tone === "warm" ? "bg-orange-500" : "bg-blue-500"}`}
                    style={{ width: `${Math.min(100, sys?.mem_pct || 0)}%` }}
                  />
                </div>
                <div className="mt-1.5 font-mono text-[11px] text-[var(--muted)]">
                  {formatBytes(sys?.mem_used || 0)} / {formatBytes(sys?.mem_total || 0)}
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3.5">
                <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                  <span className="inline-flex items-center gap-1">
                    <HardDrive className="h-3.5 w-3.5" /> 磁盘空间
                  </span>
                  <span className="font-mono font-bold text-[var(--text-strong)]">
                    {(sys?.disk_pct || 0).toFixed(1)}%
                  </span>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
                  <div
                    className="h-full rounded-full bg-emerald-500"
                    style={{ width: `${Math.min(100, sys?.disk_pct || 0)}%` }}
                  />
                </div>
                <div className="mt-1.5 font-mono text-[11px] text-[var(--muted)]">
                  {formatBytes(sys?.disk_used || 0)} / {formatBytes(sys?.disk_total || 0)}
                </div>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {Object.entries(sys?.services || {}).map(([name, ok]) => (
                <span
                  key={name}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] font-semibold ${
                    ok
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                      : "border-rose-500/30 bg-rose-500/10 text-rose-500"
                  }`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${ok ? "bg-emerald-500" : "bg-rose-500"}`} />
                  {name}
                </span>
              ))}
            </div>
          </div>

          {/* Pending Orders & Node Summary */}
          <div className="grid gap-5 lg:grid-cols-2">
            <div className={`rounded-2xl border p-5 ${cardSurface}`}>
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-bold text-[var(--text-strong)]">待处理订单</h3>
                <Link href="/vpn/orders" className="text-xs font-semibold text-[var(--accent-text)]">
                  进入订单与客户 →
                </Link>
              </div>
              {pendingReviewOrders.length === 0 ? (
                <div className="py-8 text-center text-xs text-[var(--muted)]">当前没有待处理订单</div>
              ) : (
                <div className="space-y-2.5">
                  {pendingReviewOrders.slice(0, 5).map((o) => (
                    <div
                      key={o.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-xs"
                    >
                      <div>
                        <div className="font-semibold text-[var(--text-strong)]">
                          {o.user_email} · {o.package_name}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">
                          {o.order_no} · ¥{o.amount.toFixed(2)}
                          {o.coupon_code ? ` (券:${o.coupon_code})` : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busyKey === `approve-${o.id}`}
                        onClick={() => handleApproveOrder(o)}
                        className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${accentBtn}`}
                      >
                        收款并开通
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className={`rounded-2xl border p-5 ${cardSurface}`}>
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-bold text-[var(--text-strong)]">入站协议与出口状态</h3>
                <Link href="/vpn/nodes" className="text-xs font-semibold text-[var(--accent-text)]">
                  进入节点管理 →
                </Link>
              </div>
              <div className="space-y-2.5">
                {inbounds.map((ib) => (
                  <div
                    key={ib.id}
                    className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <div className="flex items-center gap-2 font-semibold text-[var(--text-strong)]">
                        <Wifi className={`h-3.5 w-3.5 ${ib.enable ? "text-emerald-500" : "text-slate-400"}`} />
                        {ib.remark || `Inbound #${ib.id}`}
                        <span className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] uppercase">
                          {ib.protocol}:{ib.port}
                        </span>
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">
                        ↑ {formatBytes(ib.up)} · ↓ {formatBytes(ib.down)}
                      </div>
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        ib.enable
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          : "bg-slate-500/15 text-slate-500"
                      }`}
                    >
                      {ib.enable ? "运行中" : "已停用"}
                    </span>
                  </div>
                ))}
                {inbounds.length === 0 && (
                  <div className="py-8 text-center text-xs text-[var(--muted)]">暂无入站数据</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================
          PRIMARY SECTION 2: 节点 (/vpn/nodes)
          Secondary Tabs: 出入节点 | 客户端账号
         ============================================================ */}
      {section === "nodes" && (
        <div className="space-y-5">
          {renderSecondaryBar(
            [
              { id: "io", label: "出入节点", Icon: Network, count: outbounds.length + inbounds.length },
              { id: "clients", label: "客户端账号", Icon: Shield, count: clients.length },
            ],
            nodeSub,
            setNodeSub
          )}

          {nodeSub === "io" && (
            <div className="space-y-5">
              {/* OUTBOUNDS SECTION */}
              <div className={`rounded-2xl border p-5 ${cardSurface}`}>
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="flex items-center gap-2 text-sm font-bold text-[var(--text-strong)]">
                      <ArrowUpFromLine className="h-4 w-4 text-[var(--accent)]" />
                      出口节点（落地服务器 / IP 代理）
                    </h2>
                    <p className="mt-0.5 text-xs text-[var(--muted)]">
                      支持添加 SOCKS5 / HTTP IP 代理或 VLESS / Shadowsocks / Trojan 上游落地服务器，可设全局默认出口、域名分流与实测出口 IP。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setOutboundModal({
                        isEdit: false,
                        tag: "",
                        protocol: "socks",
                        address: "",
                        port: "1080",
                        username: "",
                        password: "",
                        uuid: "",
                        flow: "xtls-rprx-vision",
                        security: "reality",
                        sni: "",
                        public_key: "",
                        short_id: "",
                        network: "tcp",
                        path: "/",
                        method: "aes-256-gcm",
                        domainsText: "",
                        set_default: false,
                      })
                    }
                    className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold ${accentBtn}`}
                  >
                    <Plus className="h-3.5 w-3.5" /> 添加出口节点 / IP 代理
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[var(--border)] bg-[var(--surface-2)] text-[11px] text-[var(--muted)]">
                      <tr>
                        <th className="px-3 py-2.5">节点标识</th>
                        <th className="px-3 py-2.5">协议类型</th>
                        <th className="px-3 py-2.5">服务器 / 代理地址</th>
                        <th className="px-3 py-2.5">分流域名</th>
                        <th className="px-3 py-2.5">探测状态</th>
                        <th className="px-3 py-2.5 text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {outbounds.map((ob) => {
                        const probe = probeMap[ob.tag];
                        return (
                          <tr key={ob.tag} className="hover:bg-[var(--surface-2)]/40">
                            <td className="px-3 py-3">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono font-bold text-[var(--text-strong)]">{ob.tag}</span>
                                {ob.is_default && (
                                  <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
                                    <Star className="h-2.5 w-2.5" /> 默认出口
                                  </span>
                                )}
                                {ob.builtin && (
                                  <span className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] text-[var(--muted)]">
                                    内置
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-3">
                              <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${accentBadge}`}>
                                {PROTO_LABEL[ob.protocol] || ob.protocol}
                              </span>
                            </td>
                            <td className="px-3 py-3 font-mono text-[11px] text-[var(--text)]">
                              {ob.raw_summary}
                              {ob.username && (
                                <span className="ml-1.5 text-[var(--muted)]">(认证: {ob.username})</span>
                              )}
                            </td>
                            <td className="px-3 py-3">
                              {ob.domains && ob.domains.length > 0 ? (
                                <div className="flex max-w-[220px] flex-wrap gap-1">
                                  {ob.domains.slice(0, 3).map((d) => (
                                    <span
                                      key={d}
                                      className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text)]"
                                    >
                                      {d}
                                    </span>
                                  ))}
                                  {ob.domains.length > 3 && (
                                    <span className="text-[10px] text-[var(--muted)]">
                                      +{ob.domains.length - 3}
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span className="text-[var(--muted)]">
                                  {ob.is_default ? "全局默认" : "仅备用"}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-3 font-mono text-[11px]">
                              {probe ? (
                                <span className={probe.ok ? "text-emerald-600 dark:text-emerald-400" : "text-rose-500"}>
                                  {probe.text}
                                </span>
                              ) : (
                                <span className="text-[var(--muted)]">-</span>
                              )}
                            </td>
                            <td className="px-3 py-3">
                              <div className="flex justify-end gap-1.5">
                                {ob.protocol !== "blackhole" && (
                                  <button
                                    type="button"
                                    disabled={busyKey === `test-ob-${ob.tag}`}
                                    onClick={() => handleTestOutbound(ob.tag)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] font-medium hover:border-[var(--accent)] disabled:opacity-50"
                                  >
                                    <Zap className="h-3 w-3" />
                                    {busyKey === `test-ob-${ob.tag}` ? "探测中..." : "测速"}
                                  </button>
                                )}
                                {!ob.is_default && ob.protocol !== "blackhole" && (
                                  <button
                                    type="button"
                                    disabled={busyKey === `def-ob-${ob.tag}`}
                                    onClick={() => {
                                      if (!window.confirm(`将「${ob.tag}」设为全局默认出口并重载 Xray？`)) return;
                                      runAction(`def-ob-${ob.tag}`, async () => {
                                        await apiFetch(
                                          `/api/vpn-admin/outbounds/${encodeURIComponent(ob.tag)}/default`,
                                          { method: "POST" }
                                        );
                                        showToast(`已切换全局默认出口为 ${ob.tag}`);
                                      });
                                    }}
                                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${accentBtn}`}
                                  >
                                    设为默认
                                  </button>
                                )}
                                {!ob.builtin && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setOutboundModal({
                                          isEdit: true,
                                          tag: ob.tag,
                                          protocol: (["socks", "http", "vless", "shadowsocks", "trojan"].includes(ob.protocol)
                                            ? ob.protocol
                                            : "socks") as OutboundProto,
                                          address: ob.address || "",
                                          port: String(ob.port || ""),
                                          username: ob.username || "",
                                          password: "",
                                          uuid: "",
                                          flow: ob.flow || "",
                                          security: ob.security || "reality",
                                          sni: ob.sni || "",
                                          public_key: ob.public_key || "",
                                          short_id: ob.short_id || "",
                                          network: ob.network || "tcp",
                                          path: ob.path || "/",
                                          method: ob.method || "aes-256-gcm",
                                          domainsText: (ob.domains || []).join(", "),
                                          set_default: ob.is_default,
                                        })
                                      }
                                      className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px] hover:border-[var(--accent)]"
                                    >
                                      编辑
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (!window.confirm(`删除出口节点「${ob.tag}」及其托管分流规则？`)) return;
                                        runAction(`del-ob-${ob.tag}`, async () => {
                                          await apiFetch(
                                            `/api/vpn-admin/outbounds/${encodeURIComponent(ob.tag)}`,
                                            { method: "DELETE" }
                                          );
                                          showToast(`出口节点 ${ob.tag} 已删除`);
                                        });
                                      }}
                                      className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-500 hover:bg-rose-500 hover:text-white"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      {outbounds.length === 0 && (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-xs text-[var(--muted)]">
                            暂无出口节点配置
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* INBOUNDS SECTION */}
              <div className={`rounded-2xl border p-5 ${cardSurface}`}>
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="flex items-center gap-2 text-sm font-bold text-[var(--text-strong)]">
                      <ArrowDownToLine className="h-4 w-4 text-[var(--accent)]" />
                      入站节点（监听协议与端口）
                    </h2>
                    <p className="mt-0.5 text-xs text-[var(--muted)]">
                      管理本机对外暴露的入站协议端口（支持 VLESS Reality 自动生成 X25519 密钥、Shadowsocks、SOCKS5、HTTP）；主入站受保护防误删。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setInboundModal(true)}
                    className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold ${accentBtn}`}
                  >
                    <Plus className="h-3.5 w-3.5" /> 新增入站节点
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[var(--border)] bg-[var(--surface-2)] text-[11px] text-[var(--muted)]">
                      <tr>
                        <th className="px-3 py-2.5">ID / 备注</th>
                        <th className="px-3 py-2.5">协议与端口</th>
                        <th className="px-3 py-2.5">传输 / 安全</th>
                        <th className="px-3 py-2.5">累计流量</th>
                        <th className="px-3 py-2.5">状态</th>
                        <th className="px-3 py-2.5 text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {inbounds.map((ib) => (
                        <tr key={ib.id} className="hover:bg-[var(--surface-2)]/40">
                          <td className="px-3 py-3">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[11px] text-[var(--muted)]">#{ib.id}</span>
                              <span className="font-semibold text-[var(--text-strong)]">
                                {ib.remark || `Inbound #${ib.id}`}
                              </span>
                              {ib.is_default && (
                                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
                                  商城主入站
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-3 font-mono">
                            <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase ${accentBadge}`}>
                              {ib.protocol}
                            </span>
                            <span className="ml-2 font-bold text-[var(--text-strong)]">
                              {ib.listen ? `${ib.listen}:` : ":"}{ib.port}
                            </span>
                          </td>
                          <td className="px-3 py-3 font-mono text-[11px] text-[var(--muted)]">
                            {(ib.network || "tcp").toUpperCase()} / {(ib.security || "none").toUpperCase()}
                          </td>
                          <td className="px-3 py-3 font-mono text-[11px]">
                            ↑ {formatBytes(ib.up)} · ↓ {formatBytes(ib.down)}
                          </td>
                          <td className="px-3 py-3">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                ib.enable
                                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                  : "bg-rose-500/15 text-rose-500"
                              }`}
                            >
                              {ib.enable ? "运行中" : "已停用"}
                            </span>
                          </td>
                          <td className="px-3 py-3">
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={busyKey === `toggle-ib-${ib.id}`}
                                onClick={() => {
                                  if (ib.is_default && ib.enable && !window.confirm("停用商城主入站会断开全部客户节点连接，确认继续？")) {
                                    return;
                                  }
                                  runAction(`toggle-ib-${ib.id}`, async () => {
                                    await apiFetch(`/api/vpn-admin/inbounds/${ib.id}/toggle`, {
                                      method: "POST",
                                      body: JSON.stringify({ enable: !ib.enable }),
                                    });
                                    showToast(ib.enable ? `已停用入站 #${ib.id}` : `已启用入站 #${ib.id}`);
                                  });
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] hover:border-[var(--accent)]"
                              >
                                <Power className="h-3 w-3" /> {ib.enable ? "停用" : "启用"}
                              </button>
                              {!ib.is_default && (
                                <button
                                  type="button"
                                  disabled={busyKey === `del-ib-${ib.id}`}
                                  onClick={() => {
                                    if (!window.confirm(`永久删除入站 #${ib.id} (${ib.remark || ib.port})？`)) return;
                                    runAction(`del-ib-${ib.id}`, async () => {
                                      await apiFetch(`/api/vpn-admin/inbounds/${ib.id}`, { method: "DELETE" });
                                      showToast(`入站 #${ib.id} 已删除`);
                                    });
                                  }}
                                  className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-500 hover:bg-rose-500 hover:text-white"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                      {inbounds.length === 0 && (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-xs text-[var(--muted)]">
                            暂无入站协议
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {nodeSub === "clients" && (
            <div className={`rounded-2xl border p-5 ${cardSurface}`}>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-bold text-[var(--text-strong)]">客户端账号管理（入站凭据）</h2>
                    {data?.speed_engine && (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                          data.speed_engine.enabled
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                            : "border-amber-500/30 bg-amber-500/10 text-amber-600"
                        }`}
                        title={data.speed_engine.last_error || `上次同步 ${data.speed_engine.last_sync}`}
                      >
                        <Gauge className="h-3 w-3" />
                        限速引擎({data.speed_engine.interface || "ens3"}): {data.speed_engine.limited_clients} 账号 / {data.speed_engine.active_shaped_ips} 活跃IP
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--muted)]">
                    管理用户 VLESS 凭据、配额、IP 上限及内核级带宽限速（勾选多行可批量调整限速）
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setClientModal(true)}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold ${accentBtn}`}
                >
                  <Plus className="h-3.5 w-3.5" /> 新增客户端
                </button>
              </div>

              {/* Bulk Speed Limit Toolbar */}
              {selectedClients.length > 0 && (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--bg)] px-3.5 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-[var(--text-strong)]">
                      已勾选 {selectedClients.length} 个客户端
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      {[
                        [0, "不限速"],
                        [20, "20M"],
                        [50, "50M"],
                        [100, "100M"],
                        [200, "200M"],
                      ].map(([val, lbl]) => (
                        <button
                          key={val}
                          type="button"
                          disabled={busyKey === "bulk-speed"}
                          onClick={() => handleBulkSpeedApply(Number(val))}
                          className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 font-mono text-[11px] font-semibold hover:border-[var(--accent)]"
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      value={bulkSpeedMbps}
                      onChange={(e) => setBulkSpeedMbps(e.target.value)}
                      className="w-20 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2 py-1 font-mono text-xs"
                      placeholder="Mbps"
                    />
                    <span className="text-[11px] text-[var(--muted)]">Mbps</span>
                    <button
                      type="button"
                      disabled={busyKey === "bulk-speed"}
                      onClick={() => handleBulkSpeedApply()}
                      className={`rounded-lg px-3 py-1 text-xs font-semibold ${accentBtn}`}
                    >
                      批量限速
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedClients([])}
                      className="rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted)]"
                    >
                      清空选择
                    </button>
                  </div>
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border)] bg-[var(--surface-2)] text-[11px] text-[var(--muted)]">
                    <tr>
                      <th className="w-8 px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={clients.length > 0 && selectedClients.length === clients.length}
                          onChange={(e) =>
                            setSelectedClients(e.target.checked ? clients.map((c) => c.email) : [])
                          }
                        />
                      </th>
                      <th className="px-3 py-2.5">客户端标识</th>
                      <th className="px-3 py-2.5">状态</th>
                      <th className="px-3 py-2.5">已用 / 配额</th>
                      <th className="px-3 py-2.5">IP 限制</th>
                      <th className="px-3 py-2.5">速率上限</th>
                      <th className="px-3 py-2.5">到期时间</th>
                      <th className="px-3 py-2.5">订阅链接</th>
                      <th className="px-3 py-2.5 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {clients.map((cl) => {
                      const used = (cl.up || 0) + (cl.down || 0);
                      const pct = cl.total > 0 ? Math.min(100, Math.round((used / cl.total) * 100)) : 0;
                      const checked = selectedClients.includes(cl.email);
                      return (
                        <tr key={cl.email} className="hover:bg-[var(--surface-2)]/40">
                          <td className="px-3 py-3">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setSelectedClients((prev) =>
                                  e.target.checked
                                    ? Array.from(new Set([...prev, cl.email]))
                                    : prev.filter((x) => x !== cl.email)
                                )
                              }
                            />
                          </td>
                          <td className="px-3 py-3">
                            <div className="flex items-center gap-2">
                              <span
                                className={`h-2 w-2 rounded-full ${
                                  cl.online ? "bg-emerald-500 animate-pulse" : "bg-slate-400"
                                }`}
                                title={cl.online ? "在线" : "离线"}
                              />
                              <div>
                                <div className="font-mono font-semibold text-[var(--text-strong)]">
                                  {cl.email}
                                </div>
                                {cl.comment && (
                                  <div className="text-[11px] text-[var(--muted)]">{cl.comment}</div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-3">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                cl.enable
                                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                  : "bg-rose-500/15 text-rose-500"
                              }`}
                            >
                              {cl.enable ? "启用" : "停用"}
                            </span>
                          </td>
                          <td className="px-3 py-3">
                            <div className="font-mono text-[11px]">
                              {formatBytes(used)} / {cl.total > 0 ? formatBytes(cl.total) : "无限"}
                            </div>
                            {cl.total > 0 && (
                              <div className="mt-1 h-1.5 w-28 overflow-hidden rounded-full bg-[var(--surface-2)]">
                                <div
                                  className={`h-full rounded-full ${
                                    tone === "warm" ? "bg-amber-500" : "bg-sky-500"
                                  }`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-3 font-mono text-[11px]">
                            {cl.limitIp && cl.limitIp > 0 ? (
                              <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${accentBadge}`}>
                                限 {cl.limitIp} IP
                              </span>
                            ) : (
                              <span className="text-[var(--muted)]">不限</span>
                            )}
                          </td>
                          <td className="px-3 py-3 font-mono text-[11px]">
                            <button
                              type="button"
                              onClick={() =>
                                setSpeedModal({
                                  email: cl.email,
                                  mbps: String(cl.speed_limit_mbps || 0),
                                })
                              }
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition hover:brightness-110 ${
                                cl.speed_limit_mbps && cl.speed_limit_mbps > 0
                                  ? accentBadge
                                  : "border-[var(--border)] text-[var(--muted)] hover:border-[var(--accent)]"
                              }`}
                              title="点击单独调整该客户端限速"
                            >
                              <Gauge className="h-3 w-3" />
                              {cl.speed_limit_mbps && cl.speed_limit_mbps > 0
                                ? `${cl.speed_limit_mbps} Mbps`
                                : "不限速"}
                            </button>
                          </td>
                          <td className="px-3 py-3 font-mono text-[11px] text-[var(--muted)]">
                            {fmtExpiry(cl.expiryTime)}
                          </td>
                          <td className="px-3 py-3">
                            <div className="flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => copyText(cl.sub_clash_url, `${cl.email} Clash 订阅`)}
                                className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-0.5 text-[11px] hover:border-[var(--accent)]"
                              >
                                <Copy className="h-3 w-3" /> Clash
                              </button>
                              <button
                                type="button"
                                onClick={() => copyText(cl.sub_url, `${cl.email} 通用订阅`)}
                                className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2 py-0.5 text-[11px] hover:border-[var(--accent)]"
                              >
                                <Copy className="h-3 w-3" /> 通用
                              </button>
                            </div>
                          </td>
                          <td className="px-3 py-3">
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setSpeedModal({
                                    email: cl.email,
                                    mbps: String(cl.speed_limit_mbps || 0),
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] hover:border-[var(--accent)]"
                              >
                                <Gauge className="h-3 w-3" /> 限速
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  runAction(`toggle-cl-${cl.email}`, async () => {
                                    await apiFetch(
                                      `/api/vpn-admin/clients/${encodeURIComponent(cl.email)}/toggle`,
                                      {
                                        method: "POST",
                                        body: JSON.stringify({ enable: !cl.enable }),
                                      }
                                    );
                                    showToast(cl.enable ? "已停用客户端" : "已启用客户端");
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] hover:border-[var(--accent)]"
                              >
                                <Power className="h-3 w-3" /> {cl.enable ? "停用" : "启用"}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (!window.confirm(`重置 ${cl.email} 的已用流量计数？`)) return;
                                  runAction(`rst-${cl.email}`, async () => {
                                    await apiFetch(
                                      `/api/vpn-admin/clients/${encodeURIComponent(cl.email)}/reset-traffic`,
                                      { method: "POST" }
                                    );
                                    showToast("已重置流量计数");
                                  });
                                }}
                                className="rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] hover:border-[var(--accent)]"
                                title="重置已用流量"
                              >
                                <RotateCcw className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (!window.confirm(`永久删除客户端 ${cl.email}？`)) return;
                                  runAction(`del-cl-${cl.email}`, async () => {
                                    await apiFetch(
                                      `/api/vpn-admin/clients/${encodeURIComponent(cl.email)}`,
                                      { method: "DELETE" }
                                    );
                                    showToast("客户端已删除");
                                  });
                                }}
                                className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-500 hover:bg-rose-500 hover:text-white"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {clients.length === 0 && (
                      <tr>
                        <td colSpan={9} className="py-10 text-center text-xs text-[var(--muted)]">
                          暂无客户端记录
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ============================================================
          PRIMARY SECTION 3: 商城商品 (/vpn/store)
          Secondary Tabs: 套餐配置 | 优惠券 | 商城与收款设置
         ============================================================ */}
      {section === "store" && (
        <div className="space-y-5">
          {renderSecondaryBar(
            [
              { id: "packages", label: "套餐配置", Icon: Layers, count: packages.length },
              { id: "coupons", label: "优惠券", Icon: Sparkles, count: coupons.length },
              { id: "settings", label: "商城与收款设置", Icon: Settings },
            ],
            storeSub,
            setStoreSub
          )}

          {storeSub === "packages" && (
            <div className={`rounded-2xl border p-5 ${cardSurface}`}>
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-sm font-bold text-[var(--text-strong)]">
                  流量包商品管理（按量 / 周 / 月 / 季 / 年 · 支持 IP 设备上限）
                </h2>
                <button
                  type="button"
                  onClick={() =>
                    setPkgModal({
                      name: "",
                      category: "monthly",
                      traffic_gb: "100",
                      duration_days: "30",
                      limit_ip: "2",
                      speed_limit_mbps: "100",
                      price: "25.9",
                      badge: "",
                      sort_order: "10",
                      enabled: true,
                      description: "",
                    })
                  }
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold ${accentBtn}`}
                >
                  <Plus className="h-3.5 w-3.5" /> 新增流量包
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border)] bg-[var(--surface-2)] text-[11px] text-[var(--muted)]">
                    <tr>
                      <th className="px-3 py-2.5">排序</th>
                      <th className="px-3 py-2.5">分类</th>
                      <th className="px-3 py-2.5">套餐名称</th>
                      <th className="px-3 py-2.5">流量</th>
                      <th className="px-3 py-2.5">有效期</th>
                      <th className="px-3 py-2.5">IP 限制</th>
                      <th className="px-3 py-2.5">速率上限</th>
                      <th className="px-3 py-2.5">价格 / 单价</th>
                      <th className="px-3 py-2.5">状态</th>
                      <th className="px-3 py-2.5 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {packages.map((p) => (
                      <tr key={p.id} className="hover:bg-[var(--surface-2)]/40">
                        <td className="px-3 py-3 font-mono">{p.sort_order}</td>
                        <td className="px-3 py-3">
                          <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${accentBadge}`}>
                            {CAT_LABEL[p.category] || p.category}
                          </span>
                        </td>
                        <td className="px-3 py-3 font-semibold text-[var(--text-strong)]">
                          {p.name}
                          {p.badge && (
                            <span className="ml-1.5 rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--muted)]">
                              {p.badge}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-3 font-mono">{p.traffic_gb} GB</td>
                        <td className="px-3 py-3">{p.duration_days === 0 ? "不限时" : `${p.duration_days} 天`}</td>
                        <td className="px-3 py-3 font-mono">
                          {p.limit_ip > 0 ? (
                            <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${accentBadge}`}>
                              限 {p.limit_ip} IP
                            </span>
                          ) : (
                            <span className="text-[var(--muted)]">不限 IP</span>
                          )}
                        </td>
                        <td className="px-3 py-3 font-mono">
                          {p.speed_limit_mbps && p.speed_limit_mbps > 0 ? (
                            <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${accentBadge}`}>
                              {p.speed_limit_mbps} Mbps
                            </span>
                          ) : (
                            <span className="text-emerald-600 dark:text-emerald-400">不限速</span>
                          )}
                        </td>
                        <td className="px-3 py-3 font-mono">
                          <span className="font-bold text-[var(--text-strong)]">¥{Number(p.price).toFixed(2)}</span>
                          <span className="ml-1.5 text-[11px] text-[var(--muted)]">
                            (¥{(p.price / Math.max(1, p.traffic_gb)).toFixed(2)}/GB)
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                              p.enabled
                                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                : "bg-slate-500/15 text-slate-500"
                            }`}
                          >
                            {p.enabled ? "上架中" : "已下架"}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setPkgModal({
                                  id: p.id,
                                  name: p.name,
                                  category: (p.category || "monthly") as PkgCategory,
                                  traffic_gb: String(p.traffic_gb),
                                  duration_days: String(p.duration_days),
                                  limit_ip: String(p.limit_ip ?? 0),
                                  speed_limit_mbps: String(p.speed_limit_mbps ?? 0),
                                  price: String(p.price),
                                  badge: p.badge || "",
                                  sort_order: String(p.sort_order),
                                  enabled: Boolean(p.enabled),
                                  description: p.description || "",
                                })
                              }
                              className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px] hover:border-[var(--accent)]"
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (!window.confirm(`删除流量包「${p.name}」？`)) return;
                                runAction(`del-pkg-${p.id}`, async () => {
                                  await apiFetch(`/api/vpn-admin/packages/${p.id}`, { method: "DELETE" });
                                  showToast("流量包已删除");
                                });
                              }}
                              className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-500 hover:bg-rose-500 hover:text-white"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {storeSub === "coupons" && (
            <div className={`rounded-2xl border p-5 ${cardSurface}`}>
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-bold text-[var(--text-strong)]">优惠券发放与管理</h2>
                  <p className="mt-0.5 text-xs text-[var(--muted)]">
                    发放后客户可在 vpn.wanxze.space 结算弹窗中输入优惠码实时核验抵扣
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCouponModal(true)}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold ${accentBtn}`}
                >
                  <Plus className="h-3.5 w-3.5" /> 发放新优惠券
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border)] bg-[var(--surface-2)] text-[11px] text-[var(--muted)]">
                    <tr>
                      <th className="px-3 py-2.5">优惠码</th>
                      <th className="px-3 py-2.5">优惠力度</th>
                      <th className="px-3 py-2.5">最低门槛</th>
                      <th className="px-3 py-2.5">已用 / 上限</th>
                      <th className="px-3 py-2.5">过期时间</th>
                      <th className="px-3 py-2.5">备注</th>
                      <th className="px-3 py-2.5">状态</th>
                      <th className="px-3 py-2.5 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {coupons.map((c) => (
                      <tr key={c.id} className="hover:bg-[var(--surface-2)]/40">
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-bold tracking-wider text-[var(--text-strong)]">
                              {c.code}
                            </span>
                            <button
                              type="button"
                              onClick={() => copyText(c.code, `优惠码 ${c.code}`)}
                              className="rounded border border-[var(--border)] p-1 text-[var(--muted)] hover:text-[var(--text-strong)]"
                              title="复制优惠码"
                            >
                              <Copy className="h-3 w-3" />
                            </button>
                          </div>
                        </td>
                        <td className="px-3 py-3 font-semibold text-emerald-600 dark:text-emerald-400">
                          {c.discount_type === "percent"
                            ? `${(Number(c.discount_value) > 1 ? Number(c.discount_value) / 10 : Number(c.discount_value) * 10).toFixed(1).replace(/\.0$/, "")} 折`
                            : `立减 ¥${Number(c.discount_value).toFixed(2)}`}
                        </td>
                        <td className="px-3 py-3 font-mono">满 ¥{Number(c.min_amount || 0).toFixed(2)}</td>
                        <td className="px-3 py-3 font-mono">
                          {c.used_count} / {c.max_uses > 0 ? c.max_uses : "不限"}
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] text-[var(--muted)]">
                          {c.expires_at || "长期有效"}
                        </td>
                        <td className="px-3 py-3 text-[var(--muted)]">{c.note || "-"}</td>
                        <td className="px-3 py-3">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                              c.enabled
                                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                : "bg-slate-500/15 text-slate-500"
                            }`}
                          >
                            {c.enabled ? "启用中" : "已停用"}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                runAction(`toggle-c-${c.id}`, async () => {
                                  await apiFetch(`/api/vpn-admin/coupons/${c.id}`, {
                                    method: "PUT",
                                    body: JSON.stringify({ enabled: !c.enabled }),
                                  });
                                  showToast(c.enabled ? "已停用优惠券" : "已启用优惠券");
                                })
                              }
                              className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px] font-medium hover:border-[var(--accent)]"
                            >
                              {c.enabled ? "停用" : "启用"}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (!window.confirm(`删除优惠券 ${c.code}？`)) return;
                                runAction(`del-c-${c.id}`, async () => {
                                  await apiFetch(`/api/vpn-admin/coupons/${c.id}`, { method: "DELETE" });
                                  showToast("优惠券已删除");
                                });
                              }}
                              className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-500 hover:bg-rose-500 hover:text-white"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {coupons.length === 0 && (
                      <tr>
                        <td colSpan={8} className="py-10 text-center text-xs text-[var(--muted)]">
                          暂无优惠券，点击右上角「发放新优惠券」创建
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {storeSub === "settings" && (
            <form onSubmit={handleSaveSettings} className={`rounded-2xl border p-5 ${cardSurface}`}>
              <h3 className="mb-4 text-sm font-bold text-[var(--text-strong)]">客户商城与收款设置</h3>
              <div className="grid gap-3.5 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-[var(--muted)]">站点标题</label>
                  <input
                    value={settingsForm.site_title}
                    onChange={(e) => setSettingsForm({ ...settingsForm, site_title: e.target.value })}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-xs text-[var(--text-strong)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[var(--muted)]">新订单通知邮箱</label>
                  <input
                    value={settingsForm.notify_admin_email}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, notify_admin_email: e.target.value })
                    }
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-xs text-[var(--text-strong)]"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="mb-1 block text-xs text-[var(--muted)]">收款二维码 URL</label>
                  <input
                    value={settingsForm.pay_qr_url}
                    onChange={(e) => setSettingsForm({ ...settingsForm, pay_qr_url: e.target.value })}
                    placeholder="https://..."
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-xs text-[var(--text-strong)]"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="mb-1 block text-xs text-[var(--muted)]">付款指引文案</label>
                  <textarea
                    rows={3}
                    value={settingsForm.pay_notice}
                    onChange={(e) => setSettingsForm({ ...settingsForm, pay_notice: e.target.value })}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-xs text-[var(--text-strong)]"
                  />
                </div>
              </div>
              <div className="mt-4">
                <button
                  type="submit"
                  disabled={busyKey === "save-settings"}
                  className={`inline-flex items-center gap-1 rounded-lg px-4 py-2 text-xs font-semibold ${accentBtn}`}
                >
                  <Check className="h-3.5 w-3.5" /> 保存商城设置
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* ============================================================
          PRIMARY SECTION 4: 订单与客户 (/vpn/orders)
          Secondary Tabs: 订单审核 | 客户管理
         ============================================================ */}
      {section === "orders" && (
        <div className="space-y-5">
          {renderSecondaryBar(
            [
              { id: "orders", label: "订单审核", Icon: Activity, count: orders.length },
              { id: "users", label: "客户管理", Icon: User, count: users.length },
            ],
            orderSub,
            setOrderSub
          )}

          {orderSub === "orders" && (
            <div className={`rounded-2xl border p-5 ${cardSurface}`}>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-1.5">
                  {[
                    ["all", "全部"],
                    ["paid_review", "待审核"],
                    ["pending", "待支付"],
                    ["delivered", "已开通"],
                    ["cancelled", "已取消"],
                  ].map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setOrderStatus(k)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                        orderStatus === k
                          ? accentBtn
                          : "border border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text-strong)]"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
                  <input
                    value={orderQuery}
                    onChange={(e) => setOrderQuery(e.target.value)}
                    placeholder="搜索订单号 / 邮箱 / 套餐..."
                    className="w-56 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] py-1.5 pl-8 pr-2.5 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border)] bg-[var(--surface-2)] text-[11px] text-[var(--muted)]">
                    <tr>
                      <th className="px-3 py-2.5">订单号</th>
                      <th className="px-3 py-2.5">客户邮箱</th>
                      <th className="px-3 py-2.5">流量包</th>
                      <th className="px-3 py-2.5">实付金额</th>
                      <th className="px-3 py-2.5">状态</th>
                      <th className="px-3 py-2.5">备注</th>
                      <th className="px-3 py-2.5">下单时间</th>
                      <th className="px-3 py-2.5 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {orders.map((o) => {
                      const st = STATUS_META[o.status] || { label: o.status, cls: "bg-slate-500/15 text-slate-500" };
                      return (
                        <tr key={o.id} className="hover:bg-[var(--surface-2)]/40">
                          <td className="px-3 py-3 font-mono">{o.order_no}</td>
                          <td className="px-3 py-3">{o.user_email}</td>
                          <td className="px-3 py-3">
                            <span className="font-semibold text-[var(--text-strong)]">{o.package_name}</span>
                            <span className="ml-1 text-[var(--muted)]">
                              ({o.traffic_gb}G / {o.duration_days === 0 ? "不限时" : `${o.duration_days}天`}
                              {o.limit_ip && o.limit_ip > 0 ? ` / 限${o.limit_ip}IP` : ""}
                              {o.speed_limit_mbps && o.speed_limit_mbps > 0 ? ` / ${o.speed_limit_mbps}M` : ""})
                            </span>
                          </td>
                          <td className="px-3 py-3 font-mono font-bold">
                            ¥{Number(o.amount).toFixed(2)}
                            {o.coupon_code && (
                              <span className="ml-1.5 inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-600">
                                <Ticket className="h-2.5 w-2.5" />
                                {o.coupon_code}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3">
                            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${st.cls}`}>
                              {st.label}
                            </span>
                          </td>
                          <td className="max-w-[140px] truncate px-3 py-3 text-[var(--muted)]" title={o.pay_note}>
                            {o.pay_note || "-"}
                          </td>
                          <td className="px-3 py-3 font-mono text-[11px] text-[var(--muted)]">{o.created_at}</td>
                          <td className="px-3 py-3">
                            <div className="flex justify-end gap-1.5">
                              {o.status !== "delivered" && (
                                <button
                                  type="button"
                                  disabled={busyKey === `approve-${o.id}`}
                                  onClick={() => handleApproveOrder(o)}
                                  className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${accentBtn}`}
                                >
                                  确认收款并开通
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleDeleteOrder(o.id)}
                                className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-500 hover:bg-rose-500 hover:text-white"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {orders.length === 0 && (
                      <tr>
                        <td colSpan={8} className="py-10 text-center text-xs text-[var(--muted)]">
                          暂无订单记录
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {orderSub === "users" && (
            <div className={`rounded-2xl border p-5 ${cardSurface}`}>
              <h2 className="mb-4 text-sm font-bold text-[var(--text-strong)]">注册客户与手动充值</h2>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border)] bg-[var(--surface-2)] text-[11px] text-[var(--muted)]">
                    <tr>
                      <th className="px-3 py-2.5">注册邮箱</th>
                      <th className="px-3 py-2.5">昵称</th>
                      <th className="px-3 py-2.5">客户端标识</th>
                      <th className="px-3 py-2.5">已用 / 总配额</th>
                      <th className="px-3 py-2.5">到期时间</th>
                      <th className="px-3 py-2.5 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {users.map((u) => (
                      <tr key={u.id} className="hover:bg-[var(--surface-2)]/40">
                        <td className="px-3 py-3 font-semibold text-[var(--text-strong)]">{u.email}</td>
                        <td className="px-3 py-3 text-[var(--muted)]">{u.nickname || "-"}</td>
                        <td className="px-3 py-3 font-mono">{u.xui_client_email || "未开通"}</td>
                        <td className="px-3 py-3 font-mono">
                          {formatBytes(u.used_bytes)} / {formatBytes(u.total_bytes)}
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] text-[var(--muted)]">
                          {fmtExpiry(u.expiry_ms)}
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex justify-end gap-1.5">
                            {u.sub_url && (
                              <button
                                type="button"
                                onClick={() => copyText(u.sub_url, `${u.email} 订阅地址`)}
                                className="rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] hover:border-[var(--accent)]"
                              >
                                复制订阅
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setGrantModal({ user: u, traffic_gb: "100", duration_days: "30", limit_ip: "", speed_limit_mbps: "" })
                              }
                              className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${accentBtn}`}
                            >
                              手动充值
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {users.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-10 text-center text-xs text-[var(--muted)]">
                          暂无注册客户
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ============================================================
          MODALS
         ============================================================ */}

      {/* MODAL: ADD INBOUND */}
      {inboundModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleCreateInbound}
            className="max-h-[90vh] w-full max-w-md space-y-3.5 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--text-strong)]">新增入站节点</h3>
              <button type="button" onClick={() => setInboundModal(false)}>
                <X className="h-4 w-4 text-[var(--muted)]" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="mb-1 block text-[var(--muted)]">入站备注 *</label>
                <input
                  required
                  value={inboundForm.remark}
                  onChange={(e) => setInboundForm({ ...inboundForm, remark: e.target.value })}
                  placeholder="例如：Backup-Reality"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">入站协议</label>
                <select
                  value={inboundForm.protocol}
                  onChange={(e) =>
                    setInboundForm({ ...inboundForm, protocol: e.target.value as InboundProto })
                  }
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-2"
                >
                  <option value="vless">VLESS (Reality / 无加密)</option>
                  <option value="shadowsocks">Shadowsocks</option>
                  <option value="socks">SOCKS5 代理入站</option>
                  <option value="http">HTTP 代理入站</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">监听端口 (1024-65535) *</label>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  required
                  value={inboundForm.port}
                  onChange={(e) => setInboundForm({ ...inboundForm, port: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">监听地址（留空=全网卡）</label>
                <input
                  value={inboundForm.listen}
                  onChange={(e) => setInboundForm({ ...inboundForm, listen: e.target.value })}
                  placeholder="留空 或 127.0.0.1"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                />
              </div>

              {inboundForm.protocol === "vless" && (
                <>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">传输方式</label>
                    <select
                      value={inboundForm.network}
                      onChange={(e) => setInboundForm({ ...inboundForm, network: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-2"
                    >
                      <option value="tcp">TCP</option>
                      <option value="ws">WebSocket</option>
                      <option value="xhttp">XHTTP</option>
                      <option value="grpc">gRPC</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">安全传输</label>
                    <select
                      value={inboundForm.security}
                      onChange={(e) => setInboundForm({ ...inboundForm, security: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-2"
                    >
                      <option value="reality">Reality（自动生成 X25519 密钥）</option>
                      <option value="none">None</option>
                    </select>
                  </div>
                  {inboundForm.security === "reality" && (
                    <div className="col-span-2">
                      <label className="mb-1 block text-[var(--muted)]">Reality 伪装目标域名 (SNI)</label>
                      <input
                        value={inboundForm.sni}
                        onChange={(e) => setInboundForm({ ...inboundForm, sni: e.target.value })}
                        placeholder="www.bing.com"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                      />
                    </div>
                  )}
                  {inboundForm.network !== "tcp" && (
                    <div className="col-span-2">
                      <label className="mb-1 block text-[var(--muted)]">Path / ServiceName</label>
                      <input
                        value={inboundForm.path}
                        onChange={(e) => setInboundForm({ ...inboundForm, path: e.target.value })}
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                      />
                    </div>
                  )}
                </>
              )}

              {inboundForm.protocol === "shadowsocks" && (
                <>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">加密方式</label>
                    <select
                      value={inboundForm.method}
                      onChange={(e) => setInboundForm({ ...inboundForm, method: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-2"
                    >
                      <option value="aes-256-gcm">aes-256-gcm</option>
                      <option value="chacha20-ietf-poly1305">chacha20-ietf-poly1305</option>
                      <option value="2022-blake3-aes-128-gcm">2022-blake3-aes-128-gcm</option>
                      <option value="2022-blake3-aes-256-gcm">2022-blake3-aes-256-gcm</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">密码（留空自动生成）</label>
                    <input
                      value={inboundForm.password}
                      onChange={(e) => setInboundForm({ ...inboundForm, password: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                    />
                  </div>
                </>
              )}

              {(inboundForm.protocol === "socks" || inboundForm.protocol === "http") && (
                <>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">认证用户名 *</label>
                    <input
                      required={inboundForm.listen !== "127.0.0.1"}
                      value={inboundForm.username}
                      onChange={(e) => setInboundForm({ ...inboundForm, username: e.target.value })}
                      placeholder="公网监听必填认证"
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">认证密码 *</label>
                    <input
                      type="password"
                      required={inboundForm.listen !== "127.0.0.1"}
                      value={inboundForm.password}
                      onChange={(e) => setInboundForm({ ...inboundForm, password: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                    />
                  </div>
                </>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setInboundModal(false)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busyKey === "create-inbound"}
                className={`rounded-lg px-4 py-1.5 text-xs font-semibold ${accentBtn}`}
              >
                {busyKey === "create-inbound" ? "创建中..." : "创建入站"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: ADD / EDIT OUTBOUND */}
      {outboundModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleSaveOutbound}
            className="max-h-[90vh] w-full max-w-lg space-y-3.5 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--text-strong)]">
                {outboundModal.isEdit ? `编辑出口节点 · ${outboundModal.tag}` : "添加出口服务器 / IP 代理节点"}
              </h3>
              <button type="button" onClick={() => setOutboundModal(null)}>
                <X className="h-4 w-4 text-[var(--muted)]" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="mb-1 block text-[var(--muted)]">节点标识 Tag *</label>
                <input
                  required
                  disabled={outboundModal.isEdit}
                  value={outboundModal.tag}
                  onChange={(e) => setOutboundModal({ ...outboundModal, tag: e.target.value })}
                  placeholder="例如：ip-us-proxy1"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono disabled:opacity-60"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">协议类型</label>
                <select
                  value={outboundModal.protocol}
                  onChange={(e) =>
                    setOutboundModal({ ...outboundModal, protocol: e.target.value as OutboundProto })
                  }
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-2"
                >
                  <option value="socks">SOCKS5 IP 代理</option>
                  <option value="http">HTTP 代理</option>
                  <option value="vless">VLESS 落地服务器</option>
                  <option value="shadowsocks">Shadowsocks 落地服务器</option>
                  <option value="trojan">Trojan 落地服务器</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">服务器地址 / IP *</label>
                <input
                  required
                  value={outboundModal.address}
                  onChange={(e) => setOutboundModal({ ...outboundModal, address: e.target.value })}
                  placeholder="例如：79.180.55.61"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">端口 *</label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={outboundModal.port}
                  onChange={(e) => setOutboundModal({ ...outboundModal, port: e.target.value })}
                  placeholder="12324"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                />
              </div>

              {(outboundModal.protocol === "socks" || outboundModal.protocol === "http") && (
                <>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">代理用户名（选填）</label>
                    <input
                      value={outboundModal.username}
                      onChange={(e) => setOutboundModal({ ...outboundModal, username: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">
                      代理密码{outboundModal.isEdit ? "（留空保持原密码）" : "（选填）"}
                    </label>
                    <input
                      type="password"
                      value={outboundModal.password}
                      onChange={(e) => setOutboundModal({ ...outboundModal, password: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                    />
                  </div>
                </>
              )}

              {outboundModal.protocol === "vless" && (
                <>
                  <div className="col-span-2">
                    <label className="mb-1 block text-[var(--muted)]">
                      UUID{outboundModal.isEdit ? "（留空保持原 UUID）" : " *"}
                    </label>
                    <input
                      required={!outboundModal.isEdit}
                      value={outboundModal.uuid}
                      onChange={(e) => setOutboundModal({ ...outboundModal, uuid: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">传输协议</label>
                    <select
                      value={outboundModal.network}
                      onChange={(e) => setOutboundModal({ ...outboundModal, network: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-2"
                    >
                      <option value="tcp">TCP</option>
                      <option value="ws">WebSocket</option>
                      <option value="xhttp">XHTTP</option>
                      <option value="grpc">gRPC</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">安全传输</label>
                    <select
                      value={outboundModal.security}
                      onChange={(e) => setOutboundModal({ ...outboundModal, security: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-2"
                    >
                      <option value="reality">Reality</option>
                      <option value="tls">TLS</option>
                      <option value="none">None</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">SNI 伪装域名</label>
                    <input
                      value={outboundModal.sni}
                      onChange={(e) => setOutboundModal({ ...outboundModal, sni: e.target.value })}
                      placeholder="www.bing.com"
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">Flow</label>
                    <input
                      value={outboundModal.flow}
                      onChange={(e) => setOutboundModal({ ...outboundModal, flow: e.target.value })}
                      placeholder="xtls-rprx-vision"
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                    />
                  </div>
                  {outboundModal.security === "reality" && (
                    <>
                      <div>
                        <label className="mb-1 block text-[var(--muted)]">PublicKey *</label>
                        <input
                          required
                          value={outboundModal.public_key}
                          onChange={(e) => setOutboundModal({ ...outboundModal, public_key: e.target.value })}
                          className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[var(--muted)]">ShortId</label>
                        <input
                          value={outboundModal.short_id}
                          onChange={(e) => setOutboundModal({ ...outboundModal, short_id: e.target.value })}
                          className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                        />
                      </div>
                    </>
                  )}
                  {outboundModal.network !== "tcp" && (
                    <div className="col-span-2">
                      <label className="mb-1 block text-[var(--muted)]">Path / ServiceName</label>
                      <input
                        value={outboundModal.path}
                        onChange={(e) => setOutboundModal({ ...outboundModal, path: e.target.value })}
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                      />
                    </div>
                  )}
                </>
              )}

              {outboundModal.protocol === "shadowsocks" && (
                <>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">加密方式</label>
                    <select
                      value={outboundModal.method}
                      onChange={(e) => setOutboundModal({ ...outboundModal, method: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-2"
                    >
                      <option value="aes-256-gcm">aes-256-gcm</option>
                      <option value="chacha20-ietf-poly1305">chacha20-ietf-poly1305</option>
                      <option value="2022-blake3-aes-128-gcm">2022-blake3-aes-128-gcm</option>
                      <option value="2022-blake3-aes-256-gcm">2022-blake3-aes-256-gcm</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">
                      密码{outboundModal.isEdit ? "（留空不变）" : " *"}
                    </label>
                    <input
                      type="password"
                      required={!outboundModal.isEdit}
                      value={outboundModal.password}
                      onChange={(e) => setOutboundModal({ ...outboundModal, password: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                    />
                  </div>
                </>
              )}

              {outboundModal.protocol === "trojan" && (
                <>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">
                      密码{outboundModal.isEdit ? "（留空不变）" : " *"}
                    </label>
                    <input
                      type="password"
                      required={!outboundModal.isEdit}
                      value={outboundModal.password}
                      onChange={(e) => setOutboundModal({ ...outboundModal, password: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[var(--muted)]">SNI 域名</label>
                    <input
                      value={outboundModal.sni}
                      onChange={(e) => setOutboundModal({ ...outboundModal, sni: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                    />
                  </div>
                </>
              )}

              <div className="col-span-2">
                <label className="mb-1 block text-[var(--muted)]">
                  指定走该出口的域名分流规则（选填，逗号或换行分隔，支持 domain: / geosite:）
                </label>
                <textarea
                  rows={2}
                  value={outboundModal.domainsText}
                  onChange={(e) => setOutboundModal({ ...outboundModal, domainsText: e.target.value })}
                  placeholder="例如：domain:openai.com, domain:chatgpt.com, domain:claude.ai"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                />
              </div>

              <label className="col-span-2 flex items-center gap-2 text-xs text-[var(--text)]">
                <input
                  type="checkbox"
                  checked={outboundModal.set_default}
                  onChange={(e) => setOutboundModal({ ...outboundModal, set_default: e.target.checked })}
                />
                设为全局默认出口节点（未命中其他分流规则的全部流量均从该节点出网）
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setOutboundModal(null)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busyKey === "save-outbound"}
                className={`rounded-lg px-4 py-1.5 text-xs font-semibold ${accentBtn}`}
              >
                {busyKey === "save-outbound" ? "保存并重载中..." : "保存并重载 Xray"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: CREATE COUPON */}
      {couponModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleCreateCoupon}
            className="w-full max-w-md space-y-3.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--text-strong)]">发放新优惠券</h3>
              <button type="button" onClick={() => setCouponModal(false)}>
                <X className="h-4 w-4 text-[var(--muted)]" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="col-span-2">
                <label className="mb-1 block text-[var(--muted)]">优惠码（留空自动生成随机码）</label>
                <input
                  value={couponForm.code}
                  onChange={(e) => setCouponForm({ ...couponForm, code: e.target.value.toUpperCase() })}
                  placeholder="例如：WANXZE85"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono uppercase"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">优惠类型</label>
                <select
                  value={couponForm.discount_type}
                  onChange={(e) =>
                    setCouponForm({ ...couponForm, discount_type: e.target.value as "percent" | "fixed" })
                  }
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-2"
                >
                  <option value="percent">折扣券（如填 85 = 8.5 折）</option>
                  <option value="fixed">固定立减 (¥)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">优惠数值</label>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={couponForm.discount_value}
                  onChange={(e) => setCouponForm({ ...couponForm, discount_value: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">最低消费门槛 (¥)</label>
                <input
                  type="number"
                  step="0.01"
                  value={couponForm.min_amount}
                  onChange={(e) => setCouponForm({ ...couponForm, min_amount: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">最大使用次数 (0=不限)</label>
                <input
                  type="number"
                  value={couponForm.max_uses}
                  onChange={(e) => setCouponForm({ ...couponForm, max_uses: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div className="col-span-2">
                <label className="mb-1 block text-[var(--muted)]">过期时间（选填 YYYY-MM-DD HH:MM:SS）</label>
                <input
                  value={couponForm.expires_at}
                  onChange={(e) => setCouponForm({ ...couponForm, expires_at: e.target.value })}
                  placeholder="留空为长期有效"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div className="col-span-2">
                <label className="mb-1 block text-[var(--muted)]">备注</label>
                <input
                  value={couponForm.note}
                  onChange={(e) => setCouponForm({ ...couponForm, note: e.target.value })}
                  placeholder="如：老客户专属 85 折"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCouponModal(false)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button type="submit" className={`rounded-lg px-4 py-1.5 text-xs font-semibold ${accentBtn}`}>
                立即发放
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: PACKAGE */}
      {pkgModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleSavePackage}
            className="w-full max-w-md space-y-3.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--text-strong)]">
                {pkgModal.id ? "编辑流量包" : "新增流量包"}
              </h3>
              <button type="button" onClick={() => setPkgModal(null)}>
                <X className="h-4 w-4 text-[var(--muted)]" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="mb-1 block text-[var(--muted)]">套餐名称 *</label>
                <input
                  required
                  value={pkgModal.name}
                  onChange={(e) => setPkgModal({ ...pkgModal, name: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">套餐分类</label>
                <select
                  value={pkgModal.category}
                  onChange={(e) => setPkgModal({ ...pkgModal, category: e.target.value as PkgCategory })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-2"
                >
                  <option value="payg">按量 (payg)</option>
                  <option value="weekly">周包 (weekly)</option>
                  <option value="monthly">月包 (monthly)</option>
                  <option value="quarterly">季包 (quarterly)</option>
                  <option value="yearly">年包 (yearly)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">流量 (GB)</label>
                <input
                  type="number"
                  required
                  value={pkgModal.traffic_gb}
                  onChange={(e) => setPkgModal({ ...pkgModal, traffic_gb: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">有效天数 (0=不限时)</label>
                <input
                  type="number"
                  required
                  value={pkgModal.duration_days}
                  onChange={(e) => setPkgModal({ ...pkgModal, duration_days: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">同时在线 IP 限制 (0=不限)</label>
                <input
                  type="number"
                  min={0}
                  required
                  value={pkgModal.limit_ip}
                  onChange={(e) => setPkgModal({ ...pkgModal, limit_ip: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">速率上限 (Mbps, 0=不限速)</label>
                <input
                  type="number"
                  min={0}
                  max={10000}
                  required
                  value={pkgModal.speed_limit_mbps}
                  onChange={(e) => setPkgModal({ ...pkgModal, speed_limit_mbps: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">售价 (¥)</label>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={pkgModal.price}
                  onChange={(e) => setPkgModal({ ...pkgModal, price: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">角标</label>
                <input
                  value={pkgModal.badge}
                  onChange={(e) => setPkgModal({ ...pkgModal, badge: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">排序</label>
                <input
                  type="number"
                  value={pkgModal.sort_order}
                  onChange={(e) => setPkgModal({ ...pkgModal, sort_order: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div className="col-span-2">
                <label className="mb-1 block text-[var(--muted)]">上架状态</label>
                <select
                  value={pkgModal.enabled ? "1" : "0"}
                  onChange={(e) => setPkgModal({ ...pkgModal, enabled: e.target.value === "1" })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-2"
                >
                  <option value="1">上架</option>
                  <option value="0">下架</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className="mb-1 block text-[var(--muted)]">说明</label>
                <textarea
                  rows={2}
                  value={pkgModal.description}
                  onChange={(e) => setPkgModal({ ...pkgModal, description: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPkgModal(null)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button type="submit" className={`rounded-lg px-4 py-1.5 text-xs font-semibold ${accentBtn}`}>
                保存套餐
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: CREATE CLIENT */}
      {clientModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleCreateClient}
            className="w-full max-w-md space-y-3.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--text-strong)]">新增客户端账号</h3>
              <button type="button" onClick={() => setClientModal(false)}>
                <X className="h-4 w-4 text-[var(--muted)]" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="col-span-2">
                <label className="mb-1 block text-[var(--muted)]">客户端标识 (Email/名称) *</label>
                <input
                  required
                  value={clientForm.email}
                  onChange={(e) => setClientForm({ ...clientForm, email: e.target.value })}
                  placeholder="例如：vip_alice"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">流量 (GB, 0=无限)</label>
                <input
                  type="number"
                  value={clientForm.traffic_gb}
                  onChange={(e) => setClientForm({ ...clientForm, traffic_gb: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">有效天数 (0=不限时)</label>
                <input
                  type="number"
                  value={clientForm.duration_days}
                  onChange={(e) => setClientForm({ ...clientForm, duration_days: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">同时在线 IP 限制 (0=不限)</label>
                <input
                  type="number"
                  value={clientForm.limit_ip}
                  onChange={(e) => setClientForm({ ...clientForm, limit_ip: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">速率上限 (Mbps, 0=不限速)</label>
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={clientForm.speed_limit_mbps}
                  onChange={(e) => setClientForm({ ...clientForm, speed_limit_mbps: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div className="col-span-2">
                <label className="mb-1 block text-[var(--muted)]">备注</label>
                <input
                  value={clientForm.comment}
                  onChange={(e) => setClientForm({ ...clientForm, comment: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setClientModal(false)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button type="submit" className={`rounded-lg px-4 py-1.5 text-xs font-semibold ${accentBtn}`}>
                立即创建
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: SINGLE CLIENT SPEED LIMIT */}
      {speedModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleSaveSingleSpeed}
            className="w-full max-w-sm space-y-3.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-[var(--text-strong)]">
                <Gauge className="h-4 w-4 text-[var(--accent)]" />
                调整客户端限速 · {speedModal.email}
              </h3>
              <button type="button" onClick={() => setSpeedModal(null)}>
                <X className="h-4 w-4 text-[var(--muted)]" />
              </button>
            </div>
            <div className="space-y-2.5 text-xs">
              <div className="flex flex-wrap gap-1.5">
                {[
                  [0, "不限速"],
                  [10, "10M"],
                  [30, "30M"],
                  [50, "50M"],
                  [100, "100M"],
                  [200, "200M"],
                  [500, "500M"],
                ].map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setSpeedModal({ ...speedModal, mbps: String(val) })}
                    className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] font-semibold ${
                      speedModal.mbps === String(val)
                        ? accentBtn + " border-transparent"
                        : "border-[var(--border)] bg-[var(--bg)] text-[var(--text)]"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">自定义速率上限（Mbps，0 表示不限速）</label>
                <input
                  type="number"
                  min={0}
                  max={10000}
                  required
                  value={speedModal.mbps}
                  onChange={(e) => setSpeedModal({ ...speedModal, mbps: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSpeedModal(null)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busyKey === `spd-${speedModal.email}`}
                className={`rounded-lg px-4 py-1.5 text-xs font-semibold ${accentBtn}`}
              >
                保存并立即生效
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: GRANT USER */}
      {grantModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleGrantUser}
            className="w-full max-w-sm space-y-3.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--text-strong)]">
                充值流量 · {grantModal.user.email}
              </h3>
              <button type="button" onClick={() => setGrantModal(null)}>
                <X className="h-4 w-4 text-[var(--muted)]" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="mb-1 block text-[var(--muted)]">增加流量 (GB)</label>
                <input
                  type="number"
                  required
                  value={grantModal.traffic_gb}
                  onChange={(e) => setGrantModal({ ...grantModal, traffic_gb: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">顺延天数 (0=不限时)</label>
                <input
                  type="number"
                  required
                  value={grantModal.duration_days}
                  onChange={(e) => setGrantModal({ ...grantModal, duration_days: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">IP 限制（留空不变，0=不限）</label>
                <input
                  type="number"
                  min={0}
                  value={grantModal.limit_ip}
                  onChange={(e) => setGrantModal({ ...grantModal, limit_ip: e.target.value })}
                  placeholder="留空不变"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted)]">限速 Mbps（留空不变，0=不限）</label>
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={grantModal.speed_limit_mbps}
                  onChange={(e) => setGrantModal({ ...grantModal, speed_limit_mbps: e.target.value })}
                  placeholder="留空不变"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setGrantModal(null)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button type="submit" className={`rounded-lg px-4 py-1.5 text-xs font-semibold ${accentBtn}`}>
                确认发放
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
