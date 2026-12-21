-- Form-process search + assigned-to-me feed (PR-L).
-- Adds two denormalized columns on FormProcessInstance plus a GIN index for
-- the array-contains lookup. Backfill is a single SQL pass that reconstructs
-- both columns from the existing JSON blobs — idempotent (re-running produces
-- the same result).

-- AlterTable
ALTER TABLE "FormProcessInstance"
  ADD COLUMN "activeAssigneeIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "searchBlob" TEXT;

-- CreateIndex (GIN on the array, for `activeAssigneeIds: { has: userId }`)
CREATE INDEX "FormProcessInstance_activeAssigneeIds_idx"
  ON "FormProcessInstance" USING GIN ("activeAssigneeIds");

-- Backfill activeAssigneeIds from nodeStates JSON.
-- Pull every active node's assigneeId, dedupe, write the array.
UPDATE "FormProcessInstance" i
SET "activeAssigneeIds" = COALESCE(sub.ids, ARRAY[]::TEXT[])
FROM (
  SELECT
    i2.id AS instance_id,
    array_agg(DISTINCT (ns->>'assigneeId')) FILTER (
      WHERE ns->>'assigneeId' IS NOT NULL
        AND ns->>'status' = 'active'
    ) AS ids
  FROM "FormProcessInstance" i2
  CROSS JOIN LATERAL jsonb_array_elements(i2."nodeStates"::jsonb) ns
  GROUP BY i2.id
) sub
WHERE i.id = sub.instance_id;

-- Backfill searchBlob: master record name + template name (+ nameAr) +
-- assignee display names. Submission values are *not* backfilled here — that
-- requires walking nodeStates → FormSubmission JSON and is bounded enough to
-- defer to the next engine write on each instance. Search will degrade
-- gracefully (master name + template name still match) until that happens.
UPDATE "FormProcessInstance" i
SET "searchBlob" = LOWER(
  TRIM(BOTH ' | ' FROM CONCAT_WS(' | ',
    NULLIF(mr."sourceEntityName", ''),
    NULLIF(t."name", ''),
    NULLIF(t."nameAr", ''),
    (
      SELECT string_agg(u."name", ' | ')
      FROM "User" u
      WHERE u.id = ANY(i."activeAssigneeIds")
    )
  ))
)
FROM "FormProcessTemplate" t, "BaseRecord" mr
WHERE i."templateId" = t.id
  AND i."masterRecordId" = mr.id;
