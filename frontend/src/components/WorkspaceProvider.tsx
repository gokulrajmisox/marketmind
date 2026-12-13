"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { getCampaigns, getHealth, isAbortError } from "@/lib/api";

export interface WorkspaceClientOption {
  campaignId: string;
  brand: string;
  title: string;
}

export interface ApiHealthState {
  state: "checking" | "connected" | "degraded" | "offline";
  latencyMs: number | null;
  engineVersion: string;
  modelVersion: string;
  totalCampaigns: number;
  totalRequests: number;
  persistedDecisionsCount: number;
  sqliteReady: boolean;
  supabaseConnected: boolean;
  supabaseProjectRef: string | null;
  supabaseDecisionRows: number | null;
}

interface WorkspaceContextValue {
  selectedCampaignId: string;
  setSelectedCampaignId: (id: string) => void;
  clients: WorkspaceClientOption[];
  selectedClientLabel: string;
  health: ApiHealthState;
  refreshHealth: () => Promise<void>;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
}

const DEFAULT_HEALTH: ApiHealthState = {
  state: "checking",
  latencyMs: null,
  engineVersion: "2.0.0",
  modelVersion: "marketmind-v2.0",
  totalCampaigns: 0,
  totalRequests: 0,
  persistedDecisionsCount: 0,
  sqliteReady: false,
  supabaseConnected: false,
  supabaseProjectRef: null,
  supabaseDecisionRows: null,
};

const WorkspaceContext = createContext<WorkspaceContextValue>({
  selectedCampaignId: "all",
  setSelectedCampaignId: () => {},
  clients: [],
  selectedClientLabel: "All Clients",
  health: DEFAULT_HEALTH,
  refreshHealth: async () => {},
  sidebarCollapsed: false,
  setSidebarCollapsed: () => {},
});

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isLandingRoute = pathname === "/";

  const [selectedCampaignId, setSelectedCampaignIdState] = useState<string>("all");
  const [clients, setClients] = useState<WorkspaceClientOption[]>([]);
  const [health, setHealth] = useState<ApiHealthState>(DEFAULT_HEALTH);
  const [sidebarCollapsed, setSidebarCollapsedState] = useState<boolean>(false);

  useEffect(() => {
    try {
      const savedClient = window.sessionStorage.getItem("marketmind-client-scope");
      if (savedClient) setSelectedCampaignIdState(savedClient);
      const savedCollapsed = window.localStorage.getItem("marketmind-sidebar-collapsed");
      if (savedCollapsed === "1") setSidebarCollapsedState(true);
    } catch {
      // ignore storage errors
    }
  }, []);

  const setSelectedCampaignId = useCallback((id: string) => {
    setSelectedCampaignIdState(id);
    try {
      window.sessionStorage.setItem("marketmind-client-scope", id);
    } catch {
      // ignore
    }
  }, []);

  const setSidebarCollapsed = useCallback((collapsed: boolean) => {
    setSidebarCollapsedState(collapsed);
    try {
      window.localStorage.setItem("marketmind-sidebar-collapsed", collapsed ? "1" : "0");
    } catch {
      // ignore
    }
  }, []);

  const refreshHealth = useCallback(async (signal?: AbortSignal) => {
    const start = performance.now();
    try {
      const res = await getHealth({ signal });
      if (signal?.aborted) return;
      const latencyMs = Math.max(1, Math.round(performance.now() - start));
      setHealth({
        state: res.status === "ok" && res.datasetMounted ? "connected" : "degraded",
        latencyMs,
        engineVersion: res.engineVersion,
        modelVersion: res.modelVersion,
        totalCampaigns: res.totalCampaigns,
        totalRequests: res.totalRequests,
        persistedDecisionsCount: res.persistedDecisionsCount,
        sqliteReady: res.sqliteReady,
        supabaseConnected: Boolean(res.supabase?.connected),
        supabaseProjectRef: res.supabase?.projectRef ?? null,
        supabaseDecisionRows: res.supabase?.decisionRows ?? null,
      });
    } catch (err) {
      if (isAbortError(err)) return;
      setHealth((prev) => ({
        ...prev,
        state: "offline",
        latencyMs: null,
      }));
    }
  }, []);

  const clientsLoadedRef = React.useRef(false);

  useEffect(() => {
    if (isLandingRoute) return;

    const controller = new AbortController();
    refreshHealth(controller.signal);

    if (!clientsLoadedRef.current) {
      getCampaigns(undefined, { signal: controller.signal })
        .then((res) => {
          if (controller.signal.aborted) return;
          clientsLoadedRef.current = true;
          const list = res.campaigns
            .map((c) => ({
              campaignId: c.campaignId,
              brand: c.brand,
              title: c.title,
            }))
            .sort((a, b) => a.brand.localeCompare(b.brand));
          setClients(list);
        })
        .catch(() => {
          // Keep clients empty on API failure without fabricating placeholders
        });
    }

    const interval = window.setInterval(() => {
      refreshHealth();
    }, 45000);

    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [isLandingRoute, refreshHealth]);

  const selectedClient =
    selectedCampaignId === "all"
      ? null
      : clients.find((c) => c.campaignId === selectedCampaignId) ?? null;

  const selectedClientLabel = selectedClient
    ? `${selectedClient.brand}`
    : clients.length > 0
      ? `All Clients (${clients.length})`
      : "All Clients";

  return (
    <WorkspaceContext.Provider
      value={{
        selectedCampaignId,
        setSelectedCampaignId,
        clients,
        selectedClientLabel,
        health,
        refreshHealth: () => refreshHealth(),
        sidebarCollapsed,
        setSidebarCollapsed,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  return useContext(WorkspaceContext);
}
