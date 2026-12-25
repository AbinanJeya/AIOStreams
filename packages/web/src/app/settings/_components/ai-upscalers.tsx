/* eslint-disable lingui/no-unlocalized-strings -- fork only: a text without a translation shows as its id */
import { Button } from '@aiostreams/ui/button';
import {
  fetchAiUpscalers,
  useAiUpscalers,
} from '@/lib/hosts/shell/ai-upscalers';
import { SettingsCard, SettingsRow } from './settings-card';

type State = NonNullable<ReturnType<typeof useAiUpscalers>>['state'];

const gb = (bytes: number) => (bytes / 1e9).toFixed(1);

/** What shows, what it means, and what the button does. */
const STATES: Record<
  Exclude<State, 'own' | 'ready'>,
  { label: string; help: string; button?: 'Start' | 'Stop' | 'Try Again' }
> = {
  unsupported: {
    label: 'Not on This PC',
    help: "The AI upscalers need an NVIDIA RTX graphics card, which this PC doesn't have. Any upscaling it can do is under Video above.",
  },
  driver: {
    label: 'Update Your NVIDIA Driver',
    help: 'The AI upscalers need NVIDIA driver 580 or later. Update it in the NVIDIA app, then open AIOAbzamer again.',
  },
  off: {
    label: 'Not Downloaded',
    help: 'Models that redraw anime and older movies in more detail as you watch. A 1.9 GB download, made once.',
    button: 'Start',
  },
  downloading: {
    label: 'Downloading',
    help: 'They turn on by themselves once they are ready. You can use the app meanwhile. The download waits while you watch something, and goes on where it was if you close the app.',
    button: 'Stop',
  },
  paused: {
    label: 'Waiting for Your Video to End',
    help: 'The download goes on by itself, so it takes nothing from what you watch.',
    button: 'Stop',
  },
  installing: {
    label: 'Setting Up',
    help: 'The download is done. This takes a minute or two.',
  },
  building: {
    label: 'Getting Ready',
    help: 'Builds the upscalers for your graphics card and the usual picture sizes, once. Leave the app open with nothing playing, for about half an hour or longer. HD anime comes first. A video whose size is not built yet starts without upscaling, which turns on by itself after a few minutes.',
  },
  offline: {
    label: 'Waiting for a Connection',
    help: "The download can't reach the internet right now. It keeps trying by itself.",
    button: 'Stop',
  },
  metered: {
    label: 'Waiting for Your OK',
    help: 'Windows says this connection has a data limit, and the AI upscalers are a 1.9 GB download.',
    button: 'Start',
  },
  'no-space': {
    label: 'Not Enough Space',
    help: 'Setting them up needs about 9 GB free on the drive AIOAbzamer is on. They keep about 3 GB of it.',
    button: 'Try Again',
  },
  failed: {
    label: 'Something Went Wrong',
    help: "The AI upscalers couldn't be set up. The app's log says why.",
    button: 'Try Again',
  },
};

/** On a Windows computer without upscalers of its own in mpv.conf: how far the app's are. */
export function AiUpscalersCard() {
  const now = useAiUpscalers();
  if (!now || now.state === 'own') return null;
  const { state, done, total } = now;
  if (state === 'ready')
    return (
      <SettingsCard name="ai-upscalers" title="AI Upscalers">
        <SettingsRow
          label="Ready"
          help="Automatic uses them for anime and for older movies. The Upscaler button in the player picks one for a video."
        >
          {null}
        </SettingsRow>
      </SettingsCard>
    );
  const { label, help, button } = STATES[state];
  const part = total > 0 && done > 0 ? Math.min(done / total, 1) : 0;
  const building = state === 'building';
  const counts = building ? total > 0 : part > 0 && state !== 'installing';
  const amount = building
    ? `${done} of ${total}`
    : `${gb(done)} of ${gb(total)} GB`;
  return (
    <SettingsCard name="ai-upscalers" title="AI Upscalers">
      <SettingsRow label={counts ? `${label}: ${amount}` : label} help={help}>
        {button && (
          <Button
            intent={button === 'Stop' ? 'gray-outline' : 'primary'}
            className="w-full rounded-full sm:w-auto"
            onClick={() => fetchAiUpscalers(button !== 'Stop')}
          >
            {button}
          </Button>
        )}
      </SettingsRow>
      {counts && (
        <div
          role="progressbar"
          aria-label="AI Upscalers"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(part * 100)}
          className="h-1.5 overflow-hidden rounded-full bg-[--subtle]"
        >
          <div
            className="h-full rounded-full bg-brand-500 transition-[width] duration-500"
            style={{ width: `${part * 100}%` }}
          />
        </div>
      )}
    </SettingsCard>
  );
}
