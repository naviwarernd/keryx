CREATE TABLE "booking_activation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"activated_at" timestamp with time zone NOT NULL,
	"confirmed_by" text NOT NULL,
	"evidence_note" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_activation_note_check" CHECK (char_length(btrim("booking_activation"."evidence_note")) > 0)
);
--> statement-breakpoint
CREATE TABLE "booking_cancellation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"financial_handling" text NOT NULL,
	"amount_pesewas" bigint,
	"release_from" date NOT NULL,
	"released_reservations" integer NOT NULL,
	"kept_reservations" integer NOT NULL,
	"cancelled_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_cancellation_handling_check" CHECK ("booking_cancellation"."financial_handling" in ('NO_REFUND_DUE', 'REFUND_REQUIRED', 'CREDIT')),
	CONSTRAINT "booking_cancellation_amount_check" CHECK (("booking_cancellation"."financial_handling" = 'NO_REFUND_DUE' and "booking_cancellation"."amount_pesewas" is null) or ("booking_cancellation"."financial_handling" <> 'NO_REFUND_DUE' and "booking_cancellation"."amount_pesewas" is not null and "booking_cancellation"."amount_pesewas" > 0)),
	CONSTRAINT "booking_cancellation_reason_check" CHECK (char_length(btrim("booking_cancellation"."reason")) > 0),
	CONSTRAINT "booking_cancellation_counts_check" CHECK ("booking_cancellation"."released_reservations" >= 0 and "booking_cancellation"."kept_reservations" >= 0)
);
--> statement-breakpoint
CREATE TABLE "booking_gate_record" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"gate" text NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_gate_record_gate_check" CHECK ("booking_gate_record"."gate" in ('CREATIVE_APPROVED', 'REPORT_EVIDENCE')),
	CONSTRAINT "booking_gate_record_kind_check" CHECK ("booking_gate_record"."kind" in ('MANUAL_RECORD', 'EXCEPTION')),
	CONSTRAINT "booking_gate_record_pair_check" CHECK (("booking_gate_record"."gate" = 'CREATIVE_APPROVED' and "booking_gate_record"."kind" = 'MANUAL_RECORD') or ("booking_gate_record"."gate" = 'REPORT_EVIDENCE' and "booking_gate_record"."kind" = 'EXCEPTION')),
	CONSTRAINT "booking_gate_record_reason_check" CHECK (char_length(btrim("booking_gate_record"."reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "booking_schedule" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"operating_window" text NOT NULL,
	"loop_description" text,
	"device_reference" text NOT NULL,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "booking_schedule_window_check" CHECK (char_length(btrim("booking_schedule"."operating_window")) > 0),
	CONSTRAINT "booking_schedule_device_check" CHECK (char_length(btrim("booking_schedule"."device_reference")) > 0),
	CONSTRAINT "booking_schedule_version_check" CHECK ("booking_schedule"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "incident" ADD COLUMN "resolved_by" text;--> statement-breakpoint
ALTER TABLE "booking_activation" ADD CONSTRAINT "booking_activation_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_activation" ADD CONSTRAINT "booking_activation_confirmed_by_staff_user_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_cancellation" ADD CONSTRAINT "booking_cancellation_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_cancellation" ADD CONSTRAINT "booking_cancellation_cancelled_by_staff_user_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_gate_record" ADD CONSTRAINT "booking_gate_record_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_gate_record" ADD CONSTRAINT "booking_gate_record_recorded_by_staff_user_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_schedule" ADD CONSTRAINT "booking_schedule_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_schedule" ADD CONSTRAINT "booking_schedule_recorded_by_staff_user_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "booking_activation_booking_key" ON "booking_activation" USING btree ("booking_id");--> statement-breakpoint
CREATE UNIQUE INDEX "booking_cancellation_booking_key" ON "booking_cancellation" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "booking_gate_record_booking_idx" ON "booking_gate_record" USING btree ("booking_id","gate");--> statement-breakpoint
CREATE UNIQUE INDEX "booking_schedule_booking_key" ON "booking_schedule" USING btree ("booking_id");--> statement-breakpoint
ALTER TABLE "incident" ADD CONSTRAINT "incident_resolved_by_staff_user_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint

-- Release B (B5 part 2): booking operations invariants enforced by the database. Hand written and reviewed, additive
-- (new functions and triggers; keryx_reject_mutation and keryx_reject_changes_except from 0001 and 0003 are reused).

-- Booking state machine. CONFIRMED -> SCHEDULED | CANCELLED, SCHEDULED -> LIVE | CANCELLED, LIVE -> COMPLETED | CANCELLED.
-- COMPLETED and CANCELLED are final. Each move needs its record: a schedule readiness row for SCHEDULED, an activation row for LIVE and
-- a cancellation row for CANCELLED. The service writes the record first, in the same transaction.
CREATE FUNCTION keryx_booking_state_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT ((OLD.status = 'CONFIRMED' AND NEW.status IN ('SCHEDULED', 'CANCELLED'))
    OR (OLD.status = 'SCHEDULED' AND NEW.status IN ('LIVE', 'CANCELLED'))
    OR (OLD.status = 'LIVE' AND NEW.status IN ('COMPLETED', 'CANCELLED'))) THEN
    RAISE EXCEPTION 'booking status cannot change from % to %', OLD.status, NEW.status
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status = 'SCHEDULED' AND NOT EXISTS (SELECT 1 FROM booking_schedule WHERE booking_id = NEW.id) THEN
    RAISE EXCEPTION 'a booking needs a schedule readiness record before it is scheduled'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status = 'LIVE' AND NOT EXISTS (SELECT 1 FROM booking_activation WHERE booking_id = NEW.id) THEN
    RAISE EXCEPTION 'a booking needs an activation confirmation before it goes live'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status = 'CANCELLED' AND NOT EXISTS (SELECT 1 FROM booking_cancellation WHERE booking_id = NEW.id) THEN
    RAISE EXCEPTION 'a booking needs a cancellation record before it is cancelled'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
-- AFTER UPDATE so the table CHECK constraints (status list, cancellation fields) report first.
CREATE TRIGGER booking_state_machine
  AFTER UPDATE ON booking
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION keryx_booking_state_guard();--> statement-breakpoint

-- Gate, activation and cancellation records are evidence: append-only.
CREATE TRIGGER booking_gate_record_append_only
  BEFORE UPDATE OR DELETE ON booking_gate_record
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint
CREATE TRIGGER booking_activation_append_only
  BEFORE UPDATE OR DELETE ON booking_activation
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint
CREATE TRIGGER booking_cancellation_append_only
  BEFORE UPDATE OR DELETE ON booking_cancellation
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint
-- The schedule record is editable (under the booking version) but never deleted, and the booking is fixed.
CREATE TRIGGER booking_schedule_immutable
  BEFORE UPDATE OR DELETE ON booking_schedule
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_changes_except('operating_window', 'loop_description', 'device_reference', 'recorded_by', 'updated_at', 'version');--> statement-breakpoint

-- Incidents are never deleted, and a RESOLVED incident is final (only bookkeeping columns change).
CREATE TRIGGER incident_no_delete
  BEFORE DELETE ON incident
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint
CREATE TRIGGER incident_resolved_final
  BEFORE UPDATE ON incident
  FOR EACH ROW WHEN (OLD.state = 'RESOLVED')
  EXECUTE FUNCTION keryx_reject_changes_except('updated_at', 'version');
