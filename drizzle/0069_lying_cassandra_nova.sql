ALTER TABLE "operators" ADD COLUMN "two_factor_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "operators" ADD COLUMN "totp_secret" text;--> statement-breakpoint
ALTER TABLE "operators" ADD COLUMN "totp_secret_iv" text;--> statement-breakpoint
ALTER TABLE "operators" ADD COLUMN "totp_secret_tag" text;--> statement-breakpoint
ALTER TABLE "operators" ADD COLUMN "recovery_codes" jsonb;--> statement-breakpoint
ALTER TABLE "operators" ADD COLUMN "two_factor_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "operators" ADD COLUMN "credential_version" integer DEFAULT 0 NOT NULL;