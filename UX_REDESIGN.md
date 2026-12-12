# MarketMind UX Simplification & Architecture Map

## 1. Identified UX Problems in Previous Layout
1. **Six competing destinations** (`Overview`, `Campaigns`, `Decision Inbox`, `Budget Planner`, `Evidence Library`, `Decision History`) forced marketers to jump across screens to answer a single approval question.
2. **Technical leakage in primary UI**: internal IDs (`scope_110`, `ad_12`, `case_01`, `sample / scored`), snake_case metric keys (`seven_day_uninstall_rate`, `cost_per_outcome`), and snapshot hashes appeared at the top level instead of plain-English business meaning.
3. **Disconnected motion lifecycle**: Lenis lived only inside the landing page without unified GSAP page transitions (`250–450ms`) or coordinated Landing-to-Workspace choreography.

## 2. Simplified 4-Destination Information Architecture

| Destination | Primary Question Answered | Key Content & Contextual Disclosures |
| :--- | :--- | :--- |
| **Landing (`/`)** | Why MarketMind? | Hero 3D allocation landscape, 3-question storytelling rhythm, interactive preview, expressive transition into workspace. |
| **Overview (`/overview`)** | *What is happening with my campaigns?* | 10-second portfolio view: Total Campaign Budget, Primary Business Result, Campaigns Requiring Attention, Pending Recommendations, Latest Decisions. |
| **Campaigns (`/campaigns`, `/campaigns/[id]`)** | *How are individual campaigns performing?* | Plain-English campaign directory & detailed creative/market performance, A/B proof, and open recommendations. |
| **Recommendations (`/recommendations`, `/recommendations/[caseId]`)** | *What should I change, and should I approve it?* | Signature 7-question Decision Review, inline interactive budget preview slider, contextual "View supporting evidence" disclosure, and Approve / Reject flow. (`/inbox` redirects seamlessly.) |
| **History (`/history`)** | *What did we decide and what actually happened?* | Chronological record of approvals, rejections with reasons, budget changes, and measured follow-up outcomes (strictly separated from model projections). |

*Note: Contextual budget simulation and source provenance are embedded directly inside Recommendations and Campaigns; `/budget` and `/evidence` remain accessible via direct URL or contextual drawers without crowding primary navigation.*
