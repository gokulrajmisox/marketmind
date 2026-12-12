use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DecisionStatus {
    Generated,
    PendingReview,
    Approved,
    Rejected,
    Modified,
    Implemented,
    OutcomeRecorded,
    Evaluated,
}

impl DecisionStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Generated => "generated",
            Self::PendingReview => "pending_review",
            Self::Approved => "approved",
            Self::Rejected => "rejected",
            Self::Modified => "modified",
            Self::Implemented => "implemented",
            Self::OutcomeRecorded => "outcome_recorded",
            Self::Evaluated => "evaluated",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "generated" => Some(Self::Generated),
            "pending_review" => Some(Self::PendingReview),
            "approved" => Some(Self::Approved),
            "rejected" => Some(Self::Rejected),
            "modified" => Some(Self::Modified),
            "implemented" => Some(Self::Implemented),
            "outcome_recorded" => Some(Self::OutcomeRecorded),
            "evaluated" => Some(Self::Evaluated),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DecisionCategory {
    IncreaseBudget,
    ReduceBudget,
    ReallocateBudget,
    TestNewCreative,
    MonitorPerformance,
    InsufficientEvidence,
    KeepBudgetUnallocated,
}

impl DecisionCategory {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::IncreaseBudget => "increase_budget",
            Self::ReduceBudget => "reduce_budget",
            Self::ReallocateBudget => "reallocate_budget",
            Self::TestNewCreative => "test_new_creative",
            Self::MonitorPerformance => "monitor_performance",
            Self::InsufficientEvidence => "insufficient_evidence",
            Self::KeepBudgetUnallocated => "keep_budget_unallocated",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Client {
    pub client_id: String,
    pub tenant_id: String,
    pub name: String,
    pub industry: Option<String>,
    pub default_currency: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Campaign {
    pub campaign_id: String,
    pub tenant_id: String,
    pub client_id: String,
    pub title: String,
    pub brand: String,
    pub brief_summary: String,
    pub brief_markdown: String,
    pub objective_summary: String,
    pub qualifying_outcome_definition: String,
    pub total_budget_usd: Option<f64>,
    pub testing_allowance_usd: Option<f64>,
    pub currency: String,
    pub decision_deadline_rule: Option<String>,
    pub source_file: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Ad {
    pub ad_id: String,
    pub tenant_id: String,
    pub campaign_id: String,
    pub ad_source: String,
    pub brand: String,
    pub platform: Option<String>,
    pub cta_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreativeVersion {
    pub creative_version_id: String,
    pub tenant_id: String,
    pub ad_id: String,
    pub version_number: i64,
    pub ad_copy: Option<String>,
    pub cta_label: Option<String>,
    pub media_type: String,
    pub media_paths: Vec<String>,
    pub creative_tags: Vec<String>,
    pub content_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Market {
    pub market_id: String,
    pub tenant_id: String,
    pub country_code: String,
    pub region_name: Option<String>,
    pub language_code: Option<String>,
    pub platform: String,
    pub channel: String,
    pub device: Option<String>,
    pub os: Option<String>,
    pub age_band: Option<String>,
    pub audience_description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetricDefinition {
    pub metric_key: String,
    pub tenant_id: String,
    pub platform: String,
    pub display_name: String,
    pub unit: String,
    pub numerator_definition: String,
    pub denominator_definition: Option<String>,
    pub attribution_window_days: Option<i64>,
    pub currency: Option<String>,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketingRequest {
    pub case_id: String,
    pub tenant_id: String,
    pub campaign_id: String,
    pub dataset_split: String,
    pub question: String,
    pub as_of_date: String,
    pub decision_deadline: String,
    pub budget_usd: f64,
    pub currency: String,
    pub objective: String,
    pub success_event: String,
    pub outcome_value_usd: Option<f64>,
    pub incentive_cost_usd: Option<f64>,
    pub secondary_metric: String,
    pub secondary_operator: String,
    pub secondary_limit_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaseScope {
    pub scope_id: String,
    pub tenant_id: String,
    pub case_id: Option<String>,
    pub market_id: Option<String>,
    pub country: String,
    pub region: Option<String>,
    pub audience: String,
    pub platform: String,
    pub channel: String,
    pub device: Option<String>,
    pub os: Option<String>,
    pub language: Option<String>,
    pub age_band: Option<String>,
    pub eligible: Option<bool>,
    pub max_spend_usd: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PerformanceObservation {
    pub observation_id: String,
    pub tenant_id: String,
    pub source_table: String,
    pub source_id: String,
    pub ad_id: String,
    pub scope_id: String,
    pub delivery_id: Option<String>,
    pub metric_key: String,
    pub raw_value: Option<f64>,
    pub normalized_value: Option<f64>,
    pub numerator: Option<f64>,
    pub denominator: Option<f64>,
    pub unit: String,
    pub currency: Option<String>,
    pub attribution_window_days: Option<i64>,
    pub reporting_period_start: String,
    pub reporting_period_end: String,
    pub reported_on: String,
    pub settles_on: Option<String>,
    pub status: String,
    pub measurement_definition: Option<String>,
    pub raw_payload: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AllocationInput {
    pub ad_id: String,
    pub scope_id: String,
    pub allocation_usd: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConstraintValidationResult {
    pub constraint_name: String,
    pub constraint_type: String,
    pub operator: Option<String>,
    pub threshold_value: Option<f64>,
    pub observed_value: Option<f64>,
    pub passed: Option<bool>,
    pub status: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportErrorRecord {
    pub source_table: String,
    pub source_row_ref: String,
    pub error_code: String,
    pub error_message: String,
    pub raw_payload: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportReport {
    pub batch_id: String,
    pub status: String,
    pub total_records: usize,
    pub accepted_records: usize,
    pub duplicate_records: usize,
    pub error_records: usize,
    pub errors: Vec<ImportErrorRecord>,
}
