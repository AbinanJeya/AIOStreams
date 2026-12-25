// Fork only: the AI upscalers the desktop app fetches for a computer that has none.
import React from 'react';
import { appBridge, bridgeStore } from './bridge';

let created: ReturnType<typeof bridgeStore<'ai-upscalers'>> | undefined;

/** Made on first use, once the app's bridge is there; it asks for the first answer. */
function store() {
  if (!created) {
    created = bridgeStore('ai-upscalers');
    if (appBridge()?.platform === 'windows')
      appBridge()?.send({ type: 'ai-upscalers' });
  }
  return created;
}

/** Null until the app answers, and everywhere but on Windows. */
export const useAiUpscalers = () => store().use();

export const fetchAiUpscalers = (on: boolean) =>
  appBridge()?.send({ type: 'ai-upscalers', on });

/** Calls `say` once they are ready, wherever the user then is. */
export function useAiUpscalersReady(say: () => void): void {
  const state = store().use()?.state;
  const before = React.useRef(state);
  React.useEffect(() => {
    if (state === 'ready' && before.current === 'installing') say();
    before.current = state;
  }, [state, say]);
}
