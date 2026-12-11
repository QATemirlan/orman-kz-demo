\set ON_ERROR_STOP on
\getenv migrator_password DENDRO_MIGRATOR_PASSWORD
\getenv app_password DENDRO_APP_PASSWORD

CREATE ROLE dendro_migrator LOGIN PASSWORD :'migrator_password';
CREATE ROLE dendro_app LOGIN PASSWORD :'app_password';

SELECT current_database() AS database_name
\gset
REVOKE ALL ON DATABASE :"database_name" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"database_name" TO dendro_migrator, dendro_app;
REVOKE ALL ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA dendro AUTHORIZATION dendro_migrator;
CREATE SCHEMA dendro_migrations AUTHORIZATION dendro_migrator;
GRANT USAGE ON SCHEMA dendro TO dendro_app;
