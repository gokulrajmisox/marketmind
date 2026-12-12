use rusqlite::{params, Connection, Result as SqlResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvidenceItemInput {
    pub source_id: String,
    pub source_table: String,
    pub original_value: Value,
    pub normalized_value: Value,
    pub transformation: String,
    pub reporting_period_start: Option<String>,
    pub reporting_period_end: Option<String>,
    pub metric_definition: Option<String>,
    pub comparison_limitations: Option<String>,
    pub statistical_method: Option<String>,
    pub support_note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvidenceSnapshotSummary {
    pub snapshot_id: String,
    pub snapshot_sha256: String,
    pub record_count: usize,
}

pub fn sha256_hex(input: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input);
    hex::encode(hasher.finalize())
}

pub fn compute_snapshot_hash(case_id: &str, as_of_date: &str, items: &[EvidenceItemInput]) -> String {
    let mut canonical_rows: Vec<String> = items
        .iter()
        .map(|item| {
            format!(
                "{}|{}|{}|{}|{}",
                item.source_table,
                item.source_id,
                item.original_value,
                item.normalized_value,
                item.transformation
            )
        })
        .collect();
    canonical_rows.sort();
    let payload = format!("{}|{}|{}", case_id, as_of_date, canonical_rows.join("\n"));
    sha256_hex(payload.as_bytes())
}

pub fn create_or_reuse_snapshot(
    conn: &Connection,
    tenant_id: &str,
    case_id: &str,
    as_of_date: &str,
    items: &[EvidenceItemInput],
) -> SqlResult<EvidenceSnapshotSummary> {
    let snapshot_sha256 = compute_snapshot_hash(case_id, as_of_date, items);
    let existing: Option<String> = conn
        .query_row(
            "SELECT snapshot_id FROM evidence_snapshots
             WHERE tenant_id = ?1 AND case_id = ?2 AND as_of_date = ?3 AND snapshot_sha256 = ?4",
            params![tenant_id, case_id, as_of_date, snapshot_sha256],
            |row| row.get(0),
        )
        .ok();

    if let Some(snapshot_id) = existing {
        return Ok(EvidenceSnapshotSummary {
            snapshot_id,
            snapshot_sha256,
            record_count: items.len(),
        });
    }

    let snapshot_id = format!("snap_{}", Uuid::new_v4().simple());
    conn.execute(
        "INSERT INTO evidence_snapshots (snapshot_id, tenant_id, case_id, as_of_date, snapshot_sha256, record_count)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            snapshot_id,
            tenant_id,
            case_id,
            as_of_date,
            snapshot_sha256,
            items.len() as i64
        ],
    )?;

    for item in items {
        let rec_id = format!("evr_{}", Uuid::new_v4().simple());
        conn.execute(
            "INSERT INTO evidence_records (
                evidence_record_id, tenant_id, snapshot_id, source_id, source_table,
                original_value, normalized_value, transformation,
                reporting_period_start, reporting_period_end,
                metric_definition, comparison_limitations, statistical_method, support_note
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                rec_id,
                tenant_id,
                snapshot_id,
                item.source_id,
                item.source_table,
                item.original_value.to_string(),
                item.normalized_value.to_string(),
                item.transformation,
                item.reporting_period_start,
                item.reporting_period_end,
                item.metric_definition,
                item.comparison_limitations,
                item.statistical_method,
                item.support_note,
            ],
        )?;
    }

    Ok(EvidenceSnapshotSummary {
        snapshot_id,
        snapshot_sha256,
        record_count: items.len(),
    })
}
