import React from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { toast } from '@/lib/toast';
import { Select } from '@aiostreams/ui/select';
import { Switch } from '@/components/switch';
import { Button } from '@aiostreams/ui/button';
import {
  ConfirmationDialog,
  useConfirmationDialog,
} from '@aiostreams/ui/shared/confirmation-dialog';
import { copyToClipboard } from '@aiostreams/ui/utils/clipboard';
import {
  diagnosticsReport,
  SendReportDialog,
  withContext,
} from '@/components/send-report';
import {
  currentHost,
  type AppDiscord,
  type AppUpdates,
  type DiscordStatus,
  type Host,
} from '@/lib/hosts';
import { applyLabel, updateStatus } from '@/lib/hosts/shell/updates';
import {
  settings,
  useSetting,
  DISCORD_EVENTS,
  type DiscordEvent,
} from '@/lib/settings';
import { openLink } from '@/lib/links';
import { useServerInfo } from '@/lib/jellyfin/server-info';
import { SettingsCard, SettingsRow } from './_components/settings-card';

/** Fork: the page to get this app back from. */
const FORK_URL =
  'https://github.com/AbinanJeya/AIOStreams/releases/tag/desktop-nightly';

function ForkChannel({
  updates,
  switchTo,
}: {
  updates: AppUpdates;
  switchTo: NonNullable<AppUpdates['switchTo']>;
}) {
  const update = updates.useStatus();
  const [asked, setAsked] = React.useState<'stable' | 'nightly' | null>(null);
  const moving =
    update?.state === 'checking' || update?.state === 'downloading';
  const question = useConfirmationDialog({
    title:
      asked === 'nightly'
        ? t`Switch to the official Nightly?`
        : t`Switch to the official Stable?`,
    description: (
      <>
        <Trans>
          The app downloads the official version and restarts into it. Your
          settings and sign-in stay, but everything Abzamers Fork adds goes
          away.
        </Trans>{' '}
        <Trans>
          The official app can't switch back. To return, run the installer from
          the{' '}
          <button
            type="button"
            className="underline"
            onClick={() => openLink(FORK_URL)}
          >
            Abzamers Fork download page
          </button>
          .
        </Trans>
      </>
    ),
    actionText: t`Switch and restart`,
    onConfirm: () => asked && switchTo(asked),
  });
  return (
    <>
      <Select
        label={t`Version`}
        help={t`Stable and Nightly are the official app. Abzamers Fork is this one, with features of its own.`}
        options={[
          { value: 'stable', label: t`Stable` },
          { value: 'nightly', label: t`Nightly` },
          { value: 'fork', label: t`Abzamers Fork` },
        ]}
        value={(moving && update?.channel) || 'fork'}
        disabled={moving || update?.state === 'off'}
        onValueChange={(v) => {
          if (v === 'stable' || v === 'nightly') setAsked(v);
        }}
      />
      <ConfirmationDialog
        {...question}
        name="switch-app"
        isOpen={!!asked}
        close={() => setAsked(null)}
      />
    </>
  );
}

function UpdatesCard({ updates }: { updates: AppUpdates }) {
  const [setting, setSetting] = useSetting(settings.app.updateChannel);
  const [automatic, setAutomatic] = useSetting(settings.app.autoUpdate);
  const update = updates.useStatus();
  const channel =
    setting === 'installed' ? (update?.channel ?? 'stable') : setting;
  const busy = update?.state === 'checking' || update?.state === 'downloading';
  const button = 'w-full rounded-full sm:w-auto';
  return (
    <SettingsCard name="updates" title={t`Updates`} holds="local">
      {updates.switchTo ? (
        <ForkChannel updates={updates} switchTo={updates.switchTo} />
      ) : (
        <Select
          label={t`Channel`}
          help={t`Nightly builds come from every change, ahead of releases, and can break.`}
          options={[
            { value: 'stable', label: t`Stable` },
            { value: 'nightly', label: t`Nightly` },
          ]}
          value={channel}
          onValueChange={(v) => setSetting(v as 'stable' | 'nightly')}
        />
      )}
      {update?.state !== 'off' && (
        /* eslint-disable lingui/no-unlocalized-strings -- fork only */
        <Switch
          side="right"
          label="Install Updates Automatically"
          help={
            updates.installs
              ? 'Installs after you leave the app, never during a video or a download. Turn it off to be asked first.'
              : 'Installs the next time the app opens. Turn it off to be asked first.'
          }
          value={automatic}
          onValueChange={setAutomatic}
        />
        /* eslint-enable lingui/no-unlocalized-strings */
      )}
      <SettingsRow label={t`Status`} help={updateStatus(update, updates)}>
        {update?.state === 'ready' ? (
          <Button intent="white" className={button} onClick={updates.apply}>
            {applyLabel(updates)}
          </Button>
        ) : (
          <Button
            intent="gray-outline"
            className={button}
            loading={busy}
            disabled={update?.state === 'off'}
            onClick={() => updates.check(setting)}
          >
            <Trans>Check now</Trans>
          </Button>
        )}
      </SettingsRow>
    </SettingsCard>
  );
}

const discordLabels = (event: DiscordEvent): { label: string; help?: string } =>
  ({
    playing: {
      label: t`What's playing`,
      help: t`The title, the episode and the time left.`,
    },
    titles: {
      label: t`Title pages`,
      help: t`The movie or show whose page is open.`,
    },
    home: { label: t`Home` },
    discover: { label: t`Discover` },
    search: {
      label: t`Search`,
      help: t`That you are searching, not what for.`,
    },
    calendar: { label: t`Calendar` },
    favourites: { label: t`Favourites` },
    watchlist: { label: t`Watchlist` },
    watched: { label: t`Watched` },
    activity: { label: t`Activity` },
  })[event];

