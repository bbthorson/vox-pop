import { requireProfile } from '@/lib/auth/require-profile';
import AccountChannelSettings from '@/components/features/user/settings/AccountChannelSettings';
import { SettingsSectionShell } from '@/components/features/user/settings/primitives';
import FocusCard from '@/components/layout/FocusCard';
import { getSettingsSection } from 'shared/types/settings';

/**
 * Your PDS — prompts the creator published to their own account from other apps
 * (`specs/future/account-channel.md`).
 */
export default async function YourPdsSettingsPage() {
  await requireProfile();
  const section = getSettingsSection('prompts-from-account');

  return (
    <FocusCard size="compact">
      <SettingsSectionShell title={section.label} description={section.blurb}>
        <AccountChannelSettings />
      </SettingsSectionShell>
    </FocusCard>
  );
}
