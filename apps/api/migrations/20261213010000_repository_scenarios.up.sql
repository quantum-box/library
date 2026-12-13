-- The content and base are append-only. The decision columns are written
-- together once. A NULL version is a pending or rejected proposal.
CREATE TABLE IF NOT EXISTS repository_scenarios (
    sequence_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    id CHAR(36) NOT NULL UNIQUE,
    repo_id VARCHAR(29) NOT NULL,
    org_id VARCHAR(64) NOT NULL,
    -- Model keys are case-sensitive ASCII identifiers on both MySQL and TiDB.
    model VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    base BIGINT UNSIGNED NOT NULL,
    kind VARCHAR(16) NOT NULL,
    title VARCHAR(140) NOT NULL,
    reason TEXT NOT NULL,
    effective_on DATE NOT NULL,
    created_by VARCHAR(128) NOT NULL,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    snapshot JSON NOT NULL,
    passed BOOLEAN NOT NULL,
    version BIGINT UNSIGNED NULL,
    reviewed_by VARCHAR(128) NULL,
    reviewed_at TIMESTAMP(6) NULL,
    review_note TEXT NULL,
    UNIQUE KEY one_accepted_revision (repo_id, org_id, model, version),
    INDEX scenario_history (repo_id, org_id, sequence_id),
    INDEX model_history (repo_id, org_id, model, sequence_id),
    INDEX effective_scenarios (repo_id, org_id, model, effective_on, version),
    CONSTRAINT scenario_repo FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE,
    CONSTRAINT scenario_decision CHECK (
        (reviewed_at IS NULL AND reviewed_by IS NULL AND review_note IS NULL AND version IS NULL)
        OR (reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL AND review_note IS NOT NULL)
    ),
    CONSTRAINT scenario_next_version CHECK (version IS NULL OR version = base + 1),
    CONSTRAINT scenario_eligible CHECK (kind IN ('policy', 'records') OR
        (kind = 'plan' AND base > 0 AND (version IS NULL OR passed)))
);

-- An index into frozen snapshots. This is deliberately independent of
-- the live record, so deleting a record does not remove its history.
CREATE TABLE IF NOT EXISTS repository_scenario_records (
    data_id VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    scenario_seq BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (data_id, scenario_seq),
    CONSTRAINT scenario_records_version FOREIGN KEY (scenario_seq)
        REFERENCES repository_scenarios(sequence_id) ON DELETE CASCADE
);
