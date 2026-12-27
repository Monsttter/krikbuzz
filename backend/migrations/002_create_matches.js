exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE matches (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      external_key text NOT NULL UNIQUE,
      competition_id uuid NOT NULL REFERENCES competitions(id),
      team_a_id uuid NOT NULL REFERENCES teams(id),
      team_b_id uuid NOT NULL REFERENCES teams(id),
      format text NOT NULL,
      status text NOT NULL,
      data_kind text NOT NULL,
      match_label text,
      venue text,
      city text,
      starts_at timestamptz,
      toss_summary text,
      winner_team_id uuid REFERENCES teams(id),
      result_text text,
      total_overs integer,
      last_delivery_sequence bigint NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT matches_external_key_nonempty CHECK (length(btrim(external_key)) > 0),
      CONSTRAINT matches_distinct_teams CHECK (team_a_id <> team_b_id),
      CONSTRAINT matches_winner_is_participant CHECK (
        winner_team_id IS NULL OR winner_team_id IN (team_a_id, team_b_id)
      ),
      CONSTRAINT matches_format_check CHECK (format IN ('T20', 'ODI', 'Test')),
      CONSTRAINT matches_status_check CHECK (
        status IN ('scheduled', 'live', 'completed', 'abandoned', 'postponed')
      ),
      CONSTRAINT matches_data_kind_check CHECK (data_kind IN ('genuine', 'simulated')),
      CONSTRAINT matches_total_overs_positive CHECK (total_overs IS NULL OR total_overs > 0),
      CONSTRAINT matches_delivery_sequence_nonnegative CHECK (last_delivery_sequence >= 0)
    );

    CREATE INDEX matches_status_starts_at_idx ON matches (status, starts_at);
    CREATE INDEX matches_competition_starts_at_idx ON matches (competition_id, starts_at);
    CREATE INDEX matches_data_kind_status_starts_at_idx
      ON matches (data_kind, status, starts_at);
  `)
}

exports.down = (pgm) => {
  pgm.sql('DROP TABLE matches;')
}
