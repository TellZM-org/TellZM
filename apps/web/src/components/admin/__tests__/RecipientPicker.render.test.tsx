/**
 * Render smoke test for RecipientPicker: it mounts when a QueryClientProvider stands above it, as in the
 * administration's layout. What it shows once open is not covered here: Radix renders no portal on the server.
 *
 *   npx tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/src/components/admin/__tests__/RecipientPicker.render.test.tsx
 */
import test from "node:test";
import assert from "node:assert/strict";
import { renderToString } from "react-dom/server";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RecipientPicker } from "../RecipientPicker.js";

test("RecipientPicker mounts without an ambient QueryClientProvider, given one explicitly", () => {
  // Production supplies this provider via ArchiveUserDialog (see that
  // component's own comment); this test supplies its own to mount
  // RecipientPicker in isolation, which is the point of divergence from
  // production noted above.
  const queryClient = new QueryClient();

  assert.doesNotThrow(() => {
    renderToString(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(RecipientPicker, {
          departingUserId: "user-1",
          departingUserName: "Sara Ahmed",
          value: "",
          onChange: () => {},
          label: "Recipient",
        }),
      ),
    );
  });
});
