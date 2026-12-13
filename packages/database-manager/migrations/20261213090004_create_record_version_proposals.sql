-- A record version has at most one originating proposal. Unchanged members
-- and convergent edits can point at a merged version but did not produce it.
-- Deleting a record also removes its provenance, just like record_versions.
CREATE TABLE record_version_proposals (
    tenant_id VARCHAR(29) NOT NULL,
    database_id VARCHAR(29) NOT NULL,
    data_id VARCHAR(31) NOT NULL,
    record_version BIGINT UNSIGNED NOT NULL,
    branch_database_id VARCHAR(29) NOT NULL,
    branch_id VARCHAR(35) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (tenant_id, database_id, data_id, record_version),
    CONSTRAINT fk_version_proposal_record FOREIGN KEY (tenant_id, database_id, data_id)
        REFERENCES data (tenant_id, object_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_version_proposal_entry FOREIGN KEY
        (tenant_id, branch_database_id, branch_id, database_id, data_id)
        REFERENCES record_branch_records (tenant_id, database_id, branch_id, target_database_id, data_id)
        ON DELETE CASCADE,
    CONSTRAINT chk_version_proposal_number CHECK (record_version > 0)
);
