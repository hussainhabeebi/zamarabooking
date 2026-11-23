-- Indexes that the Drizzle schema does not describe (partial unique indexes and
-- lookups carried over from the Postgres migrations 0006–0014).
CREATE INDEX IF NOT EXISTS agent_quotes_agent_idx ON agent_quotes (agent_id, created_at);
CREATE INDEX IF NOT EXISTS agent_request_messages_request_idx ON agent_request_messages (request_id, created_at);
CREATE INDEX IF NOT EXISTS agent_travellers_agent_idx ON agent_travellers (agent_id, last_name);
CREATE INDEX IF NOT EXISTS booking_amendments_booking_idx ON booking_amendments (booking_id);
CREATE INDEX IF NOT EXISTS booking_amendments_tenant_status_idx ON booking_amendments (tenant_id, status, created_at);
-- Only one live cancellation per booking (double-submit protection).
CREATE UNIQUE INDEX IF NOT EXISTS booking_amendments_one_active_cancel_idx
  ON booking_amendments (booking_id) WHERE type = 'CANCELLATION' AND status IN ('SUBMITTED', 'PROCESSING', 'SUCCESS');
-- At most one wallet payment per booking: the row is inserted before the wallet
-- is debited, so a double-submit cannot charge the wallet twice.
CREATE UNIQUE INDEX IF NOT EXISTS payments_wallet_booking_idx ON payments (booking_id) WHERE gateway = 'WALLET';
CREATE INDEX IF NOT EXISTS social_auth_challenges_expiry_idx ON social_auth_challenges (expires_at);
CREATE INDEX IF NOT EXISTS supplier_exchanges_booking_idx ON supplier_exchanges (booking_id, started_at);
CREATE INDEX IF NOT EXISTS supplier_exchanges_search_idx ON supplier_exchanges (search_id, started_at);
CREATE INDEX IF NOT EXISTS supplier_exchanges_tenant_time_idx ON supplier_exchanges (tenant_id, started_at);
CREATE INDEX IF NOT EXISTS support_requests_tenant_status_idx ON support_requests (tenant_id, status, created_at);
CREATE INDEX IF NOT EXISTS support_requests_user_idx ON support_requests (user_id, created_at);
CREATE INDEX IF NOT EXISTS wallet_coupons_creator_idx ON wallet_coupons (created_by_user_id, status);
