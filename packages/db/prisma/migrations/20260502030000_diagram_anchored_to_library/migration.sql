-- Promote any existing page-anchored diagrams to the workspace library and
-- convert their inline `diagram` page blocks into `diagram_embed` blocks.
-- After this migration, no kind='diagram' Whiteboard row should have a
-- homePageId / homeBlockId set; the page still references the diagram via
-- the (now embed) block whose props.whiteboardId is unchanged.

-- Step 1: convert inline 'diagram' page blocks to 'diagram_embed' blocks
-- (the props.whiteboardId remains the same, so the embed renders the same
-- diagram view-only).
UPDATE "PageBlock"
SET type = 'diagram_embed'
WHERE type = 'diagram';

-- Step 2: detach the diagrams from their home page so they live in the library.
UPDATE "Whiteboard"
SET "homePageId" = NULL,
    "homeBlockId" = NULL
WHERE kind = 'diagram'
  AND "homePageId" IS NOT NULL;
