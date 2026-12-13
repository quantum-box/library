-- One named branch and its single review thread. Revision is the CAS token
-- for the whole proposal, independent of the revisions on the main records.
CREATE TABLE record_branches (
    tenant_id VARCHAR(29) NOT NULL,
    database_id VARCHAR(29) NOT NULL,
    branch_id VARCHAR(35) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name VARCHAR(120) NOT NULL,
    author_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    revision BIGINT UNSIGNED NOT NULL,
    status VARCHAR(20) NOT NULL,
    active TINYINT NULL,
    title VARCHAR(255) NULL,
    description TEXT NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    PRIMARY KEY (tenant_id, database_id, branch_id),
    UNIQUE KEY uq_record_branch_active_name (tenant_id, database_id, name, active),
    CONSTRAINT fk_record_branch_directory FOREIGN KEY (tenant_id, database_id)
        REFERENCES objects (tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT chk_record_branch_revision CHECK (revision > 0),
    CONSTRAINT chk_record_branch_status CHECK (
        (status IN ('draft','open','changes_requested','approved') AND active IS NOT NULL AND active = 1)
        OR (status IN ('merged','closed') AND active IS NULL)
    )
);