function discordStatus(status: DiscordStatus | null): string {
  switch (status?.state) {
    case undefined:
      return t`Checking…`;
    case 'connected':
      return t`Connected to Discord.`;
    case 'not-found':
      return t`Discord is not running on this computer.`;
    case 'failed': {
      const message = status.message ?? '';
      return t`Could not connect: ${message}`;
    }
    case 'refused': {
      const message = status.message ?? '';
      return t`Discord refused the status: ${message}`;
    }
  }
}

function DiscordEventSwitch({ event }: { event: DiscordEvent }) {
  const [value, setValue] = useSetting(settings.app.discord[event]);
  const { label, help } = discordLabels(event);
  return (
    <Switch
      side="right"
      label={label}
      help={help}
      value={value}
      onValueChange={setValue}
    />
  );
}

function DiscordCard({ discord }: { discord: AppDiscord }) {
  const [events] = useSetting(settings.app.discordEvents);
  const any = Object.values(events).some(Boolean);
  const status = discord.useStatus();
  React.useEffect(() => {
    if (any) discord.check();
  }, [any, discord]);
  return (
    <SettingsCard
      name="discord"
      title={t`Discord`}
      description={t`What your Discord profile shows.`}
      holds="device"
    >
      {DISCORD_EVENTS.map((event) => (
        <DiscordEventSwitch key={event} event={event} />
      ))}
      {any && (
        <SettingsRow label={t`Status`} help={discordStatus(status)}>
          <Button
            intent="gray-outline"
            className="w-full rounded-full sm:w-auto"
            onClick={discord.check}
          >
            <Trans>Check now</Trans>
          </Button>
        </SettingsRow>
      )}
    </SettingsCard>
  );
}

export function AppSettingsSection() {
  const app = currentHost().settings;
  return (
    <SettingsCard>
      <SettingsRow label={t`App settings`} help={app?.help}>
        <Button
          intent="gray-outline"
          className="w-full rounded-full sm:w-auto"
          onClick={app?.open}
        >
          <Trans>Open</Trans>
        </Button>
      </SettingsRow>
    </SettingsCard>
  );
}

export function AppSection() {
  const host = currentHost();
  const server = useServerInfo();
  return (
    <>
      {host.renderer?.choose && (
        <RendererCard
          active={host.renderer.active}
          choose={host.renderer.choose}
        />
      )}
      {host.updates && <UpdatesCard updates={host.updates} />}
      {host.discord && <DiscordCard discord={host.discord} />}
      <SettingsCard name="troubleshooting" title={t`Troubleshooting`}>
        {host.openLogs && (
          <SettingsRow
            label={t`Logs`}
            help={t`What the app did each day, kept for a week.`}
          >
            <Button
              intent="gray-outline"
              className="w-full rounded-full sm:w-auto"
              onClick={host.openLogs}
            >
              <Trans>Open folder</Trans>
            </Button>
          </SettingsRow>
        )}
        {host.diagnostics && (server.reports || !host.tv) && (
          <DiagnosticsRow diagnostics={host.diagnostics} />
        )}
      </SettingsCard>
    </>
  );
}

function DiagnosticsRow({
  diagnostics,
}: {
  diagnostics: NonNullable<Host['diagnostics']>;
}) {
  const server = useServerInfo();
  const [sending, setSending] = React.useState(false);
  // eslint-disable-next-line lingui/no-unlocalized-strings -- the report's own header
  const header = server.version && `AIOStreams ${server.version}`;
  const button = 'w-full rounded-full sm:w-auto';
  return (
    <SettingsRow
      label={t`Report a problem`}
      help={
        server.reports
          ? t`Sends this device's details and the app's recent log to the server, with a code to give whoever looks into it.`
          : t`Versions and the recent log, to paste into a bug report.`
      }
    >
      <div className="flex w-full flex-wrap gap-2 sm:w-auto">
        {server.reports && (
          <Button
            intent="gray-outline"
            className={button}
            onClick={() => setSending(true)}
          >
            <Trans>Send report</Trans>
          </Button>
        )}
        {/* Nothing to paste into on a TV. */}
        {!currentHost().tv && (
          <Button
            intent="gray-outline"
            className={button}
            onClick={() =>
              diagnostics(header)
                .then((text) =>
                  copyToClipboard(withContext(text), {
                    onSuccess: () => toast.success(t`Diagnostics copied`),
                    onError: () => toast.error(t`Could not copy them`),
                  })
                )
                .catch((e: Error) => toast.error(e.message))
            }
          >
            <Trans>Copy</Trans>
          </Button>
        )}
      </div>
      <SendReportDialog
        open={sending}
        content={() => diagnosticsReport(diagnostics, header)}
        onClose={() => setSending(false)}
      />
    </SettingsRow>
  );
}

function RendererCard({
  active,
  choose,
}: {
  active: boolean;
  choose(own: boolean): void;
}) {
  return (
    <SettingsCard name="renderer" holds="local">
      <Switch
        side="right"
        label={t`App's own renderer`}
        help={t`Draws the app with its own renderer instead of the system's web view, which makes it faster throughout. The app restarts when you change this.`}
        value={active}
        onValueChange={choose}
      />
    </SettingsCard>
  );
}
