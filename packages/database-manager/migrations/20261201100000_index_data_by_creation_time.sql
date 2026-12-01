CREATE INDEX idx_data_tenant_object_created_at_id
    ON data (tenant_id, object_id, created_at, id);
