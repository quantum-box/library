-- Published repository templates. The manifest is a frozen copy, so there is
-- deliberately no foreign key to `repos`: deleting a source repository must
-- not remove a template made from it. Deleting the publishing organization
-- removes its templates (see OrganizationRepositoryImpl::delete).
-- The collation is that of `organizations`, which `org_id` is joined with.
CREATE TABLE IF NOT EXISTS repo_templates (
    id          VARCHAR(30)  NOT NULL,
    org_id      VARCHAR(29)  NOT NULL,
    created_by  VARCHAR(64)  NOT NULL,
    title       VARCHAR(255) NOT NULL,
    description TEXT         NOT NULL,
    category    VARCHAR(32)  NOT NULL,
    repo_names  TEXT         NOT NULL,
    manifest    MEDIUMTEXT   NOT NULL,
    revision    INT UNSIGNED NOT NULL DEFAULT 1,
    -- Set by an operator to take a template down. Republishing keeps it.
    hidden_at   TIMESTAMP(6) NULL,
    created_at  TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at  TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (id),
    KEY idx_repo_templates_category (category, id),
    KEY idx_repo_templates_org (org_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
