-- Personal views stay in the user's records document. Only explicitly shared
-- definitions live here, under the immutable repository id.
CREATE TABLE IF NOT EXISTS repo_views (
    id CHAR(36) NOT NULL,
    repo_id VARCHAR(29) NOT NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1,
    definition MEDIUMTEXT NOT NULL,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (id),
    KEY idx_repo_views_repo (repo_id, created_at, id),
    CONSTRAINT fk_repo_views_repo FOREIGN KEY (repo_id)
        REFERENCES repos (id) ON DELETE CASCADE
);
