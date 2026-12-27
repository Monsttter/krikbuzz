exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text NOT NULL,
      display_name text NOT NULL,
      password_hash text NOT NULL,
      role text NOT NULL DEFAULT 'user',
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT users_email_normalized CHECK (
        email = lower(btrim(email)) AND length(btrim(email)) > 0
      ),
      CONSTRAINT users_display_name_nonempty CHECK (length(btrim(display_name)) > 0),
      CONSTRAINT users_password_hash_nonempty CHECK (length(btrim(password_hash)) > 0),
      CONSTRAINT users_role_supported CHECK (role IN ('user','admin'))
    );
    CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));
  `)
}

exports.down = (pgm) => {
  pgm.sql('DROP TABLE users;')
}
