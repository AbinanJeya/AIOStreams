/* eslint-disable lingui/no-unlocalized-strings -- fork only: a text without a translation shows as its id */
import React from 'react';
import { Button } from '@aiostreams/ui/button';
import { Select } from '@aiostreams/ui/select';
import { Switch } from '@aiostreams/ui/switch';
import { TextInput } from '@aiostreams/ui/text-input';
import { useUpscalerOptions } from '@/lib/hosts/shell/upscalers';
import {
  findPcs,
  forgetPc,
  forgetTvs,
  keepTvVideosOn,
  pairPc,
  upscaleForTvs,
  usePcUpscaling,
  useTvUpscaling,
} from '@/lib/hosts/shell/pc-upscaling';
import { SettingsCard, SettingsRow } from './settings-card';

const PROBLEMS = {
  none: 'No computer answered. Check that its setting is on and that it is on the same network, or enter its address below.',
  code: 'That code is wrong or has run out. Enter the one the computer shows now.',
  unreachable:
    "That computer can't be reached. If Windows asked about AIOAbzamer on your network, choose Allow.",
};

/** On a TV: pairs it with a computer that upscales for it. */
export function PcUpscalingCard() {
  const state = usePcUpscaling();
  const [address, setAddress] = React.useState('');
  const [code, setCode] = React.useState('');
  if (!state) return null;
  const { name, busy, error, found } = state;
  if (name)
    return (
      <SettingsCard name="pc-upscaling" title="Upscaling by a computer">
        <SettingsRow
          label={`Paired with ${name}`}
          help="Video up to 1080p starts as it is, and changes to the computer's larger picture once that is ready, with no break in the sound. It starts on a title when you open its page, and on the next episode while you watch. The computer uses the best upscaler it can keep up with. The Upscaler button in the player picks another, or none. The computer has to be on. Without it, everything plays as it is."
        >
          <Button intent="gray-outline" onClick={forgetPc}>
            Unpair
          </Button>
        </SettingsRow>
      </SettingsCard>
    );
  return (
    <SettingsCard name="pc-upscaling" title="Upscaling by a computer">
      <SettingsRow
        label="Find a computer"
        help="A computer on your network with AIOAbzamer can upscale video for this TV. On the computer, open Settings, Player and turn on Upscale for my TV."
      >
        <Button intent="gray-outline" loading={busy} onClick={findPcs}>
          Search
        </Button>
      </SettingsRow>
      {found.map((pc) => (
        <SettingsRow key={pc.address} label={pc.name} help={pc.address}>
          <Button
            intent={address === pc.address ? 'primary' : 'gray-outline'}
            onClick={() => setAddress(pc.address)}
          >
            {address === pc.address ? 'Chosen' : 'Choose'}
          </Button>
        </SettingsRow>
      ))}
      <TextInput
        label="Computer's address"
        value={address}
        onValueChange={setAddress}
        placeholder="192.168.1.20"
        inputMode="decimal"
      />
      <TextInput
        label="Code shown on the computer"
        value={code}
        onValueChange={setCode}
        inputMode="numeric"
        maxLength={6}
      />
      {error && !busy && (
        <p role="alert" className="text-sm text-[--red]">
          {PROBLEMS[error]}
        </p>
      )}
      {/* Never disabled for empty fields, as a remote would skip past it. */}
      <Button disabled={busy} onClick={() => pairPc(address, code.trim())}>
        Pair
      </Button>
    </SettingsCard>
  );
}

/** On a computer with mpv.conf's AI upscalers: lets TVs use them. */
export function TvUpscalingCard() {
  const state = useTvUpscaling(!!useUpscalerOptions());
  if (!state) return null;
  const { enabled, code, address, tvs, drive, drives = [] } = state;
  return (
    <SettingsCard name="tv-upscaling" title="Upscaling for a TV">
      <Switch
        side="right"
        label="Upscale for my TV"
        help="AIOAbzamer on a TV on the same network can have this computer upscale video for it. It works in the background and starts with Windows, so AIOStreams can stay closed. While nobody uses this computer, it gets its upscalers ready and times them, to use the best one it can keep up with. For anime that is the Anime upscaler above, where it is an AI one and fast enough."
        value={enabled}
        onValueChange={upscaleForTvs}
      />
      {enabled && code && (
        <SettingsRow
          label="Code for the TV"
          help={`On the TV, open Settings, Player, Upscaling by a computer.${address ? ` If it doesn't find this computer, enter ${address} there.` : ''}`}
        >
          <span className="text-2xl font-semibold tracking-widest">{code}</span>
        </SettingsRow>
      )}
      {enabled && drive && (
        <Select
          label="Keep upscaled video on"
          help="Whole episodes are made ahead, so skipping stays upscaled. They take up to 60 GB. The oldest go first, and 20 GB always stays free. A hard drive is fast enough."
          options={drives.map(([path, free]) => ({
            value: path,
            label: `${path} (${Math.round(free / 2 ** 30)} GB free)`,
          }))}
          value={drive}
          onValueChange={keepTvVideosOn}
        />
      )}
      {enabled && tvs.length > 0 && (
        <SettingsRow label="Paired TVs" help={tvs.join(', ')}>
          <Button intent="gray-outline" onClick={forgetTvs}>
            Unpair all
          </Button>
        </SettingsRow>
      )}
    </SettingsCard>
  );
}
