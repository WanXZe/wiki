"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { ApiError, apiFetch, clearToken, getToken, type AuthUser } from "@/lib/api";

export interface DeviceInfo {
  id: number;
  user_id?: number;
  name: string;
  host: string;
  port: number;
  username: string;
  auth_type?: string;
  os_info?: string;
  tags?: string;
  is_local?: boolean;
}

export const LOCAL_DEVICE: DeviceInfo = {
  id: 0,
  name: "本机 (Localhost)",
  host: "127.0.0.1",
  port: 0,
  username: "local",
  is_local: true,
};

export interface BlogWallConfig {
  url: string;
  opacity: number;
  blur: number;
  glass: boolean;
  clickEnabled: boolean;
  clickColor: string;
  clickSize: number;
}

export const DEFAULT_WALL: BlogWallConfig = {
  url: "",
  opacity: 72,
  blur: 6,
  glass: true,
  clickEnabled: true,
  clickColor: "",
  clickSize: 26,
};

export interface ModuleSidebarSlot {
  id: string;
  label: string;
  content: React.ReactNode;
}

interface WorkspaceContextValue {
  // Multi-user auth identity
  currentUser: AuthUser | null;
  authLoading: boolean;
  refreshUser: () => Promise<AuthUser | null>;
  logout: () => void;

  // Left sidebar mode: main nav OR active module's own sidebar
  sidebarMode: "nav" | "module";
  setSidebarMode: (m: "nav" | "module") => void;

  // Generic module sidebar slot (when null -> "主站导航" fills 100% width; when set -> 50/50 split)
  moduleSidebar: ModuleSidebarSlot | null;
  setModuleSidebar: (slot: ModuleSidebarSlot | null) => void;

  // Generic top module navigation bar slot (rendered at top of main area)
  topBarContent: React.ReactNode | null;
  setTopBarContent: (node: React.ReactNode | null) => void;

  // DevOps active device (scoped per user uid)
  selectedDevice: DeviceInfo;
  setSelectedDevice: (d: DeviceInfo) => void;

  // Wallpaper & click FX (scoped per user uid)
  wall: BlogWallConfig;
  setWall: (w: BlogWallConfig) => void;

  // Toast notification
  toast: string;
  showToast: (msg: string) => void;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

function deviceStorageKey(uid?: number | null) {
  return uid ? `devhub_selected_device_u${uid}` : "devhub_selected_device_guest";
}

function wallStorageKey(uid?: number | null) {
  return uid ? `devhub_wall_config_u${uid}` : "devhub_wall_config_guest";
}

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [sidebarMode, setSidebarMode] = useState<"nav" | "module">("nav");
  const [moduleSidebar, setModuleSidebar] = useState<ModuleSidebarSlot | null>(null);
  const [topBarContent, setTopBarContent] = useState<React.ReactNode | null>(null);
  const [selectedDevice, setSelectedDeviceState] = useState<DeviceInfo>(LOCAL_DEVICE);
  const [wall, setWallState] = useState<BlogWallConfig>(DEFAULT_WALL);
  const [toast, setToast] = useState("");
  const authReqSeqRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  const loadUserScopedPrefs = useCallback((user: AuthUser | null) => {
    try {
      const savedDev = localStorage.getItem(deviceStorageKey(user?.uid));
      if (savedDev) {
        const parsed = JSON.parse(savedDev) as DeviceInfo;
        if (parsed && typeof parsed.id === "number" && (user?.role === "admin" || parsed.id !== 0)) {
          setSelectedDeviceState(parsed);
        } else {
          setSelectedDeviceState(LOCAL_DEVICE);
        }
      } else {
        setSelectedDeviceState(LOCAL_DEVICE);
      }

      const savedWall = localStorage.getItem(wallStorageKey(user?.uid));
      if (savedWall) {
        setWallState({ ...DEFAULT_WALL, ...JSON.parse(savedWall) });
      } else {
        setWallState(DEFAULT_WALL);
      }
    } catch {
      setSelectedDeviceState(LOCAL_DEVICE);
      setWallState(DEFAULT_WALL);
    }
  }, []);

  const refreshUser = useCallback(async (): Promise<AuthUser | null> => {
    const seq = ++authReqSeqRef.current;
    const token = getToken();
    if (!token) {
      setCurrentUser(null);
      setAuthLoading(false);
      loadUserScopedPrefs(null);
      return null;
    }
    setAuthLoading(true);
    try {
      const res = await apiFetch<{ user: AuthUser }>("/api/auth/me");
      if (seq !== authReqSeqRef.current) return null;
      const u = res.user;
      const normalized: AuthUser = {
        uid: u.uid ?? u.id ?? 0,
        id: u.id ?? u.uid ?? 0,
        username: u.username,
        email: u.email ?? "",
        role: u.role,
        status: u.status,
      };
      setCurrentUser(normalized);
      loadUserScopedPrefs(normalized);
      return normalized;
    } catch (err) {
      if (seq !== authReqSeqRef.current) return null;
      // Only clear credentials on definitive 401/403; preserve session across transient 5xx/network glitches
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        clearToken();
        setCurrentUser(null);
        loadUserScopedPrefs(null);
      }
      return null;
    } finally {
      if (seq === authReqSeqRef.current) {
        setAuthLoading(false);
      }
    }
  }, [loadUserScopedPrefs]);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const logout = useCallback(() => {
    authReqSeqRef.current++;
    clearToken();
    setCurrentUser(null);
    setModuleSidebar(null);
    setTopBarContent(null);
    setSidebarMode("nav");
    setSelectedDeviceState(LOCAL_DEVICE);
    setWallState(DEFAULT_WALL);
  }, []);

  // Automatically snap back to main nav if current module has no sidebar
  useEffect(() => {
    if (!moduleSidebar && sidebarMode === "module") {
      setSidebarMode("nav");
    }
  }, [moduleSidebar, sidebarMode]);

  const setSelectedDevice = useCallback(
    (d: DeviceInfo) => {
      setSelectedDeviceState(d);
      try {
        localStorage.setItem(deviceStorageKey(currentUser?.uid), JSON.stringify(d));
      } catch {
        // ignore
      }
    },
    [currentUser?.uid]
  );

  const setWall = useCallback(
    (w: BlogWallConfig) => {
      setWallState(w);
      try {
        localStorage.setItem(wallStorageKey(currentUser?.uid), JSON.stringify(w));
      } catch {
        // ignore
      }
    },
    [currentUser?.uid]
  );

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast("");
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  return (
    <WorkspaceContext.Provider
      value={{
        currentUser,
        authLoading,
        refreshUser,
        logout,
        sidebarMode,
        setSidebarMode,
        moduleSidebar,
        setModuleSidebar,
        topBarContent,
        setTopBarContent,
        selectedDevice,
        setSelectedDevice,
        wall,
        setWall,
        toast,
        showToast,
      }}
    >
      {children}
      {toast && (
        <div className="fixed bottom-6 right-6 z-50 rounded-xl border border-[var(--accent-ring)] bg-[var(--surface)] px-4 py-2.5 text-sm font-medium text-[var(--text-strong)] shadow-2xl backdrop-blur-md">
          {toast}
        </div>
      )}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used within WorkspaceProvider");
  return ctx;
}
