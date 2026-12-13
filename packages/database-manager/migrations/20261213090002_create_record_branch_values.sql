-- Only field overrides. The base values belong to data / record_versions.
-- A present row with SQL NULL is an explicit clear. A missing row inherits.
CREATE TABLE record_branch_values (
    tenant_id VARCHAR(29) NOT NULL,
    database_id VARCHAR(29) NOT NULL,
    branch_id VARCHAR(35) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    target_database_id VARCHAR(29) NOT NULL,
    data_id VARCHAR(31) NOT NULL,
    property_id VARCHAR(31) NOT NULL,
    type_key VARCHAR(64) NOT NULL,
    type_version SMALLINT UNSIGNED NOT NULL,
    value_encoding_version SMALLINT UNSIGNED NOT NULL,
    proposed_value LONGTEXT NULL,
    PRIMARY KEY (tenant_id, database_id, branch_id, target_database_id, data_id, property_id),
    CONSTRAINT fk_record_branch_values_entry FOREIGN KEY
        (tenant_id, database_id, branch_id, target_database_id, data_id)
        REFERENCES record_branch_records (tenant_id, database_id, branch_id, target_database_id, data_id)
        ON DELETE CASCADE,
    CONSTRAINT chk_record_branch_type CHECK (type_key <> '' AND type_version > 0 AND value_encoding_version > 0),
    CONSTRAINT chk_record_branch_json CHECK (proposed_value IS NULL OR JSON_VALID(proposed_value))
);
