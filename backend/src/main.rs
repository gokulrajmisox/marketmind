use marketmind_backend::api::{router, AppState};
use marketmind_backend::db::DbPool;
use marketmind_backend::ingest::ingest_hackerrank_dataset;
use std::path::PathBuf;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::from_default_env().add_directive("info".parse().unwrap()))
        .init();

    let args: Vec<String> = std::env::args().collect();
    let db_path = std::env::var("MARKETMIND_DB_PATH")
        .unwrap_or_else(|_| "./data/marketmind.db".to_string());
    let dataset_dir = PathBuf::from(std::env::var("MARKETMIND_DATASET_DIR").unwrap_or_else(|_| {
        r"C:\Users\gokul\.gemini\antigravity\scratch\hackerrank-orchestrate-december26\dataset"
            .to_string()
    }));

    let db = DbPool::open(&db_path).expect("failed to open MarketMind database");
    db.run_migrations().expect("failed to run migrations");

    if args.iter().any(|a| a == "--ingest-only") {
        let rep = db
            .with_conn(|conn| ingest_hackerrank_dataset(conn, "default", &dataset_dir))
            .expect("ingestion failed");
        println!(
            "{}",
            serde_json::to_string_pretty(&rep).unwrap()
        );
        return;
    }

    // Auto-ingest dataset if empty
    let count: i64 = db.with_conn(|conn| {
        conn.query_row("SELECT COUNT(*) FROM campaigns WHERE tenant_id = 'default'", [], |r| r.get(0))
            .unwrap_or(0)
    });
    if count == 0 && dataset_dir.exists() {
        tracing::info!("Ingesting dataset from {}", dataset_dir.display());
        let rep = db
            .with_conn(|conn| ingest_hackerrank_dataset(conn, "default", &dataset_dir))
            .expect("initial dataset ingestion failed");
        tracing::info!("Ingested {} records", rep.accepted_records);
    }

    let media_dir = dataset_dir.join("media");
    let app = router(AppState { db, media_dir });
    let addr = std::env::var("MARKETMIND_BIND").unwrap_or_else(|_| "127.0.0.1:8080".to_string());
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .expect("failed to bind server");
    tracing::info!("MarketMind API listening on http://{}", addr);
    axum::serve(listener, app).await.unwrap();
}
