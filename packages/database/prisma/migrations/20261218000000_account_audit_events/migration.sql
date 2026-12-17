-- Account events such as a failed login belong to no organization.
-- The app role may add them, but no policy lets it read them back.
CREATE POLICY account_events_insert ON "AuditLog" FOR INSERT
  WITH CHECK ("organizationId" IS NULL);
