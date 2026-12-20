CREATE TABLE "booking" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quote_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"status" text DEFAULT 'CONFIRMED' NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancellation_reason" text,
	"cancellation_effective_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "booking_status_check" CHECK ("booking"."status" in ('CONFIRMED', 'SCHEDULED', 'LIVE', 'COMPLETED', 'CANCELLED')),
	CONSTRAINT "booking_range_check" CHECK ("booking"."end_date" > "booking"."start_date"),
	CONSTRAINT "booking_cancellation_check" CHECK (("booking"."status" = 'CANCELLED' and "booking"."cancelled_at" is not null and "booking"."cancellation_effective_at" is not null and "booking"."cancellation_reason" is not null and char_length(btrim("booking"."cancellation_reason")) > 0)
        or ("booking"."status" <> 'CANCELLED' and "booking"."cancelled_at" is null and "booking"."cancellation_effective_at" is null and "booking"."cancellation_reason" is null)),
	CONSTRAINT "booking_version_check" CHECK ("booking"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "booking_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"quote_line_id" uuid NOT NULL,
	"placement_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"booked_quantity" integer NOT NULL,
	"unit_rate_pesewas" bigint NOT NULL,
	"media_pesewas" bigint NOT NULL,
	"production_pesewas" bigint DEFAULT 0 NOT NULL,
	"discount_pesewas" bigint DEFAULT 0 NOT NULL,
	"tax_pesewas" bigint DEFAULT 0 NOT NULL,
	"amount_pesewas" bigint NOT NULL,
	"currency" text DEFAULT 'GHS' NOT NULL,
	"schedule_snapshot" jsonb NOT NULL,
	"current_approved_creative_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_line_id_booking_key" UNIQUE("id","booking_id"),
	CONSTRAINT "booking_line_range_check" CHECK ("booking_line"."end_date" > "booking_line"."start_date"),
	CONSTRAINT "booking_line_quantity_check" CHECK ("booking_line"."booked_quantity" >= 1),
	CONSTRAINT "booking_line_amounts_check" CHECK ("booking_line"."unit_rate_pesewas" >= 0 and "booking_line"."media_pesewas" >= 0 and "booking_line"."production_pesewas" >= 0 and "booking_line"."discount_pesewas" >= 0 and "booking_line"."tax_pesewas" >= 0
        and "booking_line"."amount_pesewas" = "booking_line"."media_pesewas" + "booking_line"."production_pesewas" - "booking_line"."discount_pesewas" + "booking_line"."tax_pesewas" and "booking_line"."amount_pesewas" >= 0),
	CONSTRAINT "booking_line_currency_check" CHECK ("booking_line"."currency" = 'GHS')
);
--> statement-breakpoint
CREATE TABLE "invoice" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"terms_snapshot" jsonb NOT NULL,
	"tax_snapshot" jsonb NOT NULL,
	"subtotal_pesewas" bigint NOT NULL,
	"tax_pesewas" bigint DEFAULT 0 NOT NULL,
	"total_pesewas" bigint NOT NULL,
	"currency" text DEFAULT 'GHS' NOT NULL,
	"state" text DEFAULT 'ISSUED' NOT NULL,
	"file_asset_id" uuid,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"issued_by" text NOT NULL,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "invoice_state_check" CHECK ("invoice"."state" in ('ISSUED', 'VOID')),
	CONSTRAINT "invoice_currency_check" CHECK ("invoice"."currency" = 'GHS'),
	CONSTRAINT "invoice_amounts_check" CHECK ("invoice"."subtotal_pesewas" >= 0 and "invoice"."tax_pesewas" >= 0 and "invoice"."total_pesewas" = "invoice"."subtotal_pesewas" + "invoice"."tax_pesewas"),
	CONSTRAINT "invoice_void_check" CHECK (("invoice"."state" = 'VOID' and "invoice"."voided_at" is not null and "invoice"."void_reason" is not null and char_length(btrim("invoice"."void_reason")) > 0)
        or ("invoice"."state" = 'ISSUED' and "invoice"."voided_at" is null and "invoice"."void_reason" is null)),
	CONSTRAINT "invoice_version_check" CHECK ("invoice"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "payment_record" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"method" text NOT NULL,
	"provider" text NOT NULL,
	"reference" text NOT NULL,
	"normalized_reference" text NOT NULL,
	"amount_pesewas" bigint NOT NULL,
	"currency" text DEFAULT 'GHS' NOT NULL,
	"reported_at" timestamp with time zone NOT NULL,
	"reported_by" text,
	"verified_by" text,
	"verified_at" timestamp with time zone,
	"decision_reason" text,
	"state" text DEFAULT 'REPORTED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "payment_record_method_check" CHECK ("payment_record"."method" in ('BANK', 'MOMO')),
	CONSTRAINT "payment_record_state_check" CHECK ("payment_record"."state" in ('REPORTED', 'VERIFIED', 'REJECTED', 'REVERSED')),
	CONSTRAINT "payment_record_currency_check" CHECK ("payment_record"."currency" = 'GHS'),
	CONSTRAINT "payment_record_amount_check" CHECK ("payment_record"."amount_pesewas" > 0),
	CONSTRAINT "payment_record_provider_check" CHECK (char_length(btrim("payment_record"."provider")) > 0),
	CONSTRAINT "payment_record_reference_check" CHECK (char_length(btrim("payment_record"."reference")) > 0 and char_length("payment_record"."normalized_reference") > 0 and "payment_record"."normalized_reference" = upper(btrim("payment_record"."normalized_reference"))),
	CONSTRAINT "payment_record_verified_check" CHECK ("payment_record"."state" not in ('VERIFIED', 'REVERSED') or ("payment_record"."verified_by" is not null and "payment_record"."verified_at" is not null)),
	CONSTRAINT "payment_record_reason_check" CHECK ("payment_record"."state" not in ('REJECTED', 'REVERSED') or ("payment_record"."decision_reason" is not null and char_length(btrim("payment_record"."decision_reason")) > 0)),
	CONSTRAINT "payment_record_version_check" CHECK ("payment_record"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "quote" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid,
	"organization_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"supersedes_quote_id" uuid,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"valid_until" timestamp with time zone,
	"conditional" boolean DEFAULT false NOT NULL,
	"currency" text DEFAULT 'GHS' NOT NULL,
	"subtotal_pesewas" bigint NOT NULL,
	"tax_pesewas" bigint DEFAULT 0 NOT NULL,
	"total_pesewas" bigint NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by" text,
	"terms_version" text,
	"contract_ref" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "quote_status_check" CHECK ("quote"."status" in ('DRAFT', 'SENT', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN')),
	CONSTRAINT "quote_currency_check" CHECK ("quote"."currency" = 'GHS'),
	CONSTRAINT "quote_amounts_check" CHECK ("quote"."subtotal_pesewas" >= 0 and "quote"."tax_pesewas" >= 0 and "quote"."total_pesewas" = "quote"."subtotal_pesewas" + "quote"."tax_pesewas"),
	CONSTRAINT "quote_revision_check" CHECK ("quote"."revision" >= 1 and ("quote"."revision" = 1) = ("quote"."supersedes_quote_id" is null)),
	CONSTRAINT "quote_sent_validity_check" CHECK ("quote"."status" not in ('SENT', 'ACCEPTED') or "quote"."valid_until" is not null),
	CONSTRAINT "quote_accepted_check" CHECK (("quote"."status" = 'ACCEPTED') = ("quote"."accepted_at" is not null)
        and ("quote"."status" <> 'ACCEPTED' or ("quote"."accepted_by" is not null and "quote"."terms_version" is not null and "quote"."contract_ref" is not null))),
	CONSTRAINT "quote_version_check" CHECK ("quote"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "quote_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quote_id" uuid NOT NULL,
	"placement_id" uuid,
	"format" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"unit_rate_pesewas" bigint NOT NULL,
	"media_pesewas" bigint NOT NULL,
	"production_pesewas" bigint DEFAULT 0 NOT NULL,
	"discount_pesewas" bigint DEFAULT 0 NOT NULL,
	"tax_pesewas" bigint DEFAULT 0 NOT NULL,
	"amount_pesewas" bigint NOT NULL,
	"currency" text DEFAULT 'GHS' NOT NULL,
	"scope_snapshot" jsonb NOT NULL,
	"allocation_rationale" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_line_format_check" CHECK ("quote_line"."format" in ('WALL', 'SCREEN')),
	CONSTRAINT "quote_line_range_check" CHECK ("quote_line"."end_date" > "quote_line"."start_date"),
	CONSTRAINT "quote_line_quantity_check" CHECK ("quote_line"."quantity" >= 1),
	CONSTRAINT "quote_line_amounts_check" CHECK ("quote_line"."unit_rate_pesewas" >= 0 and "quote_line"."media_pesewas" >= 0 and "quote_line"."production_pesewas" >= 0 and "quote_line"."discount_pesewas" >= 0 and "quote_line"."tax_pesewas" >= 0
        and "quote_line"."amount_pesewas" = "quote_line"."media_pesewas" + "quote_line"."production_pesewas" - "quote_line"."discount_pesewas" + "quote_line"."tax_pesewas" and "quote_line"."amount_pesewas" >= 0),
	CONSTRAINT "quote_line_currency_check" CHECK ("quote_line"."currency" = 'GHS')
);
--> statement-breakpoint
CREATE TABLE "creative_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"booking_line_id" uuid,
	"version_no" integer NOT NULL,
	"file_asset_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"mime" text NOT NULL,
	"width_px" integer,
	"height_px" integer,
	"duration_ms" integer,
	"status" text DEFAULT 'UPLOADED' NOT NULL,
	"uploaded_by" text NOT NULL,
	"decision_by" text,
	"decision_at" timestamp with time zone,
	"rejection_reason" text,
	"rights_ack_at" timestamp with time zone,
	"regulatory_clearance_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "creative_version_status_check" CHECK ("creative_version"."status" in ('UPLOADED', 'QUARANTINED', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'SUPERSEDED')),
	CONSTRAINT "creative_version_no_check" CHECK ("creative_version"."version_no" >= 1),
	CONSTRAINT "creative_version_sha256_check" CHECK ("creative_version"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "creative_version_dimensions_check" CHECK (("creative_version"."width_px" is null or "creative_version"."width_px" > 0) and ("creative_version"."height_px" is null or "creative_version"."height_px" > 0) and ("creative_version"."duration_ms" is null or "creative_version"."duration_ms" > 0)),
	CONSTRAINT "creative_version_decision_check" CHECK ("creative_version"."status" not in ('APPROVED', 'REJECTED') or ("creative_version"."decision_by" is not null and "creative_version"."decision_at" is not null)),
	CONSTRAINT "creative_version_approved_rights_check" CHECK ("creative_version"."status" <> 'APPROVED' or "creative_version"."rights_ack_at" is not null),
	CONSTRAINT "creative_version_rejection_check" CHECK ("creative_version"."status" <> 'REJECTED' or ("creative_version"."rejection_reason" is not null and char_length(btrim("creative_version"."rejection_reason")) > 0)),
	CONSTRAINT "creative_version_version_check" CHECK ("creative_version"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "delivery_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_system" text NOT NULL,
	"device_ref" text NOT NULL,
	"external_event_id" text NOT NULL,
	"placement_id" uuid NOT NULL,
	"booking_line_id" uuid,
	"creative_version_id" uuid,
	"started_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"duration_ms" integer,
	"outcome" text NOT NULL,
	"ingestion_batch_id" text NOT NULL,
	"validated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_event_outcome_check" CHECK ("delivery_event"."outcome" in ('COMPLETED', 'PARTIAL', 'FAILED', 'SKIPPED')),
	CONSTRAINT "delivery_event_ids_check" CHECK (char_length(btrim("delivery_event"."source_system")) > 0 and char_length(btrim("delivery_event"."device_ref")) > 0 and char_length(btrim("delivery_event"."external_event_id")) > 0),
	CONSTRAINT "delivery_event_duration_check" CHECK ("delivery_event"."duration_ms" is null or "delivery_event"."duration_ms" >= 0),
	CONSTRAINT "delivery_event_times_check" CHECK ("delivery_event"."completed_at" is null or "delivery_event"."completed_at" >= "delivery_event"."started_at"),
	CONSTRAINT "delivery_event_completed_check" CHECK ("delivery_event"."outcome" <> 'COMPLETED' or ("delivery_event"."completed_at" is not null and "delivery_event"."duration_ms" is not null)),
	CONSTRAINT "delivery_event_match_check" CHECK ("delivery_event"."creative_version_id" is null or "delivery_event"."booking_line_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_line_id" uuid NOT NULL,
	"file_asset_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	"location_verification_method" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "evidence_kind_check" CHECK ("evidence"."kind" in ('WALL_POSTED', 'WALL_INSPECTION', 'WALL_REMOVED', 'SCREEN_REPORT')),
	CONSTRAINT "evidence_status_check" CHECK ("evidence"."status" in ('PENDING', 'APPROVED', 'REJECTED')),
	CONSTRAINT "evidence_method_check" CHECK (char_length(btrim("evidence"."location_verification_method")) > 0),
	CONSTRAINT "evidence_reviewed_check" CHECK ("evidence"."status" = 'PENDING' or ("evidence"."reviewed_by" is not null and "evidence"."reviewed_at" is not null)),
	CONSTRAINT "evidence_version_check" CHECK ("evidence"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "file_asset" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid,
	"category" text NOT NULL,
	"storage_key" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" text,
	"access" text DEFAULT 'PRIVATE' NOT NULL,
	"status" text DEFAULT 'UPLOADING' NOT NULL,
	"created_by" text NOT NULL,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_asset_category_check" CHECK ("file_asset"."category" in ('CREATIVE', 'EVIDENCE', 'INVOICE', 'REPORT', 'CONTRACT', 'OTHER')),
	CONSTRAINT "file_asset_access_check" CHECK ("file_asset"."access" in ('PRIVATE', 'PUBLIC')),
	CONSTRAINT "file_asset_status_check" CHECK ("file_asset"."status" in ('UPLOADING', 'QUARANTINED', 'VERIFIED', 'REJECTED')),
	CONSTRAINT "file_asset_size_check" CHECK ("file_asset"."size_bytes" > 0),
	CONSTRAINT "file_asset_key_check" CHECK (char_length("file_asset"."storage_key") > 0 and char_length(btrim("file_asset"."mime")) > 0),
	CONSTRAINT "file_asset_sha256_check" CHECK ("file_asset"."sha256" is null or "file_asset"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "file_asset_verified_check" CHECK ("file_asset"."status" <> 'VERIFIED' or ("file_asset"."verified_at" is not null and "file_asset"."sha256" is not null))
);
--> statement-breakpoint
CREATE TABLE "incident" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"placement_id" uuid NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"cause" text NOT NULL,
	"affected_from" timestamp with time zone,
	"affected_to" timestamp with time zone,
	"state" text DEFAULT 'OPEN' NOT NULL,
	"response" text,
	"makegood_decision" text,
	"decided_by" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "incident_state_check" CHECK ("incident"."state" in ('OPEN', 'RESOLVED')),
	CONSTRAINT "incident_decision_check" CHECK ("incident"."makegood_decision" is null or "incident"."makegood_decision" in ('NONE', 'MAKEGOOD', 'CREDIT')),
	CONSTRAINT "incident_cause_check" CHECK (char_length(btrim("incident"."cause")) > 0),
	CONSTRAINT "incident_affected_check" CHECK ("incident"."affected_from" is null or "incident"."affected_to" is null or "incident"."affected_to" > "incident"."affected_from"),
	CONSTRAINT "incident_resolved_check" CHECK (("incident"."state" = 'OPEN' and "incident"."resolved_at" is null) or ("incident"."state" = 'RESOLVED' and "incident"."resolved_at" is not null and "incident"."resolved_at" >= "incident"."opened_at")),
	CONSTRAINT "incident_decision_by_check" CHECK ("incident"."makegood_decision" is null or "incident"."decided_by" is not null),
	CONSTRAINT "incident_version_check" CHECK ("incident"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "report" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_coverage" jsonb NOT NULL,
	"metrics_snapshot" jsonb NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"file_asset_id" uuid,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"published_by" text,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "report_status_check" CHECK ("report"."status" in ('DRAFT', 'APPROVED', 'PUBLISHED')),
	CONSTRAINT "report_revision_check" CHECK ("report"."revision" >= 1),
	CONSTRAINT "report_period_check" CHECK ("report"."period_end" > "report"."period_start"),
	CONSTRAINT "report_status_fields_check" CHECK (("report"."status" = 'DRAFT' and "report"."published_at" is null)
        or ("report"."status" = 'APPROVED' and "report"."approved_by" is not null and "report"."approved_at" is not null and "report"."published_at" is null)
        or ("report"."status" = 'PUBLISHED' and "report"."approved_by" is not null and "report"."approved_at" is not null and "report"."published_by" is not null and "report"."published_at" is not null)),
	CONSTRAINT "report_version_check" CHECK ("report"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "settlement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" uuid NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"share_bps" integer NOT NULL,
	"attributable_receipts_pesewas" bigint NOT NULL,
	"allocation_method" text NOT NULL,
	"amount_due_pesewas" bigint NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"manual_paid_ref" text,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "settlement_status_check" CHECK ("settlement"."status" in ('DRAFT', 'APPROVED', 'PAID')),
	CONSTRAINT "settlement_revision_check" CHECK ("settlement"."revision" >= 1),
	CONSTRAINT "settlement_period_check" CHECK ("settlement"."period_end" > "settlement"."period_start"),
	CONSTRAINT "settlement_share_check" CHECK ("settlement"."share_bps" between 0 and 10000),
	CONSTRAINT "settlement_amounts_check" CHECK ("settlement"."attributable_receipts_pesewas" >= 0 and "settlement"."amount_due_pesewas" >= 0 and "settlement"."amount_due_pesewas" <= "settlement"."attributable_receipts_pesewas"),
	CONSTRAINT "settlement_method_check" CHECK (char_length(btrim("settlement"."allocation_method")) > 0),
	CONSTRAINT "settlement_status_fields_check" CHECK (("settlement"."status" = 'DRAFT' and "settlement"."paid_at" is null and "settlement"."manual_paid_ref" is null)
        or ("settlement"."status" = 'APPROVED' and "settlement"."approved_by" is not null and "settlement"."approved_at" is not null and "settlement"."paid_at" is null and "settlement"."manual_paid_ref" is null)
        or ("settlement"."status" = 'PAID' and "settlement"."approved_by" is not null and "settlement"."approved_at" is not null and "settlement"."paid_at" is not null and "settlement"."manual_paid_ref" is not null and char_length(btrim("settlement"."manual_paid_ref")) > 0)),
	CONSTRAINT "settlement_version_check" CHECK ("settlement"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "invitation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"intended_verified_email" text NOT NULL,
	"role" text DEFAULT 'ADVERTISER_VIEWER' NOT NULL,
	"nonce_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"consumed_by" text,
	"invited_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitation_role_check" CHECK ("invitation"."role" in ('ADVERTISER_ADMIN', 'ADVERTISER_VIEWER')),
	CONSTRAINT "invitation_email_check" CHECK ("invitation"."intended_verified_email" = lower(btrim("invitation"."intended_verified_email")) and char_length("invitation"."intended_verified_email") > 0),
	CONSTRAINT "invitation_nonce_hash_check" CHECK (char_length("invitation"."nonce_hash") >= 32),
	CONSTRAINT "invitation_expiry_check" CHECK ("invitation"."expires_at" > "invitation"."created_at"),
	CONSTRAINT "invitation_consumed_pair_check" CHECK (("invitation"."consumed_at" is null) = ("invitation"."consumed_by" is null))
);
--> statement-breakpoint
CREATE TABLE "membership" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "membership_role_check" CHECK ("membership"."role" in ('ADVERTISER_ADMIN', 'ADVERTISER_VIEWER')),
	CONSTRAINT "membership_status_check" CHECK ("membership"."status" in ('ACTIVE', 'REVOKED')),
	CONSTRAINT "membership_version_check" CHECK ("membership"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "organization" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"display_name" text NOT NULL,
	"billing_name" text,
	"billing_contact" text,
	"owner_verified_by" text,
	"lifecycle" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "organization_lifecycle_check" CHECK ("organization"."lifecycle" in ('ACTIVE', 'SUSPENDED', 'ARCHIVED')),
	CONSTRAINT "organization_display_name_check" CHECK (char_length(btrim("organization"."display_name")) > 0),
	CONSTRAINT "organization_version_check" CHECK ("organization"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "inventory_unit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"placement_id" uuid NOT NULL,
	"unit_key" text NOT NULL,
	"sellable" boolean DEFAULT true NOT NULL,
	"active_from" date,
	"active_to" date,
	"operational_state" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "inventory_unit_key_format_check" CHECK ("inventory_unit"."unit_key" ~ '^(WALL|PAID|HOST)-[0-9]{1,2}$'),
	CONSTRAINT "inventory_unit_host_not_sellable_check" CHECK ("inventory_unit"."unit_key" !~ '^HOST-' or "inventory_unit"."sellable" = false),
	CONSTRAINT "inventory_unit_state_check" CHECK ("inventory_unit"."operational_state" in ('ACTIVE', 'PAUSED', 'RETIRED')),
	CONSTRAINT "inventory_unit_active_range_check" CHECK ("inventory_unit"."active_from" is null or "inventory_unit"."active_to" is null or "inventory_unit"."active_to" > "inventory_unit"."active_from"),
	CONSTRAINT "inventory_unit_version_check" CHECK ("inventory_unit"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "reservation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inventory_unit_id" uuid NOT NULL,
	"quote_line_id" uuid,
	"booking_line_id" uuid,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"state" text NOT NULL,
	"hold_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "reservation_state_check" CHECK ("reservation"."state" in ('HELD', 'COMMITTED', 'RELEASED', 'EXPIRED')),
	CONSTRAINT "reservation_owner_check" CHECK (("reservation"."state" = 'HELD' and "reservation"."quote_line_id" is not null and "reservation"."booking_line_id" is null and "reservation"."hold_expires_at" is not null)
        or ("reservation"."state" = 'COMMITTED' and "reservation"."booking_line_id" is not null and "reservation"."quote_line_id" is null and "reservation"."hold_expires_at" is null)
        or ("reservation"."state" = 'RELEASED' and num_nonnulls("reservation"."quote_line_id", "reservation"."booking_line_id") = 1)
        or ("reservation"."state" = 'EXPIRED' and "reservation"."quote_line_id" is not null and "reservation"."booking_line_id" is null)),
	CONSTRAINT "reservation_version_check" CHECK ("reservation"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "booking" ADD CONSTRAINT "booking_quote_id_quote_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quote"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking" ADD CONSTRAINT "booking_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking" ADD CONSTRAINT "booking_created_by_staff_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_line" ADD CONSTRAINT "booking_line_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_line" ADD CONSTRAINT "booking_line_quote_line_id_quote_line_id_fk" FOREIGN KEY ("quote_line_id") REFERENCES "public"."quote_line"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_line" ADD CONSTRAINT "booking_line_placement_id_placement_id_fk" FOREIGN KEY ("placement_id") REFERENCES "public"."placement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_line" ADD CONSTRAINT "booking_line_current_approved_creative_id_creative_version_id_fk" FOREIGN KEY ("current_approved_creative_id") REFERENCES "public"."creative_version"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_file_asset_id_file_asset_id_fk" FOREIGN KEY ("file_asset_id") REFERENCES "public"."file_asset"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_issued_by_staff_user_id_fk" FOREIGN KEY ("issued_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_record" ADD CONSTRAINT "payment_record_invoice_id_invoice_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoice"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_record" ADD CONSTRAINT "payment_record_reported_by_user_id_fk" FOREIGN KEY ("reported_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_record" ADD CONSTRAINT "payment_record_verified_by_staff_user_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote" ADD CONSTRAINT "quote_lead_id_lead_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."lead"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote" ADD CONSTRAINT "quote_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote" ADD CONSTRAINT "quote_supersedes_quote_id_quote_id_fk" FOREIGN KEY ("supersedes_quote_id") REFERENCES "public"."quote"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote" ADD CONSTRAINT "quote_accepted_by_staff_user_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote" ADD CONSTRAINT "quote_created_by_staff_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_line" ADD CONSTRAINT "quote_line_quote_id_quote_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quote"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_line" ADD CONSTRAINT "quote_line_placement_id_placement_id_fk" FOREIGN KEY ("placement_id") REFERENCES "public"."placement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_version" ADD CONSTRAINT "creative_version_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_version" ADD CONSTRAINT "creative_version_file_asset_id_file_asset_id_fk" FOREIGN KEY ("file_asset_id") REFERENCES "public"."file_asset"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_version" ADD CONSTRAINT "creative_version_uploaded_by_user_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_version" ADD CONSTRAINT "creative_version_decision_by_staff_user_id_fk" FOREIGN KEY ("decision_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_version" ADD CONSTRAINT "creative_version_line_booking_fk" FOREIGN KEY ("booking_line_id","booking_id") REFERENCES "public"."booking_line"("id","booking_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_event" ADD CONSTRAINT "delivery_event_placement_id_placement_id_fk" FOREIGN KEY ("placement_id") REFERENCES "public"."placement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_event" ADD CONSTRAINT "delivery_event_booking_line_id_booking_line_id_fk" FOREIGN KEY ("booking_line_id") REFERENCES "public"."booking_line"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_event" ADD CONSTRAINT "delivery_event_creative_version_id_creative_version_id_fk" FOREIGN KEY ("creative_version_id") REFERENCES "public"."creative_version"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_booking_line_id_booking_line_id_fk" FOREIGN KEY ("booking_line_id") REFERENCES "public"."booking_line"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_file_asset_id_file_asset_id_fk" FOREIGN KEY ("file_asset_id") REFERENCES "public"."file_asset"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_reviewed_by_staff_user_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_asset" ADD CONSTRAINT "file_asset_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_asset" ADD CONSTRAINT "file_asset_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident" ADD CONSTRAINT "incident_placement_id_placement_id_fk" FOREIGN KEY ("placement_id") REFERENCES "public"."placement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident" ADD CONSTRAINT "incident_decided_by_staff_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident" ADD CONSTRAINT "incident_created_by_staff_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report" ADD CONSTRAINT "report_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report" ADD CONSTRAINT "report_file_asset_id_file_asset_id_fk" FOREIGN KEY ("file_asset_id") REFERENCES "public"."file_asset"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report" ADD CONSTRAINT "report_approved_by_staff_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report" ADD CONSTRAINT "report_published_by_staff_user_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement" ADD CONSTRAINT "settlement_site_id_site_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."site"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement" ADD CONSTRAINT "settlement_approved_by_staff_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement" ADD CONSTRAINT "settlement_created_by_staff_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_consumed_by_user_id_fk" FOREIGN KEY ("consumed_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_invited_by_staff_user_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership" ADD CONSTRAINT "membership_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership" ADD CONSTRAINT "membership_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_owner_verified_by_staff_user_id_fk" FOREIGN KEY ("owner_verified_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_unit" ADD CONSTRAINT "inventory_unit_placement_id_placement_id_fk" FOREIGN KEY ("placement_id") REFERENCES "public"."placement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservation" ADD CONSTRAINT "reservation_inventory_unit_id_inventory_unit_id_fk" FOREIGN KEY ("inventory_unit_id") REFERENCES "public"."inventory_unit"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservation" ADD CONSTRAINT "reservation_quote_line_id_quote_line_id_fk" FOREIGN KEY ("quote_line_id") REFERENCES "public"."quote_line"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservation" ADD CONSTRAINT "reservation_booking_line_id_booking_line_id_fk" FOREIGN KEY ("booking_line_id") REFERENCES "public"."booking_line"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "booking_quote_key" ON "booking" USING btree ("quote_id");--> statement-breakpoint
CREATE UNIQUE INDEX "booking_reference_key" ON "booking" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "booking_org_idx" ON "booking" USING btree ("organization_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "booking_line_quote_line_key" ON "booking_line" USING btree ("quote_line_id");--> statement-breakpoint
CREATE INDEX "booking_line_booking_idx" ON "booking_line" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "booking_line_placement_idx" ON "booking_line" USING btree ("placement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_reference_key" ON "invoice" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "invoice_booking_idx" ON "invoice" USING btree ("booking_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_record_reference_key" ON "payment_record" USING btree ("method",upper(btrim("provider")),"normalized_reference") WHERE "payment_record"."state" <> 'REJECTED';--> statement-breakpoint
CREATE INDEX "payment_record_invoice_idx" ON "payment_record" USING btree ("invoice_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_reference_key" ON "quote" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "quote_org_idx" ON "quote" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "quote_lead_idx" ON "quote" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "quote_validity_idx" ON "quote" USING btree ("valid_until") WHERE "quote"."status" = 'SENT';--> statement-breakpoint
CREATE INDEX "quote_line_quote_idx" ON "quote_line" USING btree ("quote_id");--> statement-breakpoint
CREATE INDEX "quote_line_placement_idx" ON "quote_line" USING btree ("placement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "creative_version_scope_key" ON "creative_version" USING btree ("booking_id",coalesce("booking_line_id", '00000000-0000-0000-0000-000000000000'::uuid),"version_no");--> statement-breakpoint
CREATE INDEX "creative_version_booking_idx" ON "creative_version" USING btree ("booking_id","status");--> statement-breakpoint
CREATE INDEX "creative_version_line_idx" ON "creative_version" USING btree ("booking_line_id");--> statement-breakpoint
CREATE INDEX "creative_version_file_idx" ON "creative_version" USING btree ("file_asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_event_source_key" ON "delivery_event" USING btree ("source_system","device_ref","external_event_id");--> statement-breakpoint
CREATE INDEX "delivery_event_line_idx" ON "delivery_event" USING btree ("booking_line_id","started_at");--> statement-breakpoint
CREATE INDEX "delivery_event_placement_idx" ON "delivery_event" USING btree ("placement_id","started_at");--> statement-breakpoint
CREATE INDEX "delivery_event_batch_idx" ON "delivery_event" USING btree ("ingestion_batch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "evidence_file_asset_key" ON "evidence" USING btree ("file_asset_id");--> statement-breakpoint
CREATE INDEX "evidence_line_idx" ON "evidence" USING btree ("booking_line_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "file_asset_storage_key_key" ON "file_asset" USING btree ("storage_key");--> statement-breakpoint
CREATE INDEX "file_asset_org_idx" ON "file_asset" USING btree ("organization_id","category");--> statement-breakpoint
CREATE INDEX "incident_placement_idx" ON "incident" USING btree ("placement_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "report_booking_period_revision_key" ON "report" USING btree ("booking_id","period_start","period_end","revision");--> statement-breakpoint
CREATE INDEX "report_booking_idx" ON "report" USING btree ("booking_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "settlement_site_period_revision_key" ON "settlement" USING btree ("site_id","period_start","period_end","revision");--> statement-breakpoint
CREATE INDEX "settlement_status_idx" ON "settlement" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "invitation_nonce_hash_key" ON "invitation" USING btree ("nonce_hash");--> statement-breakpoint
CREATE INDEX "invitation_org_idx" ON "invitation" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "invitation_email_idx" ON "invitation" USING btree ("intended_verified_email");--> statement-breakpoint
CREATE UNIQUE INDEX "membership_org_user_key" ON "membership" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX "membership_user_idx" ON "membership" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "organization_lifecycle_idx" ON "organization" USING btree ("lifecycle");--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_unit_placement_key_key" ON "inventory_unit" USING btree ("placement_id","unit_key");--> statement-breakpoint
CREATE INDEX "inventory_unit_placement_idx" ON "inventory_unit" USING btree ("placement_id","sellable");--> statement-breakpoint
CREATE INDEX "reservation_unit_idx" ON "reservation" USING btree ("inventory_unit_id","state");--> statement-breakpoint
CREATE INDEX "reservation_quote_line_idx" ON "reservation" USING btree ("quote_line_id");--> statement-breakpoint
CREATE INDEX "reservation_booking_line_idx" ON "reservation" USING btree ("booking_line_id");--> statement-breakpoint
CREATE INDEX "reservation_hold_expiry_idx" ON "reservation" USING btree ("hold_expires_at") WHERE "reservation"."state" = 'HELD';--> statement-breakpoint
CREATE UNIQUE INDEX "reservation_held_line_unit_key" ON "reservation" USING btree ("quote_line_id","inventory_unit_id") WHERE "reservation"."state" = 'HELD';--> statement-breakpoint
CREATE UNIQUE INDEX "reservation_committed_line_unit_key" ON "reservation" USING btree ("booking_line_id","inventory_unit_id") WHERE "reservation"."state" = 'COMMITTED';