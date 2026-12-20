CREATE TABLE "placement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" uuid NOT NULL,
	"public_slug" text NOT NULL,
	"format" text NOT NULL,
	"public_title" text NOT NULL,
	"public_summary" text,
	"photo_asset_ref" text,
	"width_mm" integer,
	"height_mm" integer,
	"resolution_width_px" integer,
	"resolution_height_px" integer,
	"orientation" text,
	"operating_hours_spec" jsonb,
	"capacity" integer NOT NULL,
	"creative_spec_public" text,
	"price_pesewas" integer,
	"price_publish_approved" boolean DEFAULT false NOT NULL,
	"currency" text DEFAULT 'GHS' NOT NULL,
	"state" text DEFAULT 'DRAFT' NOT NULL,
	"published_at" timestamp with time zone,
	"readiness_verified_at" timestamp with time zone,
	"readiness_valid_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "placement_format_check" CHECK ("placement"."format" in ('WALL', 'SCREEN')),
	CONSTRAINT "placement_state_check" CHECK ("placement"."state" in ('DRAFT', 'READY', 'PAUSED', 'ARCHIVED')),
	CONSTRAINT "placement_slug_format_check" CHECK ("placement"."public_slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "placement_capacity_check" CHECK ("placement"."capacity" >= 0),
	CONSTRAINT "placement_wall_capacity_check" CHECK ("placement"."format" <> 'WALL' or "placement"."capacity" = 1),
	CONSTRAINT "placement_price_check" CHECK ("placement"."price_pesewas" is null or "placement"."price_pesewas" >= 0),
	CONSTRAINT "placement_currency_check" CHECK ("placement"."currency" = 'GHS'),
	CONSTRAINT "placement_price_approval_check" CHECK ("placement"."price_publish_approved" = false or "placement"."price_pesewas" is not null),
	CONSTRAINT "placement_dimensions_check" CHECK (("placement"."width_mm" is null or "placement"."width_mm" > 0) and ("placement"."height_mm" is null or "placement"."height_mm" > 0) and ("placement"."resolution_width_px" is null or "placement"."resolution_width_px" > 0) and ("placement"."resolution_height_px" is null or "placement"."resolution_height_px" > 0)),
	CONSTRAINT "placement_format_fields_check" CHECK (("placement"."format" = 'WALL' and "placement"."resolution_width_px" is null and "placement"."resolution_height_px" is null) or ("placement"."format" = 'SCREEN' and "placement"."width_mm" is null and "placement"."height_mm" is null)),
	CONSTRAINT "placement_ready_specs_check" CHECK ("placement"."state" <> 'READY' or (
        ("placement"."format" = 'WALL' and "placement"."width_mm" is not null and "placement"."height_mm" is not null)
        or ("placement"."format" = 'SCREEN' and "placement"."resolution_width_px" is not null and "placement"."resolution_height_px" is not null and "placement"."orientation" is not null and "placement"."operating_hours_spec" is not null)
      )),
	CONSTRAINT "placement_published_state_check" CHECK ("placement"."published_at" is null or "placement"."state" in ('READY', 'PAUSED', 'ARCHIVED')),
	CONSTRAINT "placement_version_check" CHECK ("placement"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "public_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"contact_email" text,
	"contact_whatsapp" text,
	"allow_price_display" boolean DEFAULT false NOT NULL,
	"founder_content" text,
	"terms_version" text,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "public_settings_singleton_check" CHECK ("public_settings"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "readiness_record" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" uuid NOT NULL,
	"placement_id" uuid,
	"requirement_type" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"private_reference" text,
	"private_notes" text,
	"not_required_reason" text,
	"verified_by" text,
	"verified_at" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"no_expiry" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "readiness_requirement_check" CHECK ("readiness_record"."requirement_type" in ('RIGHTS', 'OWNER_AUTHORITY', 'MMDA_APPROVAL', 'ROAD_CLEARANCE', 'SAFETY', 'INSURANCE', 'MEDIA_ASSET', 'SPECS', 'OTHER')),
	CONSTRAINT "readiness_status_check" CHECK ("readiness_record"."status" in ('PENDING', 'VERIFIED', 'NOT_REQUIRED', 'EXPIRED', 'REVOKED')),
	CONSTRAINT "readiness_not_required_reason_check" CHECK ("readiness_record"."status" <> 'NOT_REQUIRED' or ("readiness_record"."not_required_reason" is not null and char_length(btrim("readiness_record"."not_required_reason")) > 0)),
	CONSTRAINT "readiness_verified_check" CHECK ("readiness_record"."status" <> 'VERIFIED' or ("readiness_record"."verified_by" is not null and "readiness_record"."verified_at" is not null and ("readiness_record"."valid_until" is not null or "readiness_record"."no_expiry"))),
	CONSTRAINT "readiness_no_expiry_check" CHECK (not "readiness_record"."no_expiry" or "readiness_record"."valid_until" is null),
	CONSTRAINT "readiness_version_check" CHECK ("readiness_record"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "site" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"internal_name" text NOT NULL,
	"public_title" text NOT NULL,
	"slug" text NOT NULL,
	"type_context" text NOT NULL,
	"area" text NOT NULL,
	"city" text NOT NULL,
	"private_address" text,
	"private_contact" text,
	"public_address" text,
	"latitude" double precision,
	"longitude" double precision,
	"state" text DEFAULT 'DRAFT' NOT NULL,
	"published_at" timestamp with time zone,
	"agreement_status" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "site_state_check" CHECK ("site"."state" in ('DRAFT', 'READY', 'PAUSED', 'ARCHIVED')),
	CONSTRAINT "site_slug_format_check" CHECK ("site"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "site_lat_lng_pair_check" CHECK (("site"."latitude" is null) = ("site"."longitude" is null)),
	CONSTRAINT "site_lat_lng_range_check" CHECK (("site"."latitude" is null or "site"."latitude" between -90 and 90) and ("site"."longitude" is null or "site"."longitude" between -180 and 180)),
	CONSTRAINT "site_published_state_check" CHECK ("site"."published_at" is null or "site"."state" in ('READY', 'PAUSED', 'ARCHIVED')),
	CONSTRAINT "site_version_check" CHECK ("site"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "staff" (
	"user_id" text PRIMARY KEY NOT NULL,
	"role" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "staff_role_check" CHECK ("staff"."role" in ('ADMIN', 'OPERATOR'))
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lead" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference" text NOT NULL,
	"type" text NOT NULL,
	"state" text DEFAULT 'NEW' NOT NULL,
	"state_reason" text,
	"name" text NOT NULL,
	"organization" text NOT NULL,
	"normalized_email" text,
	"phone_e164" text,
	"channel_preference" text,
	"product_interest" text,
	"area" text,
	"placement_id" uuid,
	"requested_start" date,
	"requested_end" date,
	"budget_range" text,
	"brief" text,
	"host_type" text,
	"venue_category" text,
	"equipment_hours_description" text,
	"authority_claim" text,
	"utm_source" text,
	"utm_medium" text,
	"utm_campaign" text,
	"consent_version" text NOT NULL,
	"consent_ack_at" timestamp with time zone NOT NULL,
	"marketing_opt_in_at" timestamp with time zone,
	"assigned_staff_id" text,
	"follow_up_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "lead_type_check" CHECK ("lead"."type" in ('ADVERTISER', 'HOST')),
	CONSTRAINT "lead_state_check" CHECK ("lead"."state" in ('NEW', 'CONTACTED', 'QUALIFIED', 'WON', 'LOST', 'INVALID', 'DUPLICATE')),
	CONSTRAINT "lead_channel_check" CHECK ("lead"."channel_preference" is null or "lead"."channel_preference" in ('EMAIL', 'PHONE', 'WHATSAPP')),
	CONSTRAINT "lead_interest_check" CHECK ("lead"."product_interest" is null or "lead"."product_interest" in ('WALL', 'SCREEN', 'BOTH', 'UNSURE')),
	CONSTRAINT "lead_budget_check" CHECK ("lead"."budget_range" is null or "lead"."budget_range" in ('UNSURE', 'UNDER_1000', 'FROM_1000_TO_3000', 'FROM_3000_TO_10000', 'OVER_10000')),
	CONSTRAINT "lead_host_type_check" CHECK ("lead"."host_type" is null or "lead"."host_type" in ('WALL_OWNER', 'DISPLAY_HOST', 'BOTH')),
	CONSTRAINT "lead_authority_check" CHECK ("lead"."authority_claim" is null or "lead"."authority_claim" in ('YES', 'NO', 'UNSURE')),
	CONSTRAINT "lead_contact_check" CHECK ("lead"."normalized_email" is not null or "lead"."phone_e164" is not null),
	CONSTRAINT "lead_phone_format_check" CHECK ("lead"."phone_e164" is null or "lead"."phone_e164" ~ '^[+][1-9][0-9]{7,14}$'),
	CONSTRAINT "lead_dates_check" CHECK (("lead"."requested_start" is null and "lead"."requested_end" is null) or ("lead"."requested_start" is not null and "lead"."requested_end" is not null and "lead"."requested_end" > "lead"."requested_start")),
	CONSTRAINT "lead_reference_format_check" CHECK ("lead"."reference" ~ '^KX-[A-Z0-9]{8}$'),
	CONSTRAINT "lead_brief_length_check" CHECK ("lead"."brief" is null or char_length("lead"."brief") <= 1500),
	CONSTRAINT "lead_version_check" CHECK ("lead"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "lead_note" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid NOT NULL,
	"author_staff_id" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_note_body_check" CHECK (char_length("lead_note"."body") between 1 and 4000)
);
--> statement-breakpoint
CREATE TABLE "audit_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"action" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"request_id" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_event_actor_type_check" CHECK ("audit_event"."actor_type" in ('USER', 'SYSTEM')),
	CONSTRAINT "audit_event_actor_id_check" CHECK ("audit_event"."actor_type" = 'SYSTEM' or "audit_event"."actor_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "idempotency" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"payload_hash" text NOT NULL,
	"response_code" integer,
	"response_json" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_response_code_check" CHECK ("idempotency"."response_code" is null or "idempotency"."response_code" between 100 and 599)
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_key" text NOT NULL,
	"kind" text NOT NULL,
	"resource_id" text NOT NULL,
	"recipient_type" text NOT NULL,
	"state" text DEFAULT 'PENDING' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_until" timestamp with time zone,
	"provider_message_id" text,
	"last_error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbox_state_check" CHECK ("outbox"."state" in ('PENDING', 'PROCESSING', 'SENT', 'FAILED')),
	CONSTRAINT "outbox_attempt_count_check" CHECK ("outbox"."attempt_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "rate_limit_window" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key_hmac" text NOT NULL,
	"purpose" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rate_limit_count_check" CHECK ("rate_limit_window"."count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "placement" ADD CONSTRAINT "placement_site_id_site_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."site"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "public_settings" ADD CONSTRAINT "public_settings_updated_by_staff_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."staff"("user_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "readiness_record" ADD CONSTRAINT "readiness_record_site_id_site_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."site"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "readiness_record" ADD CONSTRAINT "readiness_record_placement_id_placement_id_fk" FOREIGN KEY ("placement_id") REFERENCES "public"."placement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "readiness_record" ADD CONSTRAINT "readiness_record_verified_by_staff_user_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_placement_id_placement_id_fk" FOREIGN KEY ("placement_id") REFERENCES "public"."placement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_assigned_staff_id_staff_user_id_fk" FOREIGN KEY ("assigned_staff_id") REFERENCES "public"."staff"("user_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_note" ADD CONSTRAINT "lead_note_lead_id_lead_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."lead"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_note" ADD CONSTRAINT "lead_note_author_staff_id_staff_user_id_fk" FOREIGN KEY ("author_staff_id") REFERENCES "public"."staff"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "placement_public_slug_key" ON "placement" USING btree ("public_slug");--> statement-breakpoint
CREATE INDEX "placement_site_idx" ON "placement" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX "placement_state_idx" ON "placement" USING btree ("state","format");--> statement-breakpoint
CREATE INDEX "readiness_site_idx" ON "readiness_record" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX "readiness_placement_idx" ON "readiness_record" USING btree ("placement_id");--> statement-breakpoint
CREATE INDEX "readiness_expiry_idx" ON "readiness_record" USING btree ("valid_until");--> statement-breakpoint
CREATE UNIQUE INDEX "readiness_current_key" ON "readiness_record" USING btree ("site_id",coalesce("placement_id", '00000000-0000-0000-0000-000000000000'::uuid),"requirement_type") WHERE "readiness_record"."status" in ('PENDING', 'VERIFIED', 'NOT_REQUIRED');--> statement-breakpoint
CREATE UNIQUE INDEX "site_slug_key" ON "site" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "site_state_idx" ON "site" USING btree ("state");--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "lead_reference_key" ON "lead" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "lead_inbox_idx" ON "lead" USING btree ("state","type","created_at");--> statement-breakpoint
CREATE INDEX "lead_normalized_email_idx" ON "lead" USING btree ("normalized_email");--> statement-breakpoint
CREATE INDEX "lead_assigned_staff_idx" ON "lead" USING btree ("assigned_staff_id");--> statement-breakpoint
CREATE INDEX "lead_placement_idx" ON "lead" USING btree ("placement_id");--> statement-breakpoint
CREATE INDEX "lead_note_lead_idx" ON "lead_note" USING btree ("lead_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_event_entity_idx" ON "audit_event" USING btree ("entity_type","entity_id","occurred_at");--> statement-breakpoint
CREATE INDEX "audit_event_occurred_idx" ON "audit_event" USING btree ("occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idempotency_scope_key_key" ON "idempotency" USING btree ("scope","key");--> statement-breakpoint
CREATE INDEX "idempotency_expires_idx" ON "idempotency" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "outbox_event_key_key" ON "outbox" USING btree ("event_key");--> statement-breakpoint
CREATE INDEX "outbox_claim_idx" ON "outbox" USING btree ("state","next_attempt_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rate_limit_window_key" ON "rate_limit_window" USING btree ("key_hmac","purpose","window_start");--> statement-breakpoint
CREATE INDEX "rate_limit_expires_idx" ON "rate_limit_window" USING btree ("expires_at");