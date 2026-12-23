ALTER TABLE "new_arrival_campaigns"
  ALTER COLUMN "custom_title" TYPE jsonb
  USING CASE
    WHEN "custom_title" IS NULL OR btrim("custom_title") = '' THEN NULL
    ELSE jsonb_build_object(
      CASE WHEN "custom_title" ~ '[一-龥]' THEN 'zh-CN' ELSE 'en-US' END,
      btrim("custom_title")
    )
  END;--> statement-breakpoint
ALTER TABLE "new_arrival_campaigns"
  ALTER COLUMN "custom_body" TYPE jsonb
  USING CASE
    WHEN "custom_body" IS NULL OR btrim("custom_body") = '' THEN NULL
    ELSE jsonb_build_object(
      CASE WHEN "custom_body" ~ '[一-龥]' THEN 'zh-CN' ELSE 'en-US' END,
      btrim("custom_body")
    )
  END;
