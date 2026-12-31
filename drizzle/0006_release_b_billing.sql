CREATE TABLE "payment_adjustment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"payment_record_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_pesewas" bigint NOT NULL,
	"currency" text DEFAULT 'GHS' NOT NULL,
	"reason" text NOT NULL,
	"external_ref" text,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_adjustment_kind_check" CHECK ("payment_adjustment"."kind" in ('REFUND', 'CREDIT')),
	CONSTRAINT "payment_adjustment_amount_check" CHECK ("payment_adjustment"."amount_pesewas" > 0),
	CONSTRAINT "payment_adjustment_currency_check" CHECK ("payment_adjustment"."currency" = 'GHS'),
	CONSTRAINT "payment_adjustment_reason_check" CHECK (char_length(btrim("payment_adjustment"."reason")) > 0)
);
--> statement-breakpoint
ALTER TABLE "payment_record" ADD COLUMN "clearance_ref" text;--> statement-breakpoint
ALTER TABLE "payment_record" ADD COLUMN "reversed_by" text;--> statement-breakpoint
ALTER TABLE "payment_record" ADD COLUMN "reversed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_adjustment" ADD CONSTRAINT "payment_adjustment_invoice_id_invoice_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoice"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_adjustment" ADD CONSTRAINT "payment_adjustment_payment_record_id_payment_record_id_fk" FOREIGN KEY ("payment_record_id") REFERENCES "public"."payment_record"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_adjustment" ADD CONSTRAINT "payment_adjustment_recorded_by_staff_user_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_adjustment_invoice_idx" ON "payment_adjustment" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "payment_adjustment_payment_idx" ON "payment_adjustment" USING btree ("payment_record_id");--> statement-breakpoint
ALTER TABLE "payment_record" ADD CONSTRAINT "payment_record_reversed_by_staff_user_id_fk" FOREIGN KEY ("reversed_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_booking_issued_key" ON "invoice" USING btree ("booking_id") WHERE "invoice"."state" = 'ISSUED';--> statement-breakpoint
ALTER TABLE "payment_record" ADD CONSTRAINT "payment_record_clearance_check" CHECK ("payment_record"."state" not in ('VERIFIED', 'REVERSED') or ("payment_record"."clearance_ref" is not null and char_length(btrim("payment_record"."clearance_ref")) > 0));--> statement-breakpoint
ALTER TABLE "payment_record" ADD CONSTRAINT "payment_record_reversal_check" CHECK (("payment_record"."state" = 'REVERSED') = ("payment_record"."reversed_by" is not null and "payment_record"."reversed_at" is not null) and ("payment_record"."reversed_by" is null) = ("payment_record"."reversed_at" is null));--> statement-breakpoint

-- Release B (B5): billing invariants enforced by the database. Hand written and reviewed, additive (new functions and triggers; the
-- B1 triggers keryx_reject_changes_except and keryx_reject_mutation are reused; only payment_record_immutable is replaced to allow the three new columns).

-- Invoice at confirm: an invoice repeats the accepted quote totals of its own booking exactly. Amounts are never recalculated.
CREATE FUNCTION keryx_invoice_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  q RECORD;
BEGIN
  SELECT quote.subtotal_pesewas, quote.tax_pesewas, quote.total_pesewas, quote.currency INTO q
    FROM booking JOIN quote ON quote.id = booking.quote_id WHERE booking.id = NEW.booking_id;
  IF NOT FOUND OR q.subtotal_pesewas <> NEW.subtotal_pesewas OR q.tax_pesewas <> NEW.tax_pesewas
    OR q.total_pesewas <> NEW.total_pesewas OR q.currency <> NEW.currency THEN
    RAISE EXCEPTION 'an invoice must repeat the accepted quote totals of its booking'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.state <> 'ISSUED' THEN
    RAISE EXCEPTION 'an invoice is created ISSUED'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
-- AFTER INSERT so the table CHECK constraints (amounts, void, state) report first.
CREATE TRIGGER invoice_totals_match_quote
  AFTER INSERT ON invoice
  FOR EACH ROW EXECUTE FUNCTION keryx_invoice_guard();--> statement-breakpoint

-- An invoice can only be voided when no payment is still REPORTED or VERIFIED against it (reject or reverse them first).
CREATE FUNCTION keryx_invoice_void_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM payment_record WHERE invoice_id = NEW.id AND state IN ('REPORTED', 'VERIFIED')) THEN
    RAISE EXCEPTION 'an invoice with reported or verified payments cannot be voided'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER invoice_void_requires_no_live_payments
  BEFORE UPDATE ON invoice
  FOR EACH ROW WHEN (OLD.state = 'ISSUED' AND NEW.state = 'VOID')
  EXECUTE FUNCTION keryx_invoice_void_guard();--> statement-breakpoint

