exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE teams (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      code text NOT NULL,
      name text NOT NULL,
      short_name text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT teams_code_nonempty CHECK (length(btrim(code)) > 0),
      CONSTRAINT teams_name_nonempty CHECK (length(btrim(name)) > 0),
      CONSTRAINT teams_short_name_nonempty CHECK (length(btrim(short_name)) > 0)
    );

    CREATE UNIQUE INDEX teams_code_lower_uq ON teams (lower(code));
    CREATE UNIQUE INDEX teams_name_lower_uq ON teams (lower(name));

    CREATE TABLE competitions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      season text,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT competitions_name_nonempty CHECK (length(btrim(name)) > 0),
      CONSTRAINT competitions_season_nonempty CHECK (season IS NULL OR length(btrim(season)) > 0)
    );

    CREATE UNIQUE INDEX competitions_name_season_lower_uq
      ON competitions (lower(name), coalesce(season, ''));

    CREATE TABLE players (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT players_name_nonempty CHECK (length(btrim(name)) > 0)
    );
  `)
}

exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE players;
    DROP TABLE competitions;
    DROP TABLE teams;
  `)
}
