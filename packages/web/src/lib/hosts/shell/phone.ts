import type { Host } from '..';
import { setPhoneGave } from '@/lib/phone-setup';
import { appBridge } from './bridge';

/** Fork: the page the TV app serves a phone, in the app's `PhoneSetup`. */
export const phoneSetup: NonNullable<Host['phoneSetup']> = {
  tell: (state) => appBridge()?.send({ type: 'phone-setup', ...state }),
  listen: ({ url, server }) =>
    appBridge()!.subscribe((m) => {
      if (m.type === 'phone-setup') url(m.url);
      else if (m.type === 'phone-server') server?.(m.url);
    }),
  stop: () => {
    setPhoneGave(null);
    appBridge()?.send({ type: 'phone-setup-stop' });
  },
};
