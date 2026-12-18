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
