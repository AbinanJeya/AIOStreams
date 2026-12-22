// Fork only: a computer's desktop app upscales anime for the TV app on the same network.
import React from 'react';
import { appBridge, bridgeStore } from './bridge';

let pc: ReturnType<typeof bridgeStore<'pc-upscaling'>> | undefined;
let tv: ReturnType<typeof bridgeStore<'tv-upscaling'>> | undefined;

const askPc = (fields: Record<string, unknown>) =>
  appBridge()?.send({ type: 'pc-upscaling', ...fields });

export const findPcs = () => askPc({ action: 'find' });
export const pairPc = (address: string, code: string) =>
  askPc({ action: 'pair', address, code });
export const forgetPc = () => askPc({ action: 'forget' });

/** On a TV: the computer it is paired with. Null anywhere else. */
export function usePcUpscaling() {
  const [store] = React.useState(() => (pc ??= bridgeStore('pc-upscaling')));
  const on = !!appBridge()?.tv;
  React.useEffect(() => {
    if (on) askPc({ action: 'status' });
  }, [on]);
  const state = store.use();
  return on ? state : null;
}

const askTv = (fields: Record<string, unknown> = {}) =>
  appBridge()?.send({ type: 'tv-upscaling', ...fields });

export const upscaleForTvs = (enabled: boolean) => askTv({ enabled });
export const forgetTvs = () => askTv({ forget: true });

/** How often the page asks again, for a TV that paired and a code that ran out. */
const REFRESH_MS = 3000;

/** On a computer that can: whether it upscales for TVs. Null anywhere else. */
export function useTvUpscaling(offered: boolean) {
  const [store] = React.useState(() => (tv ??= bridgeStore('tv-upscaling')));
  React.useEffect(() => {
    if (!offered) return;
    askTv();
    const timer = setInterval(askTv, REFRESH_MS);
    return () => clearInterval(timer);
  }, [offered]);
  const state = store.use();
  return offered ? state : null;
}
