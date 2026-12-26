export const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE !== undefined
    ? process.env.NEXT_PUBLIC_API_BASE.replace(/\/$/, "")
    : "http://localhost:8080";

export interface Post {
  id: number;
  slug: string;
  title: string;
  summary: string;
  content: string;
  tags: string[];
  published: boolean;
  created_at: string;
  updated_at: string;
}

export interface AuthUser {
  uid: number;
  id?: number;
  username: string;
  email?: string;
  role: "admin" | "user" | string;
  status?: string;
}

export interface Skill {
  id: number;
  user_id?: number;
  author_name?: string;
  slug: string;
  name: string;
  category: string;
  description: string;
  content: string;
  version: string;
  tags: string[];
  is_public: boolean;
  created_at: string;
  updated_at: string;
}

export interface Monitor {
  id: number;
  name: string;
  url: string;
  method: string;
  interval_sec: number;
  expected_code: number;
  enabled: boolean;
  last_status: "up" | "down" | "unknown";
  last_code: number;
  last_latency_ms: number;
  last_error: string;
  last_checked_at: string | null;
  created_at: string;
}

export interface DeployTask {
  id: number;
  name: string;
  work_dir: string;
  command: string;
  notes: string;
  last_status: "idle" | "running" | "success" | "failed";
  last_run_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DeployRun {
  id: number;
  task_id: number;
  task_name: string;
  status: string;
  output: string;
  exit_code: number;
  started_at: string;
  finished_at: string | null;
}

export interface SystemMetrics {
  hostname: string;
  os: string;
  platform: string;
  arch: string;
  uptime_sec: number;
  cpu_cores: number;
  cpu_percent: number;
  mem_total_bytes: number;
  mem_used_bytes: number;
  mem_percent: number;
  disk_total_bytes: number;
  disk_used_bytes: number;
  disk_percent: number;
  goroutines: number;
  timestamp: number;
}

export interface PublicSummary {
  posts_count: number;
  public_skills_count: number;
  monitors_total: number;
  monitors_up: number;
}

const TOKEN_KEY = "hub_jwt_token";

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string) {
  if (typeof window === "undefined") return;
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
  if (typeof window === "undefined") return;
  localStorage.removeItem(TOKEN_KEY);
  // Clear legacy un-scoped device/wall cache on logout so accounts never cross-contaminate
  localStorage.removeItem("devhub_selected_device");
  localStorage.removeItem("devhub_wall_config");
}

export class ApiError extends Error {
  status: number;
  data?: Record<string, unknown>;
  constructor(message: string, status: number, data?: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getToken();
  const headers = new Headers(options.headers);
  const isRawBinaryBody =
    typeof FormData !== "undefined" && options.body instanceof FormData ||
    typeof Blob !== "undefined" && options.body instanceof Blob ||
    typeof URLSearchParams !== "undefined" && options.body instanceof URLSearchParams;
  if (!headers.has("Content-Type") && options.body && !isRawBinaryBody) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    cache: "no-store",
  });

  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let parsedData: Record<string, unknown> | undefined;
    try {
      const data = await res.json();
      parsedData = data;
      if (data?.error) msg = String(data.error);
    } catch {
      // ignore json parse failure
    }
    throw new ApiError(msg, res.status, parsedData);
  }
  if (res.status === 204) {
    return {} as T;
  }
  const text = await res.text();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, i)).toFixed(i >= 2 ? 1 : 0)} ${units[i]}`;
}

export function formatUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function formatDate(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
