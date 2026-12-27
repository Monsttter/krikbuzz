exports.up = (pgm) => {
  pgm.sql(`
    ALTER TABLE matches
      ADD COLUMN active_innings_number smallint,
      ADD CONSTRAINT matches_active_innings_positive
        CHECK (active_innings_number IS NULL OR active_innings_number > 0);

    ALTER TABLE innings
      ADD COLUMN is_complete boolean NOT NULL DEFAULT false;

    ALTER TABLE deliveries
      ADD COLUMN innings_runs_after integer,
      ADD COLUMN innings_wickets_after smallint,
      ADD COLUMN legal_balls_after integer,
      ADD COLUMN extras_wides_after integer,
      ADD COLUMN extras_no_balls_after integer,
      ADD COLUMN extras_byes_after integer,
      ADD COLUMN extras_leg_byes_after integer,
      ADD CONSTRAINT deliveries_snapshot_core_all_or_none CHECK (
        (innings_runs_after IS NULL AND innings_wickets_after IS NULL AND legal_balls_after IS NULL) OR
        (innings_runs_after IS NOT NULL AND innings_wickets_after IS NOT NULL AND legal_balls_after IS NOT NULL)
      ),
      ADD CONSTRAINT deliveries_snapshot_values_nonnegative CHECK (
        (innings_runs_after IS NULL OR innings_runs_after >= 0) AND
        (innings_wickets_after IS NULL OR innings_wickets_after BETWEEN 0 AND 10) AND
        (legal_balls_after IS NULL OR legal_balls_after >= 0) AND
        (extras_wides_after IS NULL OR extras_wides_after >= 0) AND
        (extras_no_balls_after IS NULL OR extras_no_balls_after >= 0) AND
        (extras_byes_after IS NULL OR extras_byes_after >= 0) AND
        (extras_leg_byes_after IS NULL OR extras_leg_byes_after >= 0)
      );

    ALTER TABLE matches
      ADD CONSTRAINT matches_active_innings_fk
      FOREIGN KEY (id, active_innings_number)
      REFERENCES innings (match_id, innings_number)
      DEFERRABLE INITIALLY DEFERRED;

    -- The seeded demo's persisted second-innings aggregate is the active baseline.
    -- No historical delivery completeness is inferred from these aggregate values.
    UPDATE matches m
       SET active_innings_number = 2
     WHERE m.external_key = 'demo'
       AND m.data_kind = 'simulated'
       AND m.status = 'live'
       AND m.format = 'T20'
       AND m.total_overs = 20
       AND EXISTS (
         SELECT 1 FROM teams a, teams b
          WHERE a.id = m.team_a_id AND lower(a.code) = 'aus'
            AND b.id = m.team_b_id AND lower(b.code) = 'ind'
       )
       AND EXISTS (
         SELECT 1 FROM innings i
          WHERE i.match_id = m.id AND i.innings_number = 1
            AND i.runs = 200 AND i.wickets = 6 AND i.legal_balls_bowled = 120
       )
       AND EXISTS (
         SELECT 1 FROM innings i
          WHERE i.match_id = m.id AND i.innings_number = 2
            AND i.runs = 156 AND i.wickets = 4 AND i.legal_balls_bowled = 104
            AND i.target_runs = 201
       );

    UPDATE innings i
       SET is_complete = true
      FROM matches m
     WHERE m.id = i.match_id
       AND m.external_key = 'demo'
       AND m.active_innings_number = 2
       AND i.innings_number = 1;
  `)
}

exports.down = (pgm) => {
  pgm.sql(`
    ALTER TABLE matches DROP CONSTRAINT matches_active_innings_fk;
    ALTER TABLE matches DROP CONSTRAINT matches_active_innings_positive;
    ALTER TABLE matches DROP COLUMN active_innings_number;

    ALTER TABLE deliveries DROP CONSTRAINT deliveries_snapshot_values_nonnegative;
    ALTER TABLE deliveries DROP CONSTRAINT deliveries_snapshot_core_all_or_none;
    ALTER TABLE deliveries
      DROP COLUMN extras_leg_byes_after,
      DROP COLUMN extras_byes_after,
      DROP COLUMN extras_no_balls_after,
      DROP COLUMN extras_wides_after,
      DROP COLUMN legal_balls_after,
      DROP COLUMN innings_wickets_after,
      DROP COLUMN innings_runs_after;

    ALTER TABLE innings DROP COLUMN is_complete;
  `)
}
