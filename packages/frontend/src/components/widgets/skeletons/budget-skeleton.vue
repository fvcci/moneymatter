<template>
  <div class="flex min-h-0 flex-1 animate-pulse flex-col gap-3 overflow-hidden" aria-hidden="true">
    <div class="flex items-center gap-3">
      <div class="border-muted size-12 shrink-0 rounded-full border-[5px]" />
      <div class="grid gap-2">
        <div class="bg-muted h-7 w-28 rounded" />
        <div class="bg-muted h-4 w-32 rounded" />
        <div class="bg-muted h-3 w-24 rounded" />
      </div>
    </div>
    <div class="grid gap-2">
      <div class="bg-muted h-5 w-44 rounded" />
      <div class="bg-muted h-6 rounded max-md:h-12" />
    </div>
    <div v-for="row in ROWS" :key="row" class="flex items-center justify-between gap-3">
      <div class="bg-muted h-4 w-24 rounded" />
      <div class="bg-muted h-4 w-16 rounded" />
    </div>
  </div>
</template>

<script lang="ts" setup>
const ROWS = 4;
</script>
