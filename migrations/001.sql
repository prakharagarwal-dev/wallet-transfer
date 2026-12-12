CREATE TABLE wallets (
  user_id text PRIMARY KEY,
  balance bigint NOT NULL DEFAULT 0 CHECK (balance BETWEEN 0 AND 9007199254740991)
);
CREATE TABLE transfer_requests (
  sender text NOT NULL,
  request_key text NOT NULL,
  recipient text NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  transfer_id uuid UNIQUE,
  new_balance bigint,
  rejection text,
  PRIMARY KEY (sender, request_key),
  CHECK (
    (transfer_id IS NULL AND new_balance IS NULL AND rejection IS NOT NULL)
    OR (transfer_id IS NOT NULL AND new_balance IS NOT NULL AND rejection IS NULL)
  )
);
