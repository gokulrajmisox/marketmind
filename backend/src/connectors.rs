use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ConnectorError {
    #[error("connector not configured: {0}")]
    NotConfigured(String),
    #[error("normalization failed for platform metric {metric}: {reason}")]
    NormalizationFailed { metric: String, reason: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlatformCapabilities {
    pub platform: String,
    pub supports_ab_tests: bool,
    pub supports_video_segments: bool,
    pub currency_unit_scale: f64,
    pub default_attribution_window_days: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NormalizedExternalObservation {
    pub source_platform: String,
    pub external_record_id: String,
    pub campaign_external_id: String,
    pub ad_external_id: String,
    pub currency: String,
    pub spend_usd: f64,
    pub impressions: i64,
    pub clicks: i64,
    pub attribution_window_days: i64,
    pub reporting_date: String,
    pub raw_metric_name: String,
}

/// Platform synchronization interface for external ad APIs.
/// Challenge benchmark execution never depends on live network connectors.
pub trait AdPlatformConnector: Send + Sync {
    fn platform_name(&self) -> &'static str;
    fn capabilities(&self) -> PlatformCapabilities;
    fn normalize_observation(
        &self,
        raw_payload: &serde_json::Value,
    ) -> Result<NormalizedExternalObservation, ConnectorError>;
}

pub struct MetaMarketingConnector;
pub struct GoogleAdsConnector;
pub struct TikTokMarketingConnector;

impl AdPlatformConnector for MetaMarketingConnector {
    fn platform_name(&self) -> &'static str {
        "meta_marketing_api"
    }

    fn capabilities(&self) -> PlatformCapabilities {
        PlatformCapabilities {
            platform: "Meta".to_string(),
            supports_ab_tests: true,
            supports_video_segments: true,
            currency_unit_scale: 1.0,
            default_attribution_window_days: 7,
        }
    }

    fn normalize_observation(
        &self,
        raw_payload: &serde_json::Value,
    ) -> Result<NormalizedExternalObservation, ConnectorError> {
        let spend = raw_payload["spend"]
            .as_f64()
            .ok_or_else(|| ConnectorError::NormalizationFailed {
                metric: "spend".into(),
                reason: "missing numeric spend".into(),
            })?;
        Ok(NormalizedExternalObservation {
            source_platform: self.platform_name().to_string(),
            external_record_id: raw_payload["insight_id"].as_str().unwrap_or("unknown").to_string(),
            campaign_external_id: raw_payload["campaign_id"].as_str().unwrap_or("").to_string(),
            ad_external_id: raw_payload["ad_id"].as_str().unwrap_or("").to_string(),
            currency: raw_payload["account_currency"].as_str().unwrap_or("USD").to_string(),
            spend_usd: spend,
            impressions: raw_payload["impressions"].as_i64().unwrap_or(0),
            clicks: raw_payload["clicks"].as_i64().unwrap_or(0),
            attribution_window_days: raw_payload["attribution_days"].as_i64().unwrap_or(7),
            reporting_date: raw_payload["date_start"].as_str().unwrap_or("").to_string(),
            raw_metric_name: "meta.insights.spend".to_string(),
        })
    }
}

impl AdPlatformConnector for GoogleAdsConnector {
    fn platform_name(&self) -> &'static str {
        "google_ads_api"
    }

    fn capabilities(&self) -> PlatformCapabilities {
        PlatformCapabilities {
            platform: "Google Ads".to_string(),
            supports_ab_tests: true,
            supports_video_segments: true,
            currency_unit_scale: 1_000_000.0,
            default_attribution_window_days: 30,
        }
    }

    fn normalize_observation(
        &self,
        raw_payload: &serde_json::Value,
    ) -> Result<NormalizedExternalObservation, ConnectorError> {
        let micros = raw_payload["metrics"]["costMicros"]
            .as_f64()
            .ok_or_else(|| ConnectorError::NormalizationFailed {
                metric: "metrics.costMicros".into(),
                reason: "missing numeric costMicros".into(),
            })?;
        Ok(NormalizedExternalObservation {
            source_platform: self.platform_name().to_string(),
            external_record_id: raw_payload["resourceName"].as_str().unwrap_or("unknown").to_string(),
            campaign_external_id: raw_payload["campaign"]["id"].as_str().unwrap_or("").to_string(),
            ad_external_id: raw_payload["adGroupAd"]["ad"]["id"].as_str().unwrap_or("").to_string(),
            currency: raw_payload["customer"]["currencyCode"].as_str().unwrap_or("USD").to_string(),
            spend_usd: micros / 1_000_000.0,
            impressions: raw_payload["metrics"]["impressions"].as_i64().unwrap_or(0),
            clicks: raw_payload["metrics"]["clicks"].as_i64().unwrap_or(0),
            attribution_window_days: raw_payload["attributionWindowDays"].as_i64().unwrap_or(30),
            reporting_date: raw_payload["segments"]["date"].as_str().unwrap_or("").to_string(),
            raw_metric_name: "google_ads.metrics.costMicros".to_string(),
        })
    }
}

impl AdPlatformConnector for TikTokMarketingConnector {
    fn platform_name(&self) -> &'static str {
        "tiktok_marketing_api"
    }

    fn capabilities(&self) -> PlatformCapabilities {
        PlatformCapabilities {
            platform: "TikTok".to_string(),
            supports_ab_tests: true,
            supports_video_segments: true,
            currency_unit_scale: 1.0,
            default_attribution_window_days: 7,
        }
    }

    fn normalize_observation(
        &self,
        raw_payload: &serde_json::Value,
    ) -> Result<NormalizedExternalObservation, ConnectorError> {
        let stat_cost = raw_payload["metrics"]["stat_cost"]
            .as_f64()
            .ok_or_else(|| ConnectorError::NormalizationFailed {
                metric: "metrics.stat_cost".into(),
                reason: "missing numeric stat_cost".into(),
            })?;
        Ok(NormalizedExternalObservation {
            source_platform: self.platform_name().to_string(),
            external_record_id: raw_payload["dimensions"]["stat_time_day"].as_str().unwrap_or("unknown").to_string(),
            campaign_external_id: raw_payload["dimensions"]["campaign_id"].as_str().unwrap_or("").to_string(),
            ad_external_id: raw_payload["dimensions"]["ad_id"].as_str().unwrap_or("").to_string(),
            currency: raw_payload["currency"].as_str().unwrap_or("USD").to_string(),
            spend_usd: stat_cost,
            impressions: raw_payload["metrics"]["show_cnt"].as_i64().unwrap_or(0),
            clicks: raw_payload["metrics"]["click_cnt"].as_i64().unwrap_or(0),
            attribution_window_days: raw_payload["attribution_window_days"].as_i64().unwrap_or(7),
            reporting_date: raw_payload["dimensions"]["stat_time_day"].as_str().unwrap_or("").to_string(),
            raw_metric_name: "tiktok.metrics.stat_cost".to_string(),
        })
    }
}
