-- Each child pins the variables it chose at a particular approved revision.
-- The root proposal owns the tree. No row here can be reviewed or become
-- the head of a model, even if its calculation passes every check.
CREATE TABLE IF NOT EXISTS repository_scenario_branches (
    sequence_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    id CHAR(36) NOT NULL UNIQUE,
    origin_seq BIGINT UNSIGNED NOT NULL,
    parent_id CHAR(36) NULL,
    fork_version BIGINT UNSIGNED NOT NULL,
    title VARCHAR(140) NOT NULL,
    variables JSON NOT NULL,
    created_by VARCHAR(128) NOT NULL,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    INDEX scenario_branch_history (origin_seq, sequence_id),
    CONSTRAINT scenario_branch_origin FOREIGN KEY (origin_seq)
        REFERENCES repository_scenarios(sequence_id) ON DELETE CASCADE
);
