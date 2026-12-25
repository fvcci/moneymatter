<template>
  <ResponsiveTooltip :content="label" content-class-name="max-w-64 max-h-60 overflow-auto wrap-anywhere">
    <button
      type="button"
      class="bg-warning-text/15 text-warning-text inline-flex min-w-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold"
      :data-testid="testId"
      :aria-label="label"
    >
      <CircleOffIcon class="size-3 shrink-0" />
      <span class="max-w-24 truncate">{{
        categoryIds.length === 1 && names.length ? names[0] : categoryIds.length
      }}</span>
    </button>
  </ResponsiveTooltip>
</template>

<script lang="ts" setup>
import ResponsiveTooltip from '@/components/common/responsive-tooltip.vue';
import { useCategoriesStore } from '@/stores';
import { CircleOffIcon } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps<{
  categoryIds: string[];
  testId: string;
}>();
const { t } = useI18n();
const categories = useCategoriesStore();
const names = computed(() => props.categoryIds.map((id) => categories.categoriesMap[id]?.name).filter(Boolean));
const label = computed(() =>
  [t('dialogs.categoryExclusions.badgeTooltip', props.categoryIds.length), ...names.value].join(' · '),
);
</script>
