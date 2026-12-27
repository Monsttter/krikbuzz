exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE prediction_rounds (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      match_id uuid NOT NULL REFERENCES matches(id) ON DELETE RESTRICT,
      innings_id uuid NOT NULL,
      target_over smallint NOT NULL,
      status text NOT NULL DEFAULT 'open',
      first_delivery_id uuid,
      actual_runs integer,
      actual_bucket text,
      locked_at timestamptz,
      settled_at timestamptz,
      voided_at timestamptz,
      void_reason text,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT prediction_round_innings_match_fk
        FOREIGN KEY (innings_id, match_id) REFERENCES innings(id, match_id) ON DELETE RESTRICT,
      CONSTRAINT prediction_round_first_delivery_fk
        FOREIGN KEY (first_delivery_id, match_id) REFERENCES deliveries(id, match_id) ON DELETE RESTRICT,
      CONSTRAINT prediction_round_target_over_positive CHECK (target_over > 0),
      CONSTRAINT prediction_round_status_supported CHECK (status IN ('open', 'locked', 'settled', 'voided')),
      CONSTRAINT prediction_round_actual_runs_nonnegative CHECK (actual_runs IS NULL OR actual_runs >= 0),
      CONSTRAINT prediction_round_actual_bucket_supported CHECK (
        actual_bucket IS NULL OR actual_bucket IN ('0-5', '6-10', '11+')
      ),
      CONSTRAINT prediction_round_actual_bucket_matches_runs CHECK (
        actual_runs IS NULL OR
        (actual_runs <= 5 AND actual_bucket = '0-5') OR
        (actual_runs BETWEEN 6 AND 10 AND actual_bucket = '6-10') OR
        (actual_runs >= 11 AND actual_bucket = '11+')
      ),
      CONSTRAINT prediction_round_lifecycle_check CHECK (
        (status = 'open' AND first_delivery_id IS NULL AND locked_at IS NULL AND actual_runs IS NULL AND actual_bucket IS NULL AND settled_at IS NULL AND voided_at IS NULL AND void_reason IS NULL) OR
        (status = 'locked' AND first_delivery_id IS NOT NULL AND locked_at IS NOT NULL AND actual_runs IS NULL AND actual_bucket IS NULL AND settled_at IS NULL AND voided_at IS NULL AND void_reason IS NULL) OR
        (status = 'settled' AND first_delivery_id IS NOT NULL AND locked_at IS NOT NULL AND actual_runs IS NOT NULL AND actual_bucket IS NOT NULL AND settled_at IS NOT NULL AND voided_at IS NULL AND void_reason IS NULL) OR
        (status = 'voided' AND voided_at IS NOT NULL AND void_reason IS NOT NULL AND length(btrim(void_reason)) > 0 AND actual_runs IS NULL AND actual_bucket IS NULL AND settled_at IS NULL)
      ),
      CONSTRAINT prediction_round_match_innings_over_uq UNIQUE (match_id, innings_id, target_over)
    );

    CREATE TABLE predictions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      round_id uuid NOT NULL REFERENCES prediction_rounds(id) ON DELETE RESTRICT,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      bucket text NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      result text,
      awarded_points smallint,
      created_at timestamptz NOT NULL DEFAULT now(),
      settled_at timestamptz,
      CONSTRAINT prediction_bucket_supported CHECK (bucket IN ('0-5', '6-10', '11+')),
      CONSTRAINT prediction_status_supported CHECK (status IN ('pending', 'settled', 'voided')),
      CONSTRAINT prediction_result_supported CHECK (result IS NULL OR result IN ('exact', 'adjacent', 'incorrect')),
      CONSTRAINT prediction_points_nonnegative CHECK (awarded_points IS NULL OR awarded_points IN (0, 3, 10)),
      CONSTRAINT prediction_settlement_check CHECK (
        (status = 'pending' AND result IS NULL AND awarded_points IS NULL AND settled_at IS NULL) OR
        (status = 'settled' AND result IS NOT NULL AND awarded_points IS NOT NULL AND settled_at IS NOT NULL AND (
          (result = 'exact' AND awarded_points = 10) OR
          (result = 'adjacent' AND awarded_points = 3) OR
          (result = 'incorrect' AND awarded_points = 0)
        )) OR
        (status = 'voided' AND result IS NULL AND awarded_points IS NOT NULL AND awarded_points = 0 AND settled_at IS NOT NULL)
      ),
      CONSTRAINT prediction_one_per_user_round_uq UNIQUE (round_id, user_id)
    );

    CREATE INDEX prediction_rounds_match_status_idx ON prediction_rounds (match_id, status, target_over);
    CREATE INDEX prediction_rounds_locked_idx ON prediction_rounds (match_id, innings_id, target_over)
      WHERE status = 'locked';
    CREATE INDEX predictions_user_history_idx ON predictions (user_id, created_at DESC, id DESC);
    CREATE INDEX predictions_settled_round_idx ON predictions (round_id, user_id)
      WHERE status = 'settled';
  `)
}

exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE predictions;
    DROP TABLE prediction_rounds;
  `)
}
