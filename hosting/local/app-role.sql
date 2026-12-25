-- The login the Registry runs as (D-068). Rights come only from the role the migrations grant to.
\getenv password AEN_APP_DB_PASSWORD
SELECT format('CREATE ROLE aen_app LOGIN IN ROLE aen_registry_app')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aen_app') \gexec
ALTER ROLE aen_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'password';
GRANT aen_registry_app TO aen_app;
