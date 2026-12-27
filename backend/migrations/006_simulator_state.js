exports.up = (pgm) => {
  pgm.sql(`
    ALTER TABLE matches
      ADD COLUMN simulator_managed boolean NOT NULL DEFAULT false,
      ADD COLUMN simulator_match_number integer,
      ADD CONSTRAINT matches_simulator_number_positive
        CHECK (simulator_match_number IS NULL OR simulator_match_number >= 0),
      ADD CONSTRAINT matches_simulator_identity_consistent
        CHECK ((simulator_managed AND simulator_match_number IS NOT NULL) OR
               (NOT simulator_managed AND simulator_match_number IS NULL));

    -- Adopt only the known aggregate-only demo identity; no other simulated match is claimed.
    UPDATE matches m
       SET simulator_managed = true, simulator_match_number = 0
      FROM teams a, teams b
     WHERE m.external_key = 'demo'
       AND m.data_kind = 'simulated'
       AND m.format = 'T20'
       AND m.status = 'live'
       AND m.total_overs = 20
       AND m.team_a_id = a.id AND lower(a.code) = 'aus'
       AND m.team_b_id = b.id AND lower(b.code) = 'ind'
       AND m.active_innings_number = 2
       AND EXISTS (SELECT 1 FROM innings i WHERE i.match_id=m.id AND i.innings_number=1
                    AND i.runs=200 AND i.wickets=6 AND i.legal_balls_bowled=120 AND i.is_complete)
       AND EXISTS (SELECT 1 FROM innings i WHERE i.match_id=m.id AND i.innings_number=2
                    AND i.runs=156 AND i.wickets=4 AND i.legal_balls_bowled=104 AND i.target_runs=201 AND NOT i.is_complete)
       AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.match_id=m.id);

    CREATE UNIQUE INDEX matches_simulator_number_uq
      ON matches (simulator_match_number) WHERE simulator_managed;
    CREATE UNIQUE INDEX matches_single_active_simulator_uq
      ON matches ((simulator_managed))
      WHERE simulator_managed AND status IN ('scheduled','live');

    ALTER TABLE players
      ADD COLUMN team_id uuid REFERENCES teams(id),
      ADD COLUMN simulator_player_key text,
      ADD CONSTRAINT players_simulator_key_nonempty
        CHECK (simulator_player_key IS NULL OR length(btrim(simulator_player_key)) > 0),
      ADD CONSTRAINT players_simulator_key_requires_team
        CHECK (simulator_player_key IS NULL OR team_id IS NOT NULL);
    CREATE UNIQUE INDEX players_simulator_key_uq ON players (simulator_player_key)
      WHERE simulator_player_key IS NOT NULL;

    CREATE TABLE simulator_control (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      current_match_id uuid REFERENCES matches(id),
      next_match_number integer NOT NULL DEFAULT 1 CHECK (next_match_number > 0),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO simulator_control(singleton,current_match_id,next_match_number)
    SELECT true, m.id, 1 FROM matches m WHERE m.simulator_managed AND m.simulator_match_number=0;
    INSERT INTO simulator_control(singleton,current_match_id,next_match_number)
    SELECT true, NULL, 1 WHERE NOT EXISTS (SELECT 1 FROM simulator_control);

    CREATE TABLE simulator_innings_state (
      match_id uuid NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      innings_number smallint NOT NULL CHECK (innings_number > 0),
      striker_id uuid NOT NULL REFERENCES players(id),
      non_striker_id uuid NOT NULL REFERENCES players(id),
      current_bowler_id uuid NOT NULL REFERENCES players(id),
      next_batter_number smallint NOT NULL CHECK (next_batter_number BETWEEN 3 AND 12),
      next_bowler_number smallint NOT NULL CHECK (next_bowler_number BETWEEN 1 AND 12),
      consecutive_illegal smallint NOT NULL DEFAULT 0 CHECK (consecutive_illegal BETWEEN 0 AND 20),
      dismissed_player_ids uuid[] NOT NULL DEFAULT '{}',
      reduced_fidelity boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (match_id, innings_number),
      CONSTRAINT simulator_distinct_batters CHECK (striker_id <> non_striker_id),
      CONSTRAINT simulator_batter_not_bowler CHECK (current_bowler_id <> striker_id AND current_bowler_id <> non_striker_id)
    );

    CREATE TABLE simulator_pending_deliveries (
      match_id uuid PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
      innings_number smallint NOT NULL CHECK (innings_number > 0),
      idempotency_key uuid NOT NULL UNIQUE,
      payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
      state_after jsonb NOT NULL CHECK (jsonb_typeof(state_after) = 'object'),
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `)
}

exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE simulator_pending_deliveries;
    DROP TABLE simulator_innings_state;
    DROP TABLE simulator_control;
    DROP INDEX players_simulator_key_uq;
    ALTER TABLE players
      DROP CONSTRAINT players_simulator_key_requires_team,
      DROP CONSTRAINT players_simulator_key_nonempty,
      DROP COLUMN simulator_player_key,
      DROP COLUMN team_id;
    DROP INDEX matches_single_active_simulator_uq;
    DROP INDEX matches_simulator_number_uq;
    ALTER TABLE matches
      DROP CONSTRAINT matches_simulator_identity_consistent,
      DROP CONSTRAINT matches_simulator_number_positive,
      DROP COLUMN simulator_match_number,
      DROP COLUMN simulator_managed;
  `)
}
