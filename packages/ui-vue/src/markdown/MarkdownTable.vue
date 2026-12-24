<script setup lang="ts">
import { ref } from "vue";

import type { MarkdownBlock, UiStrings } from "@fadenstack/ui";
import CloseNote from "../CloseNote.vue";
import Icon from "../Icon.vue";
import CopyButton from "./CopyButton.vue";
import Inlines from "./Inlines.js";

type TableBlock = Extract<MarkdownBlock, { kind: "table" }>;

/** A table of an answer, with a copy button (tab-separated and as HTML) when the part can copy. */
const props = defineProps<{
  block: TableBlock;
  strings: UiStrings;
  copy?: ((table: TableBlock) => void) | undefined;
  /** Saves the table as a CSV file (`"refused"` when its signed record could not be made); without it there is no download button. */
  download?: ((table: TableBlock) => unknown) | undefined;
}>();
const align = (i: number) => (props.block.align[i] ? { textAlign: props.block.align[i]! } : undefined);
const copyThis = () => props.copy?.(props.block);
// A download refused for want of its signed record says why (nothing was saved); one saved without the mark, because the server adds none
// or the own AI's device could not sign it, shows its note. Such a sentence stays until the person closes it or downloads again; a download
// that ends after a later one started shows nothing.
const outcome = ref<"refused" | "unmarked" | "unsigned" | undefined>();
const downloadButton = ref<HTMLButtonElement | null>(null);
let latest = 0;
const downloadThis = () => {
  const run = ++latest;
  void Promise.resolve(props.download?.(props.block)).then((result) => {
    if (run !== latest) return;
    outcome.value = result === "refused" || result === "unmarked" || result === "unsigned" ? result : undefined;
  }, () => undefined);
};
const closeOutcome = () => {
  outcome.value = undefined;
  downloadButton.value?.focus();
};
</script>

<template>
  <div class="fdn-md-table">
    <div class="fdn-md-table-scroll">
      <table dir="auto">
        <thead>
          <tr>
            <th v-for="(cell, i) in block.header" :key="i" :style="align(i)"><Inlines :inlines="cell" :strings="strings" /></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, r) in block.rows" :key="r">
            <td v-for="(cell, i) in row" :key="i" :style="align(i)"><Inlines :inlines="cell" :strings="strings" /></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="copy || download" class="fdn-md-table-bar">
      <CopyButton v-if="copy" :label="strings.copyTable" :strings="strings" :copy="copyThis" />
      <button v-if="download" ref="downloadButton" type="button" class="fdn-icon-button fdn-small" :aria-label="strings.downloadCsv" :title="strings.downloadCsv" @click="downloadThis">
        <Icon name="download" :size="14" />
      </button>
      <span v-if="outcome === 'refused'" class="fdn-copy-status fdn-refused" role="alert">{{ strings.downloadRefused }}</span>
      <span v-else-if="outcome === 'unmarked'" class="fdn-copy-status" role="status">{{ strings.unmarkedNote }}</span>
      <span v-else-if="outcome === 'unsigned'" class="fdn-copy-status" role="status">{{ strings.csvUnsignedNote }}</span>
      <CloseNote v-if="outcome !== undefined" :strings="strings" @close="closeOutcome" />
    </div>
  </div>
</template>
