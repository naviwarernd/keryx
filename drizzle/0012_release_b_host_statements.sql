CREATE TABLE "host_agreement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"share_bps" integer NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"agreement_reference" text NOT NULL,
	"signed_on" text NOT NULL,
	"signed_confirmed" boolean DEFAULT false NOT NULL,
	"allocation_method" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "host_agreement_version_check" CHECK ("host_agreement"."version" >= 1),
	CONSTRAINT "host_agreement_share_check" CHECK ("host_agreement"."share_bps" between 0 and 10000),
	CONSTRAINT "host_agreement_range_check" CHECK ("host_agreement"."effective_to" is null or "host_agreement"."effective_to" > "host_agreement"."effective_from"),
	CONSTRAINT "host_agreement_text_check" CHECK (char_length(btrim("host_agreement"."agreement_reference")) > 0 and char_length(btrim("host_agreement"."signed_on")) > 0 and char_length(btrim("host_agreement"."allocation_method")) > 0)
);
--> statement-breakpoint
CREATE TABLE "settlement_payout" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"settlement_id" uuid NOT NULL,
	"method" text NOT NULL,
	"external_reference" text NOT NULL,
	"paid_on" date NOT NULL,
	"amount_pesewas" bigint NOT NULL,
	"partial_reason" text,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settlement_payout_method_check" CHECK ("settlement_payout"."method" in ('BANK', 'MOMO')),
	CONSTRAINT "settlement_payout_amount_check" CHECK ("settlement_payout"."amount_pesewas" > 0),
	CONSTRAINT "settlement_payout_reference_check" CHECK (char_length(btrim("settlement_payout"."external_reference")) > 0),
	CONSTRAINT "settlement_payout_reason_check" CHECK ("settlement_payout"."partial_reason" is null or char_length(btrim("settlement_payout"."partial_reason")) > 0)
);
--> statement-breakpoint
ALTER TABLE "settlement" ADD COLUMN "host_agreement_id" uuid;--> statement-breakpoint
ALTER TABLE "settlement" ADD COLUMN "supersedes_id" uuid;--> statement-breakpoint
ALTER TABLE "settlement" ADD COLUMN "input_hash" text;--> statement-breakpoint
ALTER TABLE "settlement" ADD COLUMN "calculator_version" text;--> statement-breakpoint
ALTER TABLE "settlement" ADD COLUMN "snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "host_agreement" ADD CONSTRAINT "host_agreement_site_id_site_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."site"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "host_agreement" ADD CONSTRAINT "host_agreement_created_by_staff_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_payout" ADD CONSTRAINT "settlement_payout_settlement_id_settlement_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."settlement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_payout" ADD CONSTRAINT "settlement_payout_recorded_by_staff_user_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "host_agreement_site_version_key" ON "host_agreement" USING btree ("site_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "settlement_payout_settlement_key" ON "settlement_payout" USING btree ("settlement_id");--> statement-breakpoint
ALTER TABLE "settlement" ADD CONSTRAINT "settlement_host_agreement_id_host_agreement_id_fk" FOREIGN KEY ("host_agreement_id") REFERENCES "public"."host_agreement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement" ADD CONSTRAINT "settlement_supersedes_id_settlement_id_fk" FOREIGN KEY ("supersedes_id") REFERENCES "public"."settlement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement" ADD CONSTRAINT "settlement_frozen_check" CHECK ("settlement"."status" = 'DRAFT' or ("settlement"."host_agreement_id" is not null and "settlement"."input_hash" is not null and "settlement"."calculator_version" is not null and "settlement"."snapshot" is not null));--> statement-breakpoint
ALTER TABLE "settlement" ADD CONSTRAINT "settlement_hash_check" CHECK ("settlement"."input_hash" is null or "settlement"."input_hash" ~ '^[0-9a-f]{64}$');--> statement-breakpoint

-- B10 integrity (ADR 0013). Hand-written, like 0003 and 0011: Drizzle cannot express triggers.

-- Host agreements are append-only. A change is a new version row, so an agreement used by an approved statement can never be edited or removed.
CREATE TRIGGER host_agreement_append_only
  BEFORE UPDATE OR DELETE ON host_agreement
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint

-- Payout records are append-only.
CREATE TRIGGER settlement_payout_append_only
  BEFORE UPDATE OR DELETE ON settlement_payout
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint

-- Settlements: DRAFT rows are editable (recompute) but never deleted once approved. An APPROVED row is frozen except the single controlled
-- transition to PAID, which may change only the paid fields. PAID rows are final. Closes the B1 gap where approved rows were editable.
CREATE FUNCTION keryx_settlement_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'approved and paid settlements cannot be deleted'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'PAID' THEN
    RAISE EXCEPTION 'paid settlements are immutable'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status = 'APPROVED' THEN
    IF NEW.status <> 'PAID'
      OR (to_jsonb(NEW) - ARRAY['status', 'manual_paid_ref', 'paid_at', 'updated_at', 'version'])
         IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'manual_paid_ref', 'paid_at', 'updated_at', 'version'])
    THEN
      RAISE EXCEPTION 'approved settlements are immutable except for recording the manual payout'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF OLD.status = 'DRAFT' AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.site_id IS DISTINCT FROM OLD.site_id
    OR NEW.period_start IS DISTINCT FROM OLD.period_start OR NEW.period_end IS DISTINCT FROM OLD.period_end
    OR NEW.revision IS DISTINCT FROM OLD.revision OR NEW.supersedes_id IS DISTINCT FROM OLD.supersedes_id
    OR NEW.status = 'PAID') THEN
    RAISE EXCEPTION 'a settlement site, period, revision and lineage cannot change, and a draft cannot be marked paid'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER settlement_guard
  BEFORE UPDATE OR DELETE ON settlement
  FOR EACH ROW EXECUTE FUNCTION keryx_settlement_guard();
