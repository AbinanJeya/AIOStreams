import { t } from '@lingui/core/macro';
import { settings, type UpdateChannelSetting } from '@/lib/settings';
import { currentHost, type AppUpdates, type UpdateState } from '..';
import { appBridge, bridgeStore } from './bridge';

const status = bridgeStore('update-state');

function check(channel: UpdateChannelSetting): void {
  appBridge()?.send({
    type: 'update-check',
    channel: channel === 'installed' ? null : channel,
    automatic: settings.app.autoUpdate.read(),
  });
}

export const shellUpdates = (installs: boolean): AppUpdates => ({
  installs,
  check,
  apply: () => appBridge()?.send({ type: 'update-apply' }),
  useStatus: status.use,
});

/** Fork: the PC app's, which can also become the official app. */
export const desktopUpdates: AppUpdates = {
  ...shellUpdates(false),
  switchTo(channel) {
    // The official app then follows the same channel. This one never reads it.
    settings.app.updateChannel.write(channel);
    appBridge()?.send({ type: 'update-switch', channel });
  },
};

/** Fork: whether a downloaded update installs without being asked to. */
export const installsAlone = (
  update: UpdateState,
  { installs }: AppUpdates
): boolean => (installs ? !!update.automatic : settings.app.autoUpdate.read());

export const applyLabel = ({ installs }: AppUpdates) =>
  installs ? t`Install` : t`Restart now`;

export function updateStatus(
  update: UpdateState | null,
  updates: AppUpdates
): string {
  const { installs } = updates;
  switch (update?.state) {
    case undefined:
      return t`Not checked yet.`;
    case 'off':
      return t`This copy does not update itself.`;
    case 'checking':
      return t`Checking…`;
    case 'downloading': {
      const version = update.version ?? '';
      return t`Downloading version ${version}…`;
    }
    case 'ready': {
      const version = update.version ?? '';
      if (!installsAlone(update, updates))
        return t`Version ${version} is ready to install.`;
      return installs
        ? // eslint-disable-next-line lingui/no-unlocalized-strings -- fork only
          `Version ${version} installs ${currentHost().tv ? 'when' : 'soon after'} you leave the app.`
        : t`Version ${version} installs on the next start.`;
    }
    case 'current':
      return t`Up to date.`;
    case 'error': {
      const error = update.error ?? '';
      return t`Could not check: ${error}`;
    }
  }
}