-- payment_record state machine. REPORTED -> VERIFIED | REJECTED, VERIFIED -> REVERSED. REJECTED and REVERSED are final, a VERIFIED
-- row never goes back to REPORTED. A row is always created REPORTED against an ISSUED invoice of the same currency (AFTER INSERT, so the table CHECKs report first).
-- Amount, currency, method, provider and reference were already frozen by payment_record_immutable (0003); the verifier, the
-- verification time and the cleared-funds evidence are frozen here once VERIFIED. A payment that has a refund or credit cannot be reversed.
CREATE FUNCTION keryx_payment_record_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  inv RECORD;
BEGIN
  IF OLD.state IN ('REJECTED', 'REVERSED') THEN
    RAISE EXCEPTION 'a % payment record is final', OLD.state
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state
    AND NOT ((OLD.state = 'REPORTED' AND NEW.state IN ('VERIFIED', 'REJECTED')) OR (OLD.state = 'VERIFIED' AND NEW.state = 'REVERSED')) THEN
    RAISE EXCEPTION 'payment state cannot change from % to %', OLD.state, NEW.state
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.state = 'VERIFIED' THEN
    IF NEW.state = 'VERIFIED' THEN
      RAISE EXCEPTION 'a verified payment record only changes by reversal'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.verified_by IS DISTINCT FROM OLD.verified_by OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
      OR NEW.clearance_ref IS DISTINCT FROM OLD.clearance_ref OR NEW.decision_reason IS NULL THEN
      RAISE EXCEPTION 'verification details are fixed once verified'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM payment_adjustment WHERE payment_record_id = OLD.id) THEN
      RAISE EXCEPTION 'a payment with a refund or credit cannot be reversed'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF OLD.state = 'REPORTED' AND NEW.state = 'VERIFIED' THEN
    SELECT state INTO inv FROM invoice WHERE id = OLD.invoice_id FOR SHARE;
    IF inv.state <> 'ISSUED' THEN
      RAISE EXCEPTION 'a payment cannot be verified against a void invoice'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER payment_record_state_machine
  BEFORE UPDATE ON payment_record
  FOR EACH ROW EXECUTE FUNCTION keryx_payment_record_guard();--> statement-breakpoint

CREATE FUNCTION keryx_payment_record_insert_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  inv RECORD;
BEGIN
  SELECT state, currency INTO inv FROM invoice WHERE id = NEW.invoice_id FOR SHARE;
  IF NOT FOUND OR inv.state <> 'ISSUED' OR inv.currency <> NEW.currency THEN
    RAISE EXCEPTION 'a payment can only be reported against an issued invoice in the same currency'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.state <> 'REPORTED' THEN
    RAISE EXCEPTION 'a payment record is created REPORTED'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER payment_record_insert_guard
  AFTER INSERT ON payment_record
  FOR EACH ROW EXECUTE FUNCTION keryx_payment_record_insert_guard();--> statement-breakpoint

DROP TRIGGER payment_record_immutable ON payment_record;--> statement-breakpoint
CREATE TRIGGER payment_record_immutable
  BEFORE UPDATE OR DELETE ON payment_record
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_changes_except('state', 'verified_by', 'verified_at', 'decision_reason', 'clearance_ref', 'reversed_by', 'reversed_at', 'updated_at', 'version');--> statement-breakpoint

-- Refunds and credits: append-only, linked to a VERIFIED payment of the same invoice and currency, and never more than that payment in total.
-- The invoice row is locked so concurrent refunds against one invoice serialize.
CREATE FUNCTION keryx_payment_adjustment_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pay RECORD;
  already bigint;
BEGIN
  PERFORM 1 FROM invoice WHERE id = NEW.invoice_id FOR UPDATE;
  SELECT invoice_id, state, amount_pesewas, currency INTO pay FROM payment_record WHERE id = NEW.payment_record_id FOR SHARE;
  IF NOT FOUND OR pay.invoice_id <> NEW.invoice_id OR pay.state <> 'VERIFIED' OR pay.currency <> NEW.currency THEN
    RAISE EXCEPTION 'a refund or credit must reference a verified payment of the same invoice and currency'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT COALESCE(sum(amount_pesewas), 0) INTO already FROM payment_adjustment WHERE payment_record_id = NEW.payment_record_id;
  IF already + NEW.amount_pesewas > pay.amount_pesewas THEN
    RAISE EXCEPTION 'refunds and credits cannot exceed the verified payment'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER payment_adjustment_guard
  BEFORE INSERT ON payment_adjustment
  FOR EACH ROW EXECUTE FUNCTION keryx_payment_adjustment_guard();--> statement-breakpoint
CREATE TRIGGER payment_adjustment_immutable
  BEFORE UPDATE OR DELETE ON payment_adjustment
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_mutation();
