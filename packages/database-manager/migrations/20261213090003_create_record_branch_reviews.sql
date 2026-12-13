CREATE TABLE record_branch_reviews (
    tenant_id VARCHAR(29) NOT NULL,
    database_id VARCHAR(29) NOT NULL,
    branch_id VARCHAR(35) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    revision BIGINT UNSIGNED NOT NULL,
    actor_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    action VARCHAR(24) NOT NULL,
    message TEXT NULL,
    created_at DATETIME(6) NOT NULL,
    PRIMARY KEY (tenant_id, database_id, branch_id, revision),
    CONSTRAINT fk_record_branch_review FOREIGN KEY (tenant_id, database_id, branch_id)
        REFERENCES record_branches (tenant_id, database_id, branch_id) ON DELETE CASCADE,
    CONSTRAINT chk_record_branch_action CHECK (action IN
        ('submit','comment','approve','request_changes','edit','merge','close'))
);
