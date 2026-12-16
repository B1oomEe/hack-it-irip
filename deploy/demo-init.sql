-- Только для нового отдельного кластера демо, не для рабочей БД и не для Alembic.
\getenv pass DEMO_DB_PASSWORD
CREATE ROLE trainee LOGIN PASSWORD :'pass';
GRANT CONNECT, CREATE ON DATABASE hackit_demo TO trainee;
GRANT USAGE, CREATE ON SCHEMA public TO trainee;
