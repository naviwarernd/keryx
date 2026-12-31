ALTER TABLE "quote" ADD COLUMN "acceptance_received_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "quote" ADD COLUMN "acceptance_note" text;--> statement-breakpoint
ALTER TABLE "quote" ADD COLUMN "hold_duration_hours" integer DEFAULT 48 NOT NULL;--> statement-breakpoint
ALTER TABLE "quote" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "quote" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "quote" ADD COLUMN "closed_reason" text;--> statement-breakpoint
CREATE UNIQUE INDEX "quote_supersedes_key" ON "quote" USING btree ("supersedes_quote_id") WHERE "quote"."supersedes_quote_id" is not null;--> statement-breakpoint
ALTER TABLE "quote" ADD CONSTRAINT "quote_hold_duration_check" CHECK ("quote"."hold_duration_hours" between 1 and 720);--> statement-breakpoint
ALTER TABLE "quote" ADD CONSTRAINT "quote_closed_check" CHECK (("quote"."status" not in ('DRAFT', 'SENT', 'ACCEPTED') or "quote"."closed_at" is null)
        and ("quote"."status" not in ('DECLINED', 'EXPIRED', 'WITHDRAWN') or "quote"."closed_at" is not null)
        and ("quote"."status" not in ('DECLINED', 'WITHDRAWN') or ("quote"."closed_reason" is not null and char_length(btrim("quote"."closed_reason")) > 0)));--> statement-breakpoint

-- Release B (B4): the quote state machine and frozen sent quotes, enforced by the database.
-- Hand written and reviewed, additive only (one function and two triggers; keryx_quote_line_guard from 0003 is untouched).
-- Legal changes: DRAFT to SENT or WITHDRAWN; SENT to ACCEPTED, DECLINED, EXPIRED or WITHDRAWN. DECLINED, EXPIRED and WITHDRAWN are final,
-- so they can never become ACCEPTED. ACCEPTED rows are already frozen by quote_accepted_immutable (0003).
-- Once a quote leaves DRAFT, its commercial terms (organization, revision chain, reference, currency, amounts, conditional flag,
-- validity and hold duration) never change. A new revision is a new row. The lead link, bookkeeping and the closing and acceptance fields may move.
CREATE FUNCTION keryx_quote_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status
    AND NOT (
      (OLD.status = 'DRAFT' AND NEW.status IN ('SENT', 'WITHDRAWN'))
      OR (OLD.status = 'SENT' AND NEW.status IN ('ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN'))
    ) THEN
    RAISE EXCEPTION 'quote status cannot change from % to %', OLD.status, NEW.status
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'DRAFT' AND (
    NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.reference IS DISTINCT FROM OLD.reference
    OR NEW.revision IS DISTINCT FROM OLD.revision
    OR NEW.supersedes_quote_id IS DISTINCT FROM OLD.supersedes_quote_id
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.subtotal_pesewas IS DISTINCT FROM OLD.subtotal_pesewas
    OR NEW.tax_pesewas IS DISTINCT FROM OLD.tax_pesewas
    OR NEW.total_pesewas IS DISTINCT FROM OLD.total_pesewas
    OR NEW.conditional IS DISTINCT FROM OLD.conditional
    OR NEW.valid_until IS DISTINCT FROM OLD.valid_until
    OR NEW.hold_duration_hours IS DISTINCT FROM OLD.hold_duration_hours
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  ) THEN
    RAISE EXCEPTION 'the terms of a quote that has left DRAFT cannot change; create a new revision'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER quote_state_machine
  BEFORE UPDATE ON quote
  FOR EACH ROW EXECUTE FUNCTION keryx_quote_guard();--> statement-breakpoint

-- Lines belong to a DRAFT quote. After send they are part of what the client saw, so they cannot be added, changed or removed.
CREATE FUNCTION keryx_quote_line_draft_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_status text;
BEGIN
  SELECT status INTO parent_status FROM quote WHERE id = COALESCE(NEW.quote_id, OLD.quote_id) FOR SHARE;
  IF parent_status IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'lines can only change while the quote is a DRAFT; create a new revision'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;--> statement-breakpoint
CREATE TRIGGER quote_line_draft_only
  BEFORE INSERT OR UPDATE OR DELETE ON quote_line
  FOR EACH ROW EXECUTE FUNCTION keryx_quote_line_draft_guard();
