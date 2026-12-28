-- The last event of the session `session` that the session `waiter` was
-- told of as news, so that `pinrail session wait --news` gives each piece
-- once, and what came between two waits with the next.
CREATE TABLE session_news (
  waiter   TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  session  TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL,
  PRIMARY KEY (waiter, session)
);
CREATE INDEX session_news_session ON session_news (session);
