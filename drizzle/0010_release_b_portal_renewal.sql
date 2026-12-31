ALTER TABLE "lead" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "lead" ADD COLUMN "source_booking_id" uuid;--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_source_booking_id_booking_id_fk" FOREIGN KEY ("source_booking_id") REFERENCES "public"."booking"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lead_source_booking_idx" ON "lead" USING btree ("source_booking_id") WHERE "lead"."source_booking_id" is not null;--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_source_check" CHECK (("lead"."source" is null) = ("lead"."source_booking_id" is null) and ("lead"."source" is null or "lead"."source" = 'portal_renewal'));--> statement-breakpoint
-- The renewal source and its booking are evidence of how the lead arose: immutable after insert, like type and consent.
CREATE OR REPLACE FUNCTION keryx_lead_protect_immutable() RETURNS trigger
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
    OR NEW.source IS DISTINCT FROM OLD.source
    OR NEW.source_booking_id IS DISTINCT FROM OLD.source_booking_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'lead reference, type, consent and source fields are immutable'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;
