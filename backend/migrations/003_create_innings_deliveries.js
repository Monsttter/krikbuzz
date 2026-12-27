exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE innings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      match_id uuid NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      innings_number smallint NOT NULL,
      batting_team_id uuid NOT NULL REFERENCES teams(id),
      bowling_team_id uuid NOT NULL REFERENCES teams(id),
      runs integer NOT NULL DEFAULT 0,
      wickets smallint NOT NULL DEFAULT 0,
      legal_balls_bowled integer NOT NULL DEFAULT 0,
      target_runs integer,
      overs_limit integer,
      extras_wides integer,
      extras_no_balls integer,
      extras_byes integer,
      extras_leg_byes integer,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT innings_match_number_uq UNIQUE (match_id, innings_number),
      CONSTRAINT innings_id_match_uq UNIQUE (id, match_id),
      CONSTRAINT innings_number_positive CHECK (innings_number > 0),
      CONSTRAINT innings_teams_distinct CHECK (batting_team_id <> bowling_team_id),
      CONSTRAINT innings_runs_nonnegative CHECK (runs >= 0),
      CONSTRAINT innings_wickets_nonnegative CHECK (wickets >= 0),
      CONSTRAINT innings_legal_balls_nonnegative CHECK (legal_balls_bowled >= 0),
      CONSTRAINT innings_target_positive CHECK (target_runs IS NULL OR target_runs > 0),
      CONSTRAINT innings_overs_limit_positive CHECK (overs_limit IS NULL OR overs_limit > 0),
      CONSTRAINT innings_extras_nonnegative CHECK (
        (extras_wides IS NULL OR extras_wides >= 0) AND
        (extras_no_balls IS NULL OR extras_no_balls >= 0) AND
        (extras_byes IS NULL OR extras_byes >= 0) AND
        (extras_leg_byes IS NULL OR extras_leg_byes >= 0)
      )
    );

    CREATE TABLE deliveries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      match_id uuid NOT NULL,
      innings_id uuid NOT NULL,
      sequence_no bigint NOT NULL,
      idempotency_key uuid NOT NULL,
      over_number smallint NOT NULL,
      delivery_in_over smallint NOT NULL,
      batter_id uuid REFERENCES players(id) ON DELETE SET NULL,
      bowler_id uuid REFERENCES players(id) ON DELETE SET NULL,
      batter_runs smallint NOT NULL DEFAULT 0,
      extra_runs smallint NOT NULL DEFAULT 0,
      extra_type text,
      is_legal_delivery boolean NOT NULL,
      wicket_type text,
      dismissed_player_id uuid REFERENCES players(id) ON DELETE SET NULL,
      occurred_at timestamptz NOT NULL,
      recorded_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT deliveries_innings_match_fk
        FOREIGN KEY (innings_id, match_id) REFERENCES innings (id, match_id) ON DELETE CASCADE,
      CONSTRAINT deliveries_id_match_uq UNIQUE (id, match_id),
      CONSTRAINT deliveries_match_sequence_uq UNIQUE (match_id, sequence_no),
      CONSTRAINT deliveries_match_idempotency_uq UNIQUE (match_id, idempotency_key),
      CONSTRAINT deliveries_position_uq UNIQUE (innings_id, over_number, delivery_in_over),
      CONSTRAINT deliveries_sequence_positive CHECK (sequence_no > 0),
      CONSTRAINT deliveries_over_positive CHECK (over_number > 0),
      CONSTRAINT deliveries_position_positive CHECK (delivery_in_over > 0),
      CONSTRAINT deliveries_runs_nonnegative CHECK (batter_runs >= 0 AND extra_runs >= 0),
      CONSTRAINT deliveries_extra_type_check CHECK (
        extra_type IS NULL OR extra_type IN ('wide', 'no_ball', 'bye', 'leg_bye', 'penalty')
      ),
      CONSTRAINT deliveries_wicket_fields_check CHECK (
        (wicket_type IS NULL AND dismissed_player_id IS NULL) OR
        (wicket_type IS NOT NULL AND dismissed_player_id IS NOT NULL)
      ),
      CONSTRAINT deliveries_wicket_type_nonempty CHECK (
        wicket_type IS NULL OR length(btrim(wicket_type)) > 0
      )
    );

    CREATE INDEX deliveries_batter_idx ON deliveries (batter_id);
    CREATE INDEX deliveries_bowler_idx ON deliveries (bowler_id);
    CREATE INDEX deliveries_dismissed_player_idx ON deliveries (dismissed_player_id);

    CREATE FUNCTION validate_innings_match_teams() RETURNS trigger
    LANGUAGE plpgsql AS $function$
    DECLARE
      current_match_id uuid;
    BEGIN
      SELECT i.match_id INTO current_match_id
      FROM innings AS i
      WHERE i.id = NEW.id;

      IF NOT FOUND THEN
        RETURN NEW;
      END IF;

      PERFORM 1 FROM matches AS m WHERE m.id = current_match_id FOR UPDATE;

      IF EXISTS (
        SELECT 1
        FROM innings AS i
        JOIN matches AS m ON m.id = i.match_id
        WHERE i.id = NEW.id
          AND NOT (
            (i.batting_team_id = m.team_a_id AND i.bowling_team_id = m.team_b_id) OR
            (i.batting_team_id = m.team_b_id AND i.bowling_team_id = m.team_a_id)
          )
      ) THEN
        RAISE EXCEPTION 'Innings teams must be the participating teams for the match'
          USING ERRCODE = '23514';
      END IF;

      RETURN NEW;
    END;
    $function$;

    CREATE FUNCTION validate_match_innings_teams() RETURNS trigger
    LANGUAGE plpgsql AS $function$
    BEGIN
      PERFORM 1 FROM matches AS m WHERE m.id = NEW.id FOR UPDATE;

      IF EXISTS (
        SELECT 1
        FROM innings AS i
        JOIN matches AS m ON m.id = i.match_id
        WHERE i.match_id = NEW.id
          AND NOT (
            (i.batting_team_id = m.team_a_id AND i.bowling_team_id = m.team_b_id) OR
            (i.batting_team_id = m.team_b_id AND i.bowling_team_id = m.team_a_id)
          )
      ) THEN
        RAISE EXCEPTION 'Match participants cannot exclude teams used by existing innings'
          USING ERRCODE = '23514';
      END IF;

      RETURN NEW;
    END;
    $function$;

    CREATE CONSTRAINT TRIGGER innings_validate_teams_after_insert
      AFTER INSERT ON innings
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION validate_innings_match_teams();

    CREATE CONSTRAINT TRIGGER innings_validate_teams_after_update
      AFTER UPDATE OF match_id, batting_team_id, bowling_team_id ON innings
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION validate_innings_match_teams();

    CREATE CONSTRAINT TRIGGER matches_validate_innings_after_team_update
      AFTER UPDATE OF team_a_id, team_b_id ON matches
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION validate_match_innings_teams();
  `)
}

exports.down = (pgm) => {
  pgm.sql(`
    DROP TRIGGER matches_validate_innings_after_team_update ON matches;
    DROP TRIGGER innings_validate_teams_after_update ON innings;
    DROP TRIGGER innings_validate_teams_after_insert ON innings;
    DROP FUNCTION validate_match_innings_teams();
    DROP FUNCTION validate_innings_match_teams();
    DROP TABLE deliveries;
    DROP TABLE innings;
  `)
}
