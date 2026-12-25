import { useUserStore } from '@/stores';
import type { UserInfoResponse } from '@bt/shared/types';
import { createTestingPinia } from '@pinia/testing';
import { USER } from '@tests/mocks';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { createI18n } from 'vue-i18n';

import UserMenu from './user-menu.vue';

vi.mock('@/composable/actions/logout', () => ({ useLogout: () => vi.fn() }));
vi.mock('@/composable/use-available-update', async () => {
  const { ref } = await import('vue');
  return { useAvailableUpdate: () => ref(null) };
});

const i18n = createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false });

const buildUser = (overrides: Partial<Record<'firstName' | 'username' | 'email', string | null>> = {}) =>
  ({
    ...USER,
    firstName: 'Robin',
    username: 'sample-handle',
    email: 'login@example.com',
    ...overrides,
  }) as UserInfoResponse;

const mountMenu = ({ user, compact }: { user: UserInfoResponse | null; compact: boolean }) => {
  const wrapper = mount(UserMenu, {
    props: { compact },
    global: { plugins: [createTestingPinia({ createSpy: vi.fn, initialState: { user: { user } } }), i18n] },
  });
  const trigger = wrapper.get('button');

  return {
    initial: () => trigger.get('div').text(),
    label: () => trigger.find('div + span').text(),
    hasLabel: () => trigger.find('div + span').exists(),
    ariaLabel: () => trigger.attributes('aria-label'),
  };
};

describe('UserMenu account label', () => {
  it.each([
    { name: 'first name', user: buildUser(), label: 'Robin', initial: 'R' },
    { name: 'trimmed first name', user: buildUser({ firstName: '  Robin ' }), label: 'Robin', initial: 'R' },
    {
      name: 'username without a first name',
      user: buildUser({ firstName: null }),
      label: 'sample-handle',
      initial: 'S',
    },
    {
      name: 'trimmed username after a blank first name',
      user: buildUser({ firstName: '   ', username: ' sample-handle ' }),
      label: 'sample-handle',
      initial: 'S',
    },
    {
      name: 'email after a blank first name and username',
      user: buildUser({ firstName: '', username: '  ' }),
      label: 'login@example.com',
      initial: 'L',
    },
    { name: 'whole first character', user: buildUser({ firstName: '🇨🇦 Robin' }), label: '🇨🇦 Robin', initial: '🇨🇦' },
  ])('shows the $name in both modes', ({ user, label, initial }) => {
    const expanded = mountMenu({ user, compact: false });
    expect(expanded.label()).toBe(label);
    expect(expanded.initial()).toBe(initial);
    expect(expanded.ariaLabel()).toBeUndefined();

    const compact = mountMenu({ user, compact: true });
    expect(compact.ariaLabel()).toBe(label);
    expect(compact.initial()).toBe(initial);
    expect(compact.hasLabel()).toBe(false);
  });

  it.each([
    { name: 'the profile is missing', user: null },
    { name: 'no field has a value', user: buildUser({ firstName: null, username: '', email: null }) },
  ])('keeps the generic fallback when $name', ({ user }) => {
    const expanded = mountMenu({ user, compact: false });
    expect(expanded.label()).toBe('User');
    expect(expanded.initial()).toBe('?');

    const compact = mountMenu({ user, compact: true });
    expect(compact.ariaLabel()).toBeUndefined();
    expect(compact.initial()).toBe('?');
  });

  it.each([{ compact: false }, { compact: true }])(
    'follows profile changes (compact: $compact)',
    async ({ compact }) => {
      const menu = mountMenu({ user: null, compact });

      useUserStore().user = buildUser();
      await nextTick();

      expect(menu.initial()).toBe('R');
      expect(compact ? menu.ariaLabel() : menu.label()).toBe('Robin');
    },
  );
});
