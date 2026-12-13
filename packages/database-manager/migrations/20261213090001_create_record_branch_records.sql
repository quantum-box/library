-- A branch may span several Databases in one organization. A NULL base
-- reserves an ID for a draft creation. Never cascade from the main record:
-- deletion must be detected as a conflict, not silently edit an approved PR.
CREATE TABLE record_branch_records (
    tenant_id VARCHAR(29) NOT NULL,
    database_id VARCHAR(29) NOT NULL,
    branch_id VARCHAR(35) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    target_database_id VARCHAR(29) NOT NULL,
    data_id VARCHAR(31) NOT NULL,
    base_version BIGINT UNSIGNED NULL,
    base_created_at DATETIME(6) NULL,
    proposed_name VARCHAR(255) NOT NULL,
    merged_version BIGINT UNSIGNED NULL,
    PRIMARY KEY (tenant_id, database_id, branch_id, target_database_id, data_id),
    CONSTRAINT fk_record_branch_entries FOREIGN KEY (tenant_id, database_id, branch_id)
        REFERENCES record_branches (tenant_id, database_id, branch_id) ON DELETE CASCADE,
    CONSTRAINT chk_record_branch_base CHECK (
        (base_version IS NULL AND base_created_at IS NULL)
        OR (base_version IS NOT NULL AND base_version > 0 AND base_created_at IS NOT NULL)
    )
);
