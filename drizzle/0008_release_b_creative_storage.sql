ALTER TABLE "creative_version" ADD COLUMN "rights_ack_text_version" text;--> statement-breakpoint
ALTER TABLE "creative_version" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "file_asset" ADD COLUMN "scan_status" text DEFAULT 'NOT_SCANNED' NOT NULL;--> statement-breakpoint
ALTER TABLE "file_asset" ADD COLUMN "scanned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "file_asset" ADD COLUMN "scan_engine" text;--> statement-breakpoint
ALTER TABLE "file_asset" ADD COLUMN "scan_override_by" text;--> statement-breakpoint
ALTER TABLE "file_asset" ADD COLUMN "scan_override_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "file_asset" ADD COLUMN "scan_override_reason" text;--> statement-breakpoint
ALTER TABLE "file_asset" ADD COLUMN "retention_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "file_asset" ADD CONSTRAINT "file_asset_scan_override_by_staff_user_id_fk" FOREIGN KEY ("scan_override_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "file_asset_retention_idx" ON "file_asset" USING btree ("retention_until") WHERE "file_asset"."retention_until" is not null;--> statement-breakpoint
ALTER TABLE "file_asset" ADD CONSTRAINT "file_asset_scan_status_check" CHECK ("file_asset"."scan_status" in ('NOT_SCANNED', 'CLEAN', 'INFECTED', 'ERROR'));--> statement-breakpoint
ALTER TABLE "file_asset" ADD CONSTRAINT "file_asset_scan_override_check" CHECK (("file_asset"."scan_override_at" is null and "file_asset"."scan_override_by" is null and "file_asset"."scan_override_reason" is null) or ("file_asset"."scan_override_at" is not null and "file_asset"."scan_override_by" is not null and "file_asset"."scan_override_reason" is not null and char_length(btrim("file_asset"."scan_override_reason")) > 0));--> statement-breakpoint
ALTER TABLE "file_asset" ADD CONSTRAINT "file_asset_scan_gate_check" CHECK ("file_asset"."category" <> 'CREATIVE' or "file_asset"."status" <> 'VERIFIED' or "file_asset"."scan_status" = 'CLEAN' or "file_asset"."scan_override_at" is not null);