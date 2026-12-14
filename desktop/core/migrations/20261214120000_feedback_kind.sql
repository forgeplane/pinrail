-- A review can also be a feedback report an agent sends to the Pinrail team
-- with `pinrail feedback`, which, like a question, has no plugin. The kind's
-- CHECK constraint is widened in place, as SQLite allows for a constraint
-- that every row already meets: rebuilding the table would delete what
-- refers to its rows, since the migrations run with foreign keys on.
PRAGMA writable_schema = ON;
UPDATE sqlite_schema
  SET sql = replace(
    sql,
    'CHECK (kind IN (''review'', ''question'') AND (kind = ''question'') = (plugin = ''''))',
    'CHECK (kind IN (''review'', ''question'', ''feedback'') AND (kind = ''review'') = (plugin <> ''''))'
  )
  WHERE type = 'table' AND name = 'reviews';
PRAGMA writable_schema = RESET;
