-- Release B (B3): a unit cannot lose availability while an active reservation depends on it.
-- Custom migration, hand written and reviewed. Additive only: one function and one trigger on inventory_unit, no column changes.
-- The capacity editor refuses these changes in its own transaction first; this trigger is the database backstop for any other writer.
--
-- Refused when a HELD or COMMITTED reservation that is not wholly in the past (end_date after today, UTC date = Africa/Accra date)
-- would no longer be served: the unit stops being sellable, leaves the ACTIVE state (including PAUSED to RETIRED), or its active window
-- no longer covers the dates. A HELD reservation whose hold has lapsed but has not been swept to EXPIRED still counts as active (fails closed).
-- Widening a window, making a unit sellable or active, and any change while no such reservation exists are allowed.
CREATE FUNCTION keryx_inventory_unit_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.sellable AND NOT NEW.sellable)
    OR (OLD.operational_state = 'ACTIVE' AND NEW.operational_state <> 'ACTIVE')
    OR (NEW.operational_state = 'RETIRED' AND OLD.operational_state <> 'RETIRED')
    OR NEW.active_from IS DISTINCT FROM OLD.active_from
    OR NEW.active_to IS DISTINCT FROM OLD.active_to THEN
    -- Wait for any reservation writer that holds this row FOR SHARE (see keryx_reservation_unit_guard), then look.
    PERFORM 1 FROM inventory_unit WHERE id = OLD.id FOR UPDATE;
    IF EXISTS (
      SELECT 1 FROM reservation r
      WHERE r.inventory_unit_id = OLD.id
        AND r.state IN ('HELD', 'COMMITTED')
        AND r.end_date > (now() AT TIME ZONE 'UTC')::date
        AND (
          NOT (NEW.sellable AND NEW.operational_state = 'ACTIVE')
          OR r.start_date < COALESCE(NEW.active_from, '-infinity'::date)
          OR r.end_date > COALESCE(NEW.active_to, 'infinity'::date)
        )
    ) THEN
      RAISE EXCEPTION 'inventory unit has active reservations that this change would orphan'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER inventory_unit_guard
  BEFORE UPDATE ON inventory_unit
  FOR EACH ROW EXECUTE FUNCTION keryx_inventory_unit_guard();
