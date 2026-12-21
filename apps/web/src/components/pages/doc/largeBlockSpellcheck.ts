/**
 * The browser's spelling check is switched off on a page that holds a very large block (spec 079 T084, fourth
 * round).
 *
 * A browser checks the spelling of editable text again after each change and marks what it finds; when the tab is
 * idle it also goes over the rest of the editable text. In Chromium both cost far more than the text is long once
 * one paragraph is very large:
 * - a paste into one paragraph of 170, 340, 510 and 675 thousand characters held the tab for 0.1, 0.5, 1.6 and
 *   4.0 s (`SpellChecker::markAndReplaceFor`), and for another 18 s once the tab was idle;
 * - with a paragraph of 1.1 million characters on the page, a paste into any other paragraph held the tab for
 *   about 80 s, also when the large paragraph alone had its check switched off: the pass that follows a change
 *   still walks through it.
 * With the check off for the whole editor the same changes take 0.1 to 0.3 s and nothing follows. This is the
 * stall the UAT walk saw on pages holding a block of about 1 MB.
 *
 * So while any block of text is over `LARGE_BLOCK_CHARS`, the editor's element carries `spellcheck="false"`: no
 * spelling marks on that page. Pages without such a block are checked as before; an ordinary paragraph is far
 * below the limit (50,000 characters is some 8,000 words in one block). What is measured is one block of text (a
 * paragraph, a heading, a cell's or a list item's paragraph), which is what the browser checks at a time: a long
 * table or list of ordinary cells and items leaves the page's spelling on (review round 1, M1).
 */
import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";

/** The size of one block of text, in the editor's count (a character is one), over which the page's spelling is not checked. */
export const LARGE_BLOCK_CHARS = 50_000;

/**
 * Whether `node` is, or holds, a block of text over the limit. A node knows its size, so only a node that is itself
 * over the limit is looked into: a page of ordinary blocks costs one look at each top-level block.
 */
function holdsLargeText(node: PMNode): boolean {
  if (node.content.size <= LARGE_BLOCK_CHARS) return false;
  if (node.isTextblock) return true;
  for (let i = 0; i < node.childCount; i++) if (holdsLargeText(node.child(i))) return true;
  return false;
}

const NO_SPELLCHECK = { spellcheck: "false" };
const AS_IT_IS: Record<string, string> = {};

export const largeBlockSpellcheck = Extension.create({
  name: "pageDocLargeBlockSpellcheck",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("pageDocLargeBlockSpellcheck"),
        props: {
          attributes(state) {
            return holdsLargeText(state.doc) ? NO_SPELLCHECK : AS_IT_IS;
          },
        },
      }),
    ];
  },
});
