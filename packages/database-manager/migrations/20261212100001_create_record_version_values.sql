-- Reuse an unchanged encoded value across revisions of this record only.
-- Its lifetime is exactly the lifetime of the record, including large bodies.
CREATE TABLE record_version_values (
    tenant_id VARCHAR(29) NOT NULL,
    database_id VARCHAR(29) NOT NULL,
    data_id VARCHAR(31) NOT NULL,
    value_digest BINARY(32) NOT NULL,
    type_key VARCHAR(64) NOT NULL,
    type_version SMALLINT UNSIGNED NOT NULL,
    value_encoding_version SMALLINT UNSIGNED NOT NULL,
    value LONGTEXT NOT NULL,
    PRIMARY KEY (tenant_id, database_id, data_id, value_digest),
    CONSTRAINT fk_record_version_values_record
        FOREIGN KEY (tenant_id, database_id, data_id)
        REFERENCES data (tenant_id, object_id, id) ON DELETE CASCADE,
    CONSTRAINT chk_record_version_values_type CHECK (type_key <> '' AND type_version > 0),
    CONSTRAINT chk_record_version_values_encoding CHECK (value_encoding_version > 0),
    CONSTRAINT chk_record_version_values_json CHECK (JSON_VALID(value))
);
