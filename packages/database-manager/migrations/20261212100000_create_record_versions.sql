-- The current revision lives in data. Only superseded revisions are archived.
-- Keep the immutable values separate from the hot list query and never attach
-- a revision to a new record that happens to reuse a deleted record's ID.
CREATE TABLE record_versions (
    tenant_id VARCHAR(29) NOT NULL,
    database_id VARCHAR(29) NOT NULL,
    data_id VARCHAR(31) NOT NULL,
    record_version BIGINT UNSIGNED NOT NULL,
    name VARCHAR(255) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    property_count SMALLINT UNSIGNED NOT NULL,
    PRIMARY KEY (tenant_id, database_id, data_id, record_version),
    CONSTRAINT fk_record_versions_record
        FOREIGN KEY (tenant_id, database_id, data_id)
        REFERENCES data (tenant_id, object_id, id) ON DELETE CASCADE,
    CONSTRAINT chk_record_versions_version CHECK (record_version > 0)
);
