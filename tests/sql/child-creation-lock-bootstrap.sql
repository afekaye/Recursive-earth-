\set ON_ERROR_STOP on
DROP SCHEMA IF EXISTS child_lock_test CASCADE;
CREATE SCHEMA child_lock_test;
CREATE TABLE child_lock_test.identities (
  id uuid PRIMARY KEY,
  status text NOT NULL
);
CREATE TABLE child_lock_test.app_owners (
  app_id uuid NOT NULL,
  identity_id uuid NOT NULL REFERENCES child_lock_test.identities(id),
  ownership_level text NOT NULL,
  PRIMARY KEY (app_id, identity_id)
);
CREATE TABLE child_lock_test.app_access (
  id uuid PRIMARY KEY,
  app_id uuid NOT NULL,
  identity_id uuid NOT NULL REFERENCES child_lock_test.identities(id),
  status text NOT NULL,
  access_level text NOT NULL,
  permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at timestamptz
);
CREATE TABLE child_lock_test.created_children (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  app_id uuid NOT NULL,
  identity_id uuid NOT NULL,
  authorization_kind text NOT NULL
);
CREATE OR REPLACE FUNCTION child_lock_test.create_child(
  p_app_id uuid, p_identity_id uuid, p_kind text
) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_kind = 'owner' THEN
    PERFORM 1
    FROM child_lock_test.app_owners o
    JOIN child_lock_test.identities i ON i.id = o.identity_id
    WHERE o.app_id = p_app_id
      AND o.identity_id = p_identity_id
      AND o.ownership_level = 'owner'
      AND i.status = 'active'
    FOR SHARE OF o, i;
  ELSIF p_kind = 'delegated' THEN
    PERFORM 1
    FROM child_lock_test.app_access a
    JOIN child_lock_test.identities i ON i.id = a.identity_id
    WHERE a.app_id = p_app_id
      AND a.identity_id = p_identity_id
      AND a.status = 'active'
      AND i.status = 'active'
      AND (a.access_level IN ('owner','admin') OR a.permissions @> '{"create_descendants":true}'::jsonb)
      AND (a.expires_at IS NULL OR a.expires_at > statement_timestamp())
    FOR SHARE OF a, i;
  ELSE
    RAISE EXCEPTION 'unknown authorization kind';
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'authorization denied';
  END IF;
  INSERT INTO child_lock_test.created_children(app_id, identity_id, authorization_kind)
  VALUES (p_app_id, p_identity_id, p_kind);
END;
$$;
INSERT INTO child_lock_test.identities(id,status) VALUES
('10000000-0000-4000-8000-000000000001','active'),
('10000000-0000-4000-8000-000000000002','active');
INSERT INTO child_lock_test.app_owners(app_id,identity_id,ownership_level)
VALUES ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','owner');
INSERT INTO child_lock_test.app_access(id,app_id,identity_id,status,access_level,permissions,expires_at)
VALUES ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','active','member','{"create_descendants":true}',now()+interval '1 hour');
