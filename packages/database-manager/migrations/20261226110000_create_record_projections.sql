-- A narrow copy of each record for listings and searches: every value except
-- long documents (rich text, HTML and Markdown), so reading a whole Database
-- does not read its bodies. Derived from `data` only. Readers refresh rows
-- whose version, update time or document slots differ (ADR-0011), so no
-- writer has to know about this table and it can be emptied at any time.
CREATE TABLE record_projections (
    tenant_id VARCHAR(29) NOT NULL,
    database_id VARCHAR(29) NOT NULL,
    data_id VARCHAR(31) NOT NULL,
    name VARCHAR(255) NOT NULL,
    record_version BIGINT UNSIGNED NOT NULL,
    record_created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    record_updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    -- Slots left out because their Property holds a document, e.g. "1,7".
    document_slots VARCHAR(255) NOT NULL,
    -- {"slot number": "stored value"}
    slot_values LONGTEXT NOT NULL,
    PRIMARY KEY (tenant_id, database_id, data_id),
    CONSTRAINT fk_record_projections_record
        FOREIGN KEY (tenant_id, database_id, data_id)
        REFERENCES data (tenant_id, object_id, id) ON DELETE CASCADE
);
