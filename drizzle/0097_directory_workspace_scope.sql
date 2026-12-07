-- Login identities remain valid; extra workspaces follow the currently effective operating directory.
DROP VIEW operator_business_users;
CREATE VIEW operator_business_users AS
 SELECT id,email,name,role,site,channel,active,created_at,updated_at,responsibility_unit FROM users
 UNION
 SELECT u.id,u.email,u.name,u.role,s.site,s.channel,u.active,u.created_at,u.updated_at,u.responsibility_unit FROM users u
 JOIN operator_shop_assignments a ON a.user_id=u.id JOIN qianyi_shops s ON s.id=a.shop_id
 WHERE u.role='运营' AND s.active=1 AND (
  NOT EXISTS(SELECT 1 FROM business_directory_versions WHERE effective_date<=date('now','+8 hours'))
  OR EXISTS(SELECT 1 FROM json_each((SELECT payload_json FROM business_directory_versions WHERE effective_date<=date('now','+8 hours') ORDER BY effective_date DESC,revision DESC LIMIT 1)) j WHERE json_extract(j.value,'$.id')=s.id AND json_extract(j.value,'$.operating')=1)
 );
CREATE TRIGGER business_directory_workspace_clock AFTER INSERT ON business_directory_versions BEGIN UPDATE operator_workspace_clock SET version=version+1 WHERE id='global'; UPDATE creator_clock SET version=version+1 WHERE id='global'; END;
