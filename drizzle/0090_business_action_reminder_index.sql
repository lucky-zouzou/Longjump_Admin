-- Reminder links need the action ID and SKU without reopening every action row.
DROP INDEX IF EXISTS idx_business_action_open_tasks;
CREATE INDEX idx_business_action_open_tasks
ON business_actions(site, channel, status, owner_id, collaborators_json, due_at, review_at,
                    ever_active, executed_at, json_extract(snapshot_json,'$.condition'), id, sku)
WHERE status<>'resolved';
