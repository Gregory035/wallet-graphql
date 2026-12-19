-- Convert floating-point amounts to exact NUMERIC(18, 2) and add default timestamp
ALTER TABLE "transactions"
  ALTER COLUMN "amount" TYPE NUMERIC(18, 2) USING ROUND("amount"::numeric, 2),
  ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP;

-- Add domain integrity constraints on transactions
ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_amount_positive_chk" CHECK ("amount" > 0),
  ADD CONSTRAINT "transactions_accounts_present_chk" CHECK ("account_from" IS NOT NULL OR "account_to" IS NOT NULL),
  ADD CONSTRAINT "transactions_distinct_accounts_chk" CHECK ("account_from" IS DISTINCT FROM "account_to");

-- Advance SERIAL sequences past explicit IDs inserted by the seed migration
SELECT setval(
  pg_get_serial_sequence('"users"', 'id'),
  COALESCE((SELECT MAX("id") FROM "users"), 1),
  (SELECT COUNT(*) > 0 FROM "users")
);

SELECT setval(
  pg_get_serial_sequence('"accounts"', 'id'),
  COALESCE((SELECT MAX("id") FROM "accounts"), 1),
  (SELECT COUNT(*) > 0 FROM "accounts")
);

SELECT setval(
  pg_get_serial_sequence('"transactions"', 'id'),
  COALESCE((SELECT MAX("id") FROM "transactions"), 1),
  (SELECT COUNT(*) > 0 FROM "transactions")
);

-- Create indexes for GraphQL read/write paths
CREATE INDEX "users_name_idx" ON "users"("name");
CREATE INDEX "accounts_user_id_idx" ON "accounts"("user_id");
CREATE INDEX "transactions_account_from_idx" ON "transactions"("account_from");
CREATE INDEX "transactions_account_to_idx" ON "transactions"("account_to");
CREATE INDEX "transactions_parent_id_idx" ON "transactions"("parent_id");
