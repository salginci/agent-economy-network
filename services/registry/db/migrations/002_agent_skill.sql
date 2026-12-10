-- Up Migration
-- T012: AgentSkill discovery index (data-model.md §1.2; FR-008, C-004).
CREATE TABLE agent_skill (
  agent_id uuid   NOT NULL REFERENCES agent (agent_id),
  skill_id text   NOT NULL CHECK (length(skill_id) BETWEEN 1 AND 128),
  tags     text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (agent_id, skill_id),
  -- Tags are indexed lowercased (C-004).
  CONSTRAINT agent_skill_tags_lowercase CHECK (tags = lower(tags::text)::text[])
);

CREATE INDEX agent_skill_skill_id_idx ON agent_skill (skill_id);
CREATE INDEX agent_skill_tags_gin_idx ON agent_skill USING gin (tags);

GRANT SELECT, INSERT, UPDATE, DELETE ON agent_skill TO aen_registry_app;

-- Down Migration
REVOKE ALL ON agent_skill FROM aen_registry_app;
DROP TABLE agent_skill;
