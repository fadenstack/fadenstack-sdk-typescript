<script setup lang="ts">
import type { CitationsPart, UiStrings } from "@fadenstack/ui";

import { useViewModel } from "../composables.js";
import Icon from "../Icon.vue";
import SourceLine from "./SourceLine.vue";

/**
 * The sources. With an address, a card: "Sources · 3 sites", each row with its number, title and site; a row with an address is a
 * link that opens as a link in an answer does. Without any address it is "Used 3 references", a plain fold.
 */
const props = defineProps<{ part: CitationsPart; strings?: UiStrings }>();
const part = useViewModel(() => props.part);
</script>

<template>
  <div :class="part.hasSites ? 'fdn-collapsible fdn-sources' : 'fdn-collapsible'">
    <button type="button" class="fdn-collapsible-head" :aria-expanded="part.isExpanded" @click="part.toggle()">
      <Icon name="book" :size="14" />
      <span>{{ part.title }}</span>
      <span :class="part.isExpanded ? 'fdn-chevron fdn-open' : 'fdn-chevron'"><Icon name="chevron" :size="14" /></span>
    </button>
    <ol v-if="part.isExpanded && part.hasSites" class="fdn-source-rows">
      <li v-for="row in part.rows" :key="row.number"><SourceLine :row="row" /></li>
    </ol>
    <ol v-else-if="part.isExpanded" class="fdn-citations">
      <li v-for="row in part.rows" :key="row.number" dir="auto">{{ row.title }}<span v-if="row.detail" class="fdn-muted"> · {{ row.detail }}</span></li>
    </ol>
  </div>
</template>
