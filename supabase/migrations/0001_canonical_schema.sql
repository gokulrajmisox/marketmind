-- Migration 0001: Canonical Marketing Intelligence Data Model
-- Preserves raw source records, explicit units, denominators, currencies, and attribution windows.

BEGIN;

CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    checksum TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenants (
    tenant_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS clients (
    client_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    industry TEXT,
    default_currency TEXT NOT NULL DEFAULT 'USD' CHECK (char_length(default_currency) = 3),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, client_id)
);

CREATE TABLE IF NOT EXISTS campaigns (
    campaign_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    client_id TEXT NOT NULL REFERENCES clients(client_id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    brand TEXT NOT NULL,
    brief_summary TEXT NOT NULL DEFAULT '',
    brief_markdown TEXT NOT NULL DEFAULT '',
    objective_summary TEXT NOT NULL DEFAULT '',
    qualifying_outcome_definition TEXT NOT NULL DEFAULT '',
    total_budget_usd NUMERIC(14, 4) CHECK (total_budget_usd IS NULL OR total_budget_usd >= 0),
    testing_allowance_usd NUMERIC(14, 4) CHECK (testing_allowance_usd IS NULL OR testing_allowance_usd >= 0),
    currency TEXT NOT NULL DEFAULT 'USD' CHECK (char_length(currency) = 3),
    decision_deadline_rule TEXT,
    source_file TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS markets (
    market_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    country_code TEXT NOT NULL,
    region_name TEXT,
    language_code TEXT,
    platform TEXT NOT NULL,
    channel TEXT NOT NULL,
    device TEXT,
    os TEXT,
    age_band TEXT,
    audience_description TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_markets_unique_scope
    ON markets (tenant_id, country_code, COALESCE(region_name, ''), platform, channel, COALESCE(language_code, ''), COALESCE(os, ''), audience_description);

CREATE TABLE IF NOT EXISTS ads (
    ad_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
    ad_source TEXT NOT NULL CHECK (ad_source IN ('campaign', 'peer')),
    brand TEXT NOT NULL,
    platform TEXT,
    cta_label TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS creative_versions (
    creative_version_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    ad_id TEXT NOT NULL REFERENCES ads(ad_id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL DEFAULT 1 CHECK (version_number >= 1),
    ad_copy TEXT,
    cta_label TEXT,
    media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video', 'carousel', 'text_only')),
    media_paths JSONB NOT NULL DEFAULT '[]'::jsonb,
    creative_tags JSONB NOT NULL DEFAULT '[]'::jsonb,
    content_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (ad_id, version_number)
);

CREATE TABLE IF NOT EXISTS metric_definitions (
    metric_key TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    platform TEXT NOT NULL DEFAULT 'canonical',
    display_name TEXT NOT NULL,
    unit TEXT NOT NULL CHECK (unit IN ('USD', 'percent', 'count', 'ratio', 'ms')),
    numerator_definition TEXT NOT NULL,
    denominator_definition TEXT,
    attribution_window_days INTEGER CHECK (attribution_window_days IS NULL OR attribution_window_days >= 0),
    currency TEXT CHECK (currency IS NULL OR char_length(currency) = 3),
    description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS marketing_requests (
    case_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
    dataset_split TEXT NOT NULL CHECK (dataset_split IN ('sample', 'scored', 'custom')),
    question TEXT NOT NULL,
    as_of_date DATE NOT NULL,
    decision_deadline DATE NOT NULL,
    budget_usd NUMERIC(14, 4) NOT NULL CHECK (budget_usd >= 0),
    currency TEXT NOT NULL DEFAULT 'USD' CHECK (char_length(currency) = 3),
    objective TEXT NOT NULL CHECK (objective IN ('cost_per_outcome', 'net_value', 'max_confirmed_outcomes')),
    success_event TEXT NOT NULL,
    outcome_value_usd NUMERIC(14, 4),
    incentive_cost_usd NUMERIC(14, 4),
    secondary_metric TEXT NOT NULL,
    secondary_operator TEXT NOT NULL CHECK (secondary_operator IN ('<=', '>=')),
    secondary_limit_pct NUMERIC(8, 4) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS case_scopes (
    scope_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    case_id TEXT REFERENCES marketing_requests(case_id) ON DELETE SET NULL,
    market_id TEXT REFERENCES markets(market_id) ON DELETE SET NULL,
    country TEXT NOT NULL,
    region TEXT,
    audience TEXT NOT NULL,
    platform TEXT NOT NULL,
    channel TEXT NOT NULL,
    device TEXT,
    os TEXT,
    language TEXT,
    age_band TEXT,
    eligible BOOLEAN,
    max_spend_usd NUMERIC(14, 4) CHECK (max_spend_usd IS NULL OR max_spend_usd >= 0)
);

CREATE TABLE IF NOT EXISTS performance_observations (
    observation_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    source_table TEXT NOT NULL,
    source_id TEXT NOT NULL,
    ad_id TEXT NOT NULL REFERENCES ads(ad_id) ON DELETE CASCADE,
    scope_id TEXT NOT NULL REFERENCES case_scopes(scope_id) ON DELETE CASCADE,
    delivery_id TEXT,
    metric_key TEXT NOT NULL,
    raw_value NUMERIC(18, 6),
    normalized_value NUMERIC(18, 6),
    numerator NUMERIC(18, 6),
    denominator NUMERIC(18, 6),
    unit TEXT NOT NULL,
    currency TEXT,
    attribution_window_days INTEGER,
    reporting_period_start DATE NOT NULL,
    reporting_period_end DATE NOT NULL,
    reported_on DATE NOT NULL,
    settles_on DATE,
    status TEXT NOT NULL CHECK (status IN ('confirmed', 'pending', 'unavailable', 'partial_window', 'projected')),
    measurement_definition TEXT,
    raw_payload JSONB NOT NULL,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, source_table, source_id)
);

CREATE TABLE IF NOT EXISTS raw_ingestion_batches (
    batch_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    source_name TEXT NOT NULL,
    source_format TEXT NOT NULL CHECK (source_format IN ('csv', 'json', 'sqlite', 'markdown')),
    content_sha256 TEXT NOT NULL,
    total_records INTEGER NOT NULL DEFAULT 0,
    accepted_records INTEGER NOT NULL DEFAULT 0,
    duplicate_records INTEGER NOT NULL DEFAULT 0,
    error_records INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'completed_with_errors', 'failed')),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    UNIQUE (tenant_id, source_name, content_sha256)
);

CREATE TABLE IF NOT EXISTS raw_records (
    raw_record_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    batch_id TEXT NOT NULL REFERENCES raw_ingestion_batches(batch_id) ON DELETE CASCADE,
    source_table TEXT NOT NULL,
    source_id TEXT NOT NULL,
    payload JSONB NOT NULL,
    record_hash TEXT NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, source_table, source_id, record_hash)
);

CREATE TABLE IF NOT EXISTS import_errors (
    error_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    batch_id TEXT NOT NULL REFERENCES raw_ingestion_batches(batch_id) ON DELETE CASCADE,
    source_table TEXT NOT NULL,
    source_row_ref TEXT NOT NULL,
    error_code TEXT NOT NULL,
    error_message TEXT NOT NULL,
    raw_payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO schema_migrations (version, description, checksum)
VALUES ('0001', 'Canonical campaign data model and raw ingestion ledger', 'mm-0001-v1')
ON CONFLICT (version) DO NOTHING;

COMMIT;
