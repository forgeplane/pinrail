-- What a turn says, in order: the person's prompt that began it, the
-- messages the person queued in the agent's terminal while it worked, and
-- the agent's replies. `seq` numbers them within the turn from 1.
CREATE TABLE session_turn_messages (
  id      INTEGER PRIMARY KEY,
  turn_id INTEGER NOT NULL REFERENCES session_turns (id) ON DELETE CASCADE,
  seq     INTEGER NOT NULL,
  -- prompt, queued or reply: the core checks the kinds, so a new one needs
  -- no migration
  kind    TEXT NOT NULL,
  at      TEXT NOT NULL,
  -- a prompt or a queued message at most 4,000 characters, a reply at most
  -- 32,000, and whether the text was longer
  text    TEXT NOT NULL,
  cut     INTEGER NOT NULL DEFAULT 0 CHECK (cut IN (0, 1)),
  -- when the agent took a queued message: a tool call that finished after
  -- it was queued, or the end of the turn
  taken_at TEXT,
  UNIQUE (turn_id, seq)
);

-- each turn's prompt where the turn started, then its replies in the order
-- they were kept
INSERT INTO session_turn_messages (turn_id, seq, kind, at, text, cut)
  SELECT turn_id, ROW_NUMBER() OVER (PARTITION BY turn_id ORDER BY place, kept),
         kind, at, text, cut
    FROM (SELECT x.turn_id, 0 AS place, 0 AS kept, 'prompt' AS kind,
                 t.started_at AS at, x.prompt AS text, x.prompt_cut AS cut
            FROM session_turn_texts x JOIN session_turns t ON t.id = x.turn_id
           WHERE x.prompt IS NOT NULL
          UNION ALL
          SELECT turn_id, 1, id, 'reply', at, reply, reply_cut
            FROM session_turn_replies);

DROP TABLE session_turn_replies;
DROP TABLE session_turn_texts;
