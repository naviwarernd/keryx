CREATE TABLE "delivery_coverage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ingestion_batch_id" uuid NOT NULL,
	"booking_line_id" uuid NOT NULL,
	"device_ref" text NOT NULL,
	"covered_from" timestamp with time zone NOT NULL,
	"covered_to" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_coverage_range_check" CHECK ("delivery_coverage"."covered_to" > "delivery_coverage"."covered_from" and char_length(btrim("delivery_coverage"."device_ref")) > 0)
);
--> statement-breakpoint
CREATE TABLE "delivery_creative_map" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_system" text NOT NULL,
	"vendor_creative_id" text NOT NULL,
	"creative_version_id" uuid NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deactivated_at" timestamp with time zone,
	CONSTRAINT "delivery_creative_map_ids_check" CHECK (char_length(btrim("delivery_creative_map"."source_system")) > 0 and char_length(btrim("delivery_creative_map"."vendor_creative_id")) > 0),
	CONSTRAINT "delivery_creative_map_active_check" CHECK ("delivery_creative_map"."active" = ("delivery_creative_map"."deactivated_at" is null))
);
--> statement-breakpoint
CREATE TABLE "delivery_device_map" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_system" text NOT NULL,
	"device_ref" text NOT NULL,
	"placement_id" uuid NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deactivated_at" timestamp with time zone,
	CONSTRAINT "delivery_device_map_ids_check" CHECK (char_length(btrim("delivery_device_map"."source_system")) > 0 and char_length(btrim("delivery_device_map"."device_ref")) > 0),
	CONSTRAINT "delivery_device_map_active_check" CHECK ("delivery_device_map"."active" = ("delivery_device_map"."deactivated_at" is null))
);
--> statement-breakpoint
CREATE TABLE "ingestion_batch" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_key" text NOT NULL,
	"source_system" text NOT NULL,
	"file_sha256" text NOT NULL,
	"format" text NOT NULL,
	"mapping" jsonb NOT NULL,
	"rows_parsed" integer NOT NULL,
	"rows_inserted" integer NOT NULL,
	"rows_duplicate" integer NOT NULL,
	"rows_rejected" integer NOT NULL,
	"reject_counts" jsonb NOT NULL,
	"coverage_start" timestamp with time zone NOT NULL,
	"coverage_end" timestamp with time zone NOT NULL,
	"known_gaps" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ingestion_batch_format_check" CHECK ("ingestion_batch"."format" in ('CSV', 'JSON')),
	CONSTRAINT "ingestion_batch_sha256_check" CHECK ("ingestion_batch"."file_sha256" ~ '^[0-9a-f]{64}$' and "ingestion_batch"."batch_key" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "ingestion_batch_source_check" CHECK (char_length(btrim("ingestion_batch"."source_system")) > 0),
	CONSTRAINT "ingestion_batch_counts_check" CHECK ("ingestion_batch"."rows_parsed" >= 0 and "ingestion_batch"."rows_inserted" >= 0 and "ingestion_batch"."rows_duplicate" >= 0 and "ingestion_batch"."rows_rejected" >= 0 and "ingestion_batch"."rows_inserted" + "ingestion_batch"."rows_duplicate" + "ingestion_batch"."rows_rejected" <= "ingestion_batch"."rows_parsed"),
	CONSTRAINT "ingestion_batch_coverage_check" CHECK ("ingestion_batch"."coverage_end" > "ingestion_batch"."coverage_start")
);
--> statement-breakpoint
ALTER TABLE "evidence" ADD COLUMN "rejection_reason" text;--> statement-breakpoint
ALTER TABLE "evidence" ADD COLUMN "rights_ack_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "delivery_coverage" ADD CONSTRAINT "delivery_coverage_ingestion_batch_id_ingestion_batch_id_fk" FOREIGN KEY ("ingestion_batch_id") REFERENCES "public"."ingestion_batch"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_coverage" ADD CONSTRAINT "delivery_coverage_booking_line_id_booking_line_id_fk" FOREIGN KEY ("booking_line_id") REFERENCES "public"."booking_line"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_creative_map" ADD CONSTRAINT "delivery_creative_map_creative_version_id_creative_version_id_fk" FOREIGN KEY ("creative_version_id") REFERENCES "public"."creative_version"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_creative_map" ADD CONSTRAINT "delivery_creative_map_created_by_staff_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_device_map" ADD CONSTRAINT "delivery_device_map_placement_id_placement_id_fk" FOREIGN KEY ("placement_id") REFERENCES "public"."placement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_device_map" ADD CONSTRAINT "delivery_device_map_created_by_staff_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingestion_batch" ADD CONSTRAINT "ingestion_batch_created_by_staff_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_coverage_key" ON "delivery_coverage" USING btree ("ingestion_batch_id","booking_line_id","device_ref");--> statement-breakpoint
CREATE INDEX "delivery_coverage_line_idx" ON "delivery_coverage" USING btree ("booking_line_id","device_ref");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_creative_map_active_key" ON "delivery_creative_map" USING btree ("source_system","vendor_creative_id") WHERE "delivery_creative_map"."active";--> statement-breakpoint
CREATE INDEX "delivery_creative_map_version_idx" ON "delivery_creative_map" USING btree ("creative_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_device_map_active_key" ON "delivery_device_map" USING btree ("source_system","device_ref") WHERE "delivery_device_map"."active";--> statement-breakpoint
CREATE INDEX "delivery_device_map_placement_idx" ON "delivery_device_map" USING btree ("placement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ingestion_batch_key_key" ON "ingestion_batch" USING btree ("batch_key");--> statement-breakpoint
CREATE INDEX "ingestion_batch_created_idx" ON "ingestion_batch" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_rejection_check" CHECK (("evidence"."status" = 'REJECTED') = ("evidence"."rejection_reason" is not null and char_length(btrim("evidence"."rejection_reason")) > 0));--> statement-breakpoint

-- B9 integrity (ADR 0012). Hand-written, like 0003: Drizzle cannot express triggers.

-- Evidence: only review fields change while PENDING; ACCEPTED (APPROVED) and REJECTED rows are final (corrections are new records); never deleted.
CREATE TRIGGER evidence_review_fields_only
  BEFORE UPDATE ON evidence
  FOR EACH ROW WHEN (OLD.status = 'PENDING')
  EXECUTE FUNCTION keryx_reject_changes_except('status', 'reviewed_by', 'reviewed_at', 'rejection_reason', 'updated_at', 'version');--> statement-breakpoint
CREATE TRIGGER evidence_final_immutable
  BEFORE UPDATE ON evidence
  FOR EACH ROW WHEN (OLD.status IN ('APPROVED', 'REJECTED'))
  EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint
CREATE TRIGGER evidence_no_delete
  BEFORE DELETE ON evidence
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint

-- Ingestion batches and coverage are audit records of what the admin declared and applied: append-only.
CREATE TRIGGER ingestion_batch_append_only
  BEFORE UPDATE OR DELETE ON ingestion_batch
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint
CREATE TRIGGER delivery_coverage_append_only
  BEFORE UPDATE OR DELETE ON delivery_coverage
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_mutation();--> statement-breakpoint

-- Mappings are only ever deactivated, never edited or deleted, so the history of which id meant what stays intact.
CREATE TRIGGER delivery_device_map_deactivate_only
  BEFORE UPDATE OR DELETE ON delivery_device_map
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_changes_except('active', 'deactivated_at');--> statement-breakpoint
CREATE TRIGGER delivery_creative_map_deactivate_only
  BEFORE UPDATE OR DELETE ON delivery_creative_map
  FOR EACH ROW EXECUTE FUNCTION keryx_reject_changes_except('active', 'deactivated_at');
