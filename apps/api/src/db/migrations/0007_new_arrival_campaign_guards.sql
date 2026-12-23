CREATE INDEX IF NOT EXISTS "album_items_product_idx" ON "album_items" ("product_id");--> statement-breakpoint
DELETE FROM "push_deliveries" AS d
USING (
  SELECT "id",
         ROW_NUMBER() OVER (
           PARTITION BY "campaign_id", "subscription_id"
           ORDER BY
             CASE "status"
               WHEN 'sent' THEN 0
               WHEN 'failed' THEN 1
               ELSE 2
             END,
             "updated_at" DESC,
             "id" DESC
         ) AS rn
  FROM "push_deliveries"
  WHERE "campaign_id" IS NOT NULL
) AS ranked
WHERE d."id" = ranked."id"
  AND ranked.rn > 1;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "push_deliveries_campaign_subscription_uidx" ON "push_deliveries" ("campaign_id", "subscription_id") WHERE "campaign_id" IS NOT NULL;--> statement-breakpoint
UPDATE "products" AS p
SET "public_first_published_at" = COALESCE(p."first_published_at", now())
WHERE p."status" = 'published'
  AND p."deleted_at" IS NULL
  AND p."public_first_published_at" IS NULL
  AND EXISTS (
    SELECT 1
    FROM "album_items" AS ai
    INNER JOIN "albums" AS a ON a."id" = ai."album_id"
    WHERE ai."product_id" = p."id"
      AND a."organization_id" = p."organization_id"
      AND a."status" = 'published'
      AND a."visibility" = 'public'
      AND a."deleted_at" IS NULL
      AND (a."expires_at" IS NULL OR a."expires_at" > now())
  );
