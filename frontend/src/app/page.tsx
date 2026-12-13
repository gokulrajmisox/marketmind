import React from "react";
import { headers } from "next/headers";
import { LandingExperience } from "@/components/landing/LandingExperience";
import type { CampaignListItem, DecisionDetailResponse, OverviewResponse } from "@/lib/types";

export const dynamic = "force-dynamic";

async function resolveApiBase(): Promise<string> {
  const configured = process.env.MARKETMIND_API_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }

  try {
    const headerList = await headers();
    const host = headerList.get("x-forwarded-host") ?? headerList.get("host");
    if (host) {
      const proto =
        headerList.get("x-forwarded-proto") ??
        (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
      return `${proto}://${host}`;
    }
  } catch {
    // Fall through to local fallback when headers are unavailable outside request scope
  }

  return "http://127.0.0.1:3001";
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 3500): Promise<T | null> {
  try {
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function loadLandingData() {
  const apiBase = await resolveApiBase();
  const [overview, campsRes, featuredCase] = await Promise.all([
    fetchJsonWithTimeout<OverviewResponse>(`${apiBase}/api/v1/overview`),
    fetchJsonWithTimeout<{ campaigns: CampaignListItem[] }>(`${apiBase}/api/v1/campaigns`),
    fetchJsonWithTimeout<DecisionDetailResponse>(`${apiBase}/api/v1/decisions/case_01`),
  ]);

  return {
    overview,
    campaigns: campsRes?.campaigns ?? [],
    featuredCase,
  };
}

export default async function HomePage() {
  const data = await loadLandingData();
  return (
    <LandingExperience
      overview={data.overview}
      campaigns={data.campaigns}
      featuredCase={data.featuredCase}
    />
  );
}
