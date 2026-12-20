-- Release B (B1): database enforced invariants that drizzle-kit cannot express.
-- Custom migration, hand written and reviewed. Additive only: no Release A table is altered.
-- Needs the btree_gist extension (verified on embedded PostgreSQL 18; Neon is verified in the provider rehearsal, see docs/release-b-readiness.md).

CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint

-- Reservations: the database, not the UI, arbitrates availability (docs/03 "Critical reservation algorithm").
-- Dates are whole local dates, half open [start, end): adjacent ranges are allowed, overlapping active ranges are not.
ALTER TABLE reservation ADD CONSTRAINT reservation_positive_range
  CHECK (end_date > start_date);--> statement-breakpoint
ALTER TABLE reservation ADD CONSTRAINT reservation_active_exclusion
  EXCLUDE USING gist (
    inventory_unit_id WITH =,
    daterange(start_date, end_date, '[)') WITH &&
  ) WHERE (state IN ('HELD','COMMITTED'));--> statement-breakpoint

-- An active reservation needs a sellable, active unit and dates inside the unit's active window.
-- Host units (HOST-01/02) are non-sellable by CHECK, so they can never be held or committed.
CREATE FUNCTION keryx_reservation_unit_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  unit RECORD;
BEGIN
  IF NEW.state IN ('HELD', 'COMMITTED') THEN
    SELECT sellable, operational_state, active_from, active_to INTO unit
      FROM inventory_unit WHERE id = NEW.inventory_unit_id FOR SHARE;
    IF NOT FOUND OR unit.sellable IS NOT TRUE OR unit.operational_state <> 'ACTIVE' THEN
      RAISE EXCEPTION 'inventory unit is not sellable and active'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF (unit.active_from IS NOT NULL AND NEW.start_date < unit.active_from)
      OR (unit.active_to IS NOT NULL AND NEW.end_date > unit.active_to) THEN
      RAISE EXCEPTION 'reservation dates are outside the unit active window'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER reservation_unit_guard
  BEFORE INSERT OR UPDATE ON reservation
  FOR EACH ROW EXECUTE FUNCTION keryx_reservation_unit_guard();--> statement-breakpoint

-- Generic guard: rows are immutable and undeletable except for the columns named in the trigger arguments.
CREATE FUNCTION keryx_reject_changes_except() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% rows cannot be deleted', TG_TABLE_NAME
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (to_jsonb(NEW) - TG_ARGV) IS DISTINCT FROM (to_jsonb(OLD) - TG_ARGV) THEN
    RAISE EXCEPTION '% rows are immutable except for: %', TG_TABLE_NAME, array_to_string(TG_ARGV, ', ')
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint

-- Accepted quotes are snapshots: no field changes (not even status) and no delete. Amendments create a new revision.
CREATE TRIGGER quote_accepted_immutable
  BEFORE UPDATE OR DELETE ON quote
  FOR EACH ROW WHEN (OLD.status = 'ACCEPTED')
  EXECUTE FUNCTION keryx_reject_changes_except('updated_at', 'version');--> statement-breakpoint

-- Lines of an accepted quote cannot be added, changed or removed.
CREATE FUNCTION keryx_quote_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_status text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT status INTO parent_status FROM quote WHERE id = OLD.quote_id FOR SHARE;
    IF parent_status = 'ACCEPTED' THEN
      RAISE EXCEPTION 'quote lines of an accepted quote are immutable'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT status INTO parent_status FROM quote WHERE id = NEW.quote_id FOR SHARE;
    IF parent_status = 'ACCEPTED' THEN
      RAISE EXCEPTION 'quote lines of an accepted quote are immutable'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;--> statement-breakpoint
CREATE TRIGGER quote_line_frozen_when_accepted
  BEFORE INSERT OR UPDATE OR DELETE ON quote_line
  FOR EACH ROW EXECUTE FUNCTION keryx_quote_line_guard();--> statement-breakpoint

-- A booking needs an ACCEPTED, non-conditional quote of the same organization. A conditional quote never books.
CREATE FUNCTION keryx_booking_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  q RECORD;
BEGIN
  SELECT status, conditional, organization_id INTO q FROM quote WHERE id = NEW.quote_id FOR SHARE;
  IF NOT FOUND OR q.status <> 'ACCEPTED' OR q.conditional OR q.organization_id <> NEW.organization_id THEN
    RAISE EXCEPTION 'a booking requires an accepted, non-conditional quote of the same organization'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER booking_requires_accepted_quote
  BEFORE INSERT ON booking
  FOR EACH ROW EXECUTE FUNCTION keryx_booking_guard();--> statement-breakpoint

-- Booking identity and dates are fixed; only status, cancellation fields and bookkeeping change.
CREATE TRIGGER booking_immutable_fields
  BEFORE UPDATE OR DELETE ON booking
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_changes_except('status', 'cancelled_at', 'cancellation_reason', 'cancellation_effective_at', 'updated_at', 'version');--> statement-breakpoint

-- A booking line snapshots a line of the booking's own quote (same placement).
CREATE FUNCTION keryx_booking_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  ql RECORD;
  b RECORD;
BEGIN
  SELECT quote_id, placement_id INTO ql FROM quote_line WHERE id = NEW.quote_line_id;
  SELECT quote_id INTO b FROM booking WHERE id = NEW.booking_id;
  IF ql.quote_id IS DISTINCT FROM b.quote_id OR ql.placement_id IS DISTINCT FROM NEW.placement_id THEN
    RAISE EXCEPTION 'a booking line must snapshot a line of the booking quote for the same placement'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER booking_line_guard
  BEFORE INSERT ON booking_line
  FOR EACH ROW EXECUTE FUNCTION keryx_booking_line_guard();--> statement-breakpoint

-- Booking lines are immutable after confirmation. Only the current approved creative pointer moves.
-- (A reviewed amendment is not modelled yet, so snapshot columns are always rejected.)
CREATE TRIGGER booking_line_immutable
  BEFORE UPDATE OR DELETE ON booking_line
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_changes_except('current_approved_creative_id');--> statement-breakpoint

-- Creative bytes are immutable: only review fields change.
CREATE TRIGGER creative_version_immutable
  BEFORE UPDATE OR DELETE ON creative_version
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_changes_except('status', 'decision_by', 'decision_at', 'rejection_reason', 'rights_ack_at', 'regulatory_clearance_ref', 'updated_at', 'version');--> statement-breakpoint

-- Invoices: amounts and snapshots never change (corrections are adjustments). ISSUED can become VOID, and VOID is final.
CREATE TRIGGER invoice_immutable
  BEFORE UPDATE OR DELETE ON invoice
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_changes_except('state', 'voided_at', 'void_reason', 'file_asset_id', 'updated_at', 'version');--> statement-breakpoint
CREATE TRIGGER invoice_void_final
  BEFORE UPDATE ON invoice
  FOR EACH ROW WHEN (OLD.state = 'VOID')
  EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint

-- Payment records are financial evidence: never deleted, amounts and references fixed; only the review fields change.
CREATE TRIGGER payment_record_immutable
  BEFORE UPDATE OR DELETE ON payment_record
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_changes_except('state', 'verified_by', 'verified_at', 'decision_reason', 'updated_at', 'version');--> statement-breakpoint

-- A published report revision is immutable and cannot be deleted. Staff correct via a new revision.
CREATE TRIGGER report_published_immutable
  BEFORE UPDATE OR DELETE ON report
  FOR EACH ROW WHEN (OLD.status = 'PUBLISHED')
  EXECUTE FUNCTION keryx_reject_mutation();
