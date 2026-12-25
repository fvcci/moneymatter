import { type SpikeDetectionOptions, type SpikePoint, detectSpikes } from '@bt/shared/dashboard/spike-detection';
import { type ComputedRef, computed } from 'vue';

export * from '@bt/shared/dashboard/spike-detection';

export function useSpikeDetection({
  chartData,
  baseline,
  options,
}: {
  chartData: ComputedRef<{ date: number; value: number }[]>;
  /** Value right before the first point, so the first point can be a spike too. */
  baseline?: ComputedRef<number | null>;
  options?: ComputedRef<SpikeDetectionOptions>;
}): {
  spikePoints: ComputedRef<SpikePoint[]>;
} {
  const spikePoints = computed(() =>
    detectSpikes({
      data: chartData.value,
      baselineValue: baseline?.value,
      opts: options?.value,
    }),
  );
  return { spikePoints };
}
