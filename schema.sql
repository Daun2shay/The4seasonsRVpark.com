-- Reservation database. Applied automatically when the app starts
-- (every statement is safe to run again). Times are stored in UTC.

CREATE TABLE IF NOT EXISTS reservations (
  id                    INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code                  CHAR(9)      NOT NULL,
  manage_token          CHAR(43)     NOT NULL,
  status                ENUM('pending','confirmed','cancelled','expired') NOT NULL DEFAULT 'pending',
  first_name            VARCHAR(80)  NOT NULL,
  last_name             VARCHAR(80)  NOT NULL,
  email                 VARCHAR(254) NOT NULL,
  phone                 VARCHAR(32)  NOT NULL,
  arrival               DATE         NOT NULL,
  departure             DATE         NOT NULL,
  nights                SMALLINT UNSIGNED NOT NULL,
  rig_length_ft         SMALLINT UNSIGNED NOT NULL,
  needs_sewer           TINYINT(1)   NOT NULL,
  rate_type             ENUM('regular','passport_america','coast_to_coast') NOT NULL,
  amount_cents          INT UNSIGNED NOT NULL,
  payment_method        ENUM('stripe','at_arrival') NOT NULL DEFAULT 'stripe',
  guest_notes           VARCHAR(500) NULL,
  policy_accepted_at    DATETIME     NOT NULL,
  hold_expires_at       DATETIME     NULL,
  stripe_session_id     VARCHAR(255) NULL,
  stripe_payment_intent VARCHAR(255) NULL,
  refund_cents          INT UNSIGNED NOT NULL DEFAULT 0,
  stripe_refund_id      VARCHAR(255) NULL,
  site_number           VARCHAR(10)  NULL,
  admin_notes           TEXT         NULL,
  confirmed_at          DATETIME     NULL,
  cancelled_at          DATETIME     NULL,
  cancelled_by          ENUM('guest','admin') NULL,
  created_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_code (code),
  UNIQUE KEY uq_manage_token (manage_token),
  UNIQUE KEY uq_stripe_session (stripe_session_id),
  KEY idx_dates (arrival, departure),
  KEY idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Stripe webhook events already handled (Stripe may send one more than once).
CREATE TABLE IF NOT EXISTS stripe_events (
  id          VARCHAR(255) NOT NULL PRIMARY KEY,
  type        VARCHAR(100) NOT NULL,
  received_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- People who can log in. Owners and staff use a password; guests log in with
-- a one-time link emailed to them. Accounts are created from the admin page.
CREATE TABLE IF NOT EXISTS users (
  id                   INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  role                 ENUM('owner','staff','guest') NOT NULL,
  email                VARCHAR(254) NOT NULL,
  first_name           VARCHAR(80)  NOT NULL,
  last_name            VARCHAR(80)  NOT NULL,
  phone                VARCHAR(32)  NULL,
  rig_length_ft        SMALLINT UNSIGNED NULL,
  needs_sewer          TINYINT(1)   NULL,
  sms_opt_in           TINYINT(1)   NOT NULL DEFAULT 0,
  password_hash        VARCHAR(100) NULL,
  must_change_password TINYINT(1)   NOT NULL DEFAULT 0,
  active               TINYINT(1)   NOT NULL DEFAULT 1,
  created_by           INT UNSIGNED NULL,
  last_login_at        DATETIME     NULL,
  created_at           DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- One-time login links (only a SHA-256 hash of the link's secret is stored).
CREATE TABLE IF NOT EXISTS login_tokens (
  token_hash CHAR(64)     NOT NULL PRIMARY KEY,
  user_id    INT UNSIGNED NOT NULL,
  purpose    ENUM('login','invite') NOT NULL,
  expires_at DATETIME     NOT NULL,
  used_at    DATETIME     NULL,
  created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Logged-in sessions (only a hash of the cookie is stored). user_id NULL =
-- the built-in owner login from ADMIN_USERNAME / ADMIN_PASSWORD_HASH.
CREATE TABLE IF NOT EXISTS sessions (
  id_hash    CHAR(64)     NOT NULL PRIMARY KEY,
  user_id    INT UNSIGNED NULL,
  role       ENUM('owner','staff','guest') NOT NULL,
  expires_at DATETIME     NOT NULL,
  created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_user (user_id),
  KEY idx_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Every text/email the app tried to send (for the admin page and to avoid
-- sending the same reminder twice).
CREATE TABLE IF NOT EXISTS messages (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  reservation_id INT UNSIGNED NULL,
  user_id        INT UNSIGNED NULL,
  channel        ENUM('sms','email') NOT NULL,
  kind           VARCHAR(40)  NOT NULL,
  recipient      VARCHAR(254) NOT NULL,
  status         ENUM('sent','failed','skipped') NOT NULL,
  detail         VARCHAR(500) NULL,
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_reservation (reservation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
