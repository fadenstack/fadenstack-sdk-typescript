<script setup lang="ts">
import type { SourceRow } from "@fadenstack/ui";

/** A source's row in the sources card: its number, title and site. A row with an address is a link, as one in an answer is. */
defineProps<{ row: SourceRow }>();
</script>

<template>
  <component :is="row.address ? 'a' : 'div'" class="fdn-source" :href="row.address" :target="row.address ? '_blank' : undefined"
    :rel="row.address ? 'noopener noreferrer' : undefined" :title="row.address" :aria-label="row.address ? row.accessibleName : undefined">
    <span class="fdn-source-number">{{ row.number }}</span>
    <span class="fdn-source-text">
      <span dir="auto">{{ row.title }}</span>
      <span v-if="row.secondary" class="fdn-source-where" dir="auto">{{ row.secondary }}</span>
    </span>
  </component>
</template>
