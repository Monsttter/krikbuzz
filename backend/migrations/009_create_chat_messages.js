exports.up = (pgm) => {
  pgm.sql(`
    ALTER TABLE matches
      ADD COLUMN last_chat_sequence bigint NOT NULL DEFAULT 0,
      ADD CONSTRAINT matches_chat_sequence_nonnegative CHECK (last_chat_sequence >= 0);

    CREATE TABLE chat_messages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      match_id uuid NOT NULL REFERENCES matches(id) ON DELETE RESTRICT,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      idempotency_key uuid NOT NULL,
      room_sequence bigint NOT NULL,
      content text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT chat_messages_sequence_positive CHECK (room_sequence > 0),
      CONSTRAINT chat_messages_content_valid CHECK (
        length(btrim(content)) > 0 AND char_length(content) <= 280
      ),
      CONSTRAINT chat_messages_match_sequence_uq UNIQUE (match_id, room_sequence),
      CONSTRAINT chat_messages_user_idempotency_uq UNIQUE (user_id, idempotency_key)
    );
  `)
}

exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE chat_messages;
    ALTER TABLE matches
      DROP CONSTRAINT matches_chat_sequence_nonnegative,
      DROP COLUMN last_chat_sequence;
  `)
}
