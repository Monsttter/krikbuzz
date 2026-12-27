exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE commentary_entries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      match_id uuid NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      delivery_id uuid,
      entry_type text NOT NULL,
      text text NOT NULL,
      ai_generated boolean NOT NULL DEFAULT false,
      occurred_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT commentary_delivery_match_fk
        FOREIGN KEY (delivery_id, match_id)
        REFERENCES deliveries (id, match_id) ON DELETE CASCADE,
      CONSTRAINT commentary_entry_type_check CHECK (
        entry_type IN ('delivery', 'innings_break', 'match_event', 'general')
      ),
      CONSTRAINT commentary_text_nonempty CHECK (length(btrim(text)) > 0)
    );

    CREATE INDEX commentary_match_occurred_idx
      ON commentary_entries (match_id, occurred_at DESC, id DESC);
    CREATE INDEX commentary_delivery_idx
      ON commentary_entries (delivery_id)
      WHERE delivery_id IS NOT NULL;
  `)
}

exports.down = (pgm) => {
  pgm.sql('DROP TABLE commentary_entries;')
}
