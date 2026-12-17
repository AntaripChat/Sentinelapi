-- "IF NOT EXISTS" does not help when two workers create the same partition at the same moment:
-- both see nothing and the second one fails. The lock makes them take turns.
CREATE OR REPLACE FUNCTION create_event_partition(day date) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('create_event_partition'));
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS partitions.%I PARTITION OF public."MonitoringEvent" FOR VALUES FROM (%L) TO (%L)',
    'event_' || to_char(day, 'YYYYMMDD'),
    day::timestamp AT TIME ZONE 'UTC',
    (day + 1)::timestamp AT TIME ZONE 'UTC');
END $$;
