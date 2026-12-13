-- A fixed Property identity, including empty values, per revision. No FK to
-- live fields: the name and type must survive a rename, removal or slot reuse.
CREATE TABLE record_version_properties (
    tenant_id VARCHAR(29) NOT NULL,
    database_id VARCHAR(29) NOT NULL,
    data_id VARCHAR(31) NOT NULL,
    record_version BIGINT UNSIGNED NOT NULL,
    property_id VARCHAR(31) NOT NULL,
    property_key VARCHAR(255) NOT NULL,
    display_name VARCHAR(255) NOT NULL,
    type_key VARCHAR(64) NOT NULL,
    type_version SMALLINT UNSIGNED NOT NULL,
    value_digest BINARY(32) NULL,
    PRIMARY KEY (tenant_id, database_id, data_id, record_version, property_id),
    CONSTRAINT fk_record_version_properties_header
        FOREIGN KEY (tenant_id, database_id, data_id, record_version)
        REFERENCES record_versions (tenant_id, database_id, data_id, record_version)
        ON DELETE CASCADE,
    CONSTRAINT fk_record_version_properties_value
        FOREIGN KEY (tenant_id, database_id, data_id, value_digest)
        REFERENCES record_version_values (tenant_id, database_id, data_id, value_digest)
        ON DELETE CASCADE,
    CONSTRAINT chk_record_version_properties_type CHECK (type_key <> '' AND type_version > 0)
);
