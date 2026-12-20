-- Database enforced invariants that drizzle-kit cannot express.
-- Custom migration, hand written and reviewed.

CREATE FUNCTION keryx_reject_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;--> statement-breakpoint

CREATE TRIGGER lead_note_append_only
  BEFORE UPDATE OR DELETE ON lead_note
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint
CREATE TRIGGER lead_note_no_truncate
  BEFORE TRUNCATE ON lead_note
  FOR EACH STATEMENT EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint
CREATE TRIGGER audit_event_append_only
  BEFORE UPDATE OR DELETE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint
CREATE TRIGGER audit_event_no_truncate
  BEFORE TRUNCATE ON audit_event
  FOR EACH STATEMENT EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint

-- Lead identity, source and consent are evidence: immutable after insert.
CREATE FUNCTION keryx_lead_protect_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.reference IS DISTINCT FROM OLD.reference
    OR NEW.type IS DISTINCT FROM OLD.type
    OR NEW.consent_version IS DISTINCT FROM OLD.consent_version
    OR NEW.consent_ack_at IS DISTINCT FROM OLD.consent_ack_at
    OR NEW.marketing_opt_in_at IS DISTINCT FROM OLD.marketing_opt_in_at
    OR NEW.utm_source IS DISTINCT FROM OLD.utm_source
    OR NEW.utm_medium IS DISTINCT FROM OLD.utm_medium
    OR NEW.utm_campaign IS DISTINCT FROM OLD.utm_campaign
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'lead reference, type, consent and source fields are immutable'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint

CREATE TRIGGER lead_immutable_fields
  BEFORE UPDATE ON lead
  FOR EACH ROW EXECUTE FUNCTION keryx_lead_protect_immutable();
