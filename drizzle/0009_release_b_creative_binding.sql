ALTER TABLE "file_asset" ADD COLUMN "booking_id" uuid;--> statement-breakpoint
ALTER TABLE "file_asset" ADD COLUMN "booking_line_id" uuid;--> statement-breakpoint
ALTER TABLE "file_asset" ADD CONSTRAINT "file_asset_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_asset" ADD CONSTRAINT "file_asset_booking_line_id_booking_line_id_fk" FOREIGN KEY ("booking_line_id") REFERENCES "public"."booking_line"("id") ON DELETE restrict ON UPDATE no action;