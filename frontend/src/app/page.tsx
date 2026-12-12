import React from "react";
import { LandingExperience } from "@/components/landing/LandingExperience";
import type { CampaignListItem, DecisionDetailResponse, OverviewResponse } from "@/lib/types";

export const dynamic = "force-dynamic";

async function loadLandingData() {
  const apiBase = process.env.MARKETMIND_API_URL || "http://127.0.0.1:3001";
  try {
    const [ovRes, campRes, caseRes] = await Promise.all([
      fetch(`${apiBase}/api/v1/overview`, { cache: "no-store" }),
      fetch(`${apiBase}/api/v1/campaigns`, { cache: "no-store" }),
      fetch(`${apiBase}/api/v1/decisions/case_01`, { cache: "no-store" }),
    ]);
    const overview = ovRes.ok ? ((await ovRes.json()) as OverviewResponse) : null;
    const camps = campRes.ok ? ((await campRes.json()) as { campaigns: CampaignListItem[] }).campaigns : [];
    const featuredCase = caseRes.ok ? ((await caseRes.json()) as DecisionDetailResponse) : null;
    return { overview, campaigns: camps, featuredCase };
  } catch {
    return { overview: null, campaigns: [], featuredCase: null };
  }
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
