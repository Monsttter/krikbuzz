exports.up = (pgm) => {
  pgm.sql(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT delivery_id
          FROM commentary_entries
         WHERE entry_type = 'delivery' AND delivery_id IS NOT NULL
         GROUP BY delivery_id
        HAVING count(*) > 1
      ) THEN
        RAISE EXCEPTION 'Cannot add canonical commentary uniqueness: duplicate delivery commentary already exists';
      END IF;
    END $$;

    ALTER TABLE commentary_entries ADD COLUMN source text;
    UPDATE commentary_entries
       SET source = CASE WHEN ai_generated THEN 'ai' ELSE 'manual' END;
    ALTER TABLE commentary_entries
      ALTER COLUMN source SET DEFAULT 'manual',
      ALTER COLUMN source SET NOT NULL,
      ADD CONSTRAINT commentary_source_check CHECK (source IN ('ai', 'ai_assisted_template', 'deterministic', 'manual')),
      ADD CONSTRAINT commentary_ai_source_check CHECK ((source IN ('ai', 'ai_assisted_template')) = ai_generated);

    CREATE UNIQUE INDEX commentary_one_delivery_entry_uq
      ON commentary_entries (delivery_id)
      WHERE entry_type = 'delivery' AND delivery_id IS NOT NULL;

    CREATE TABLE commentary_jobs (
      delivery_id uuid PRIMARY KEY,
      match_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      failed_at timestamptz,
      CONSTRAINT commentary_jobs_delivery_match_fk
        FOREIGN KEY (delivery_id, match_id) REFERENCES deliveries (id, match_id) ON DELETE CASCADE
    );
    CREATE INDEX commentary_jobs_created_at_idx ON commentary_jobs (created_at);
  `)
}

exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE commentary_jobs;
    DROP INDEX commentary_one_delivery_entry_uq;
    ALTER TABLE commentary_entries
      DROP CONSTRAINT commentary_ai_source_check,
      DROP CONSTRAINT commentary_source_check,
      DROP COLUMN source;
  `)
}
