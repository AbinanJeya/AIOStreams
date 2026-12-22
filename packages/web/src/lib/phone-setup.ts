/** Fork: what a phone that scanned the TV's code is told, by the page the TV app serves it. */
export interface PhoneState {
  server?: string;
  /** The Quick Connect code to approve. */
  code?: string;
  problem?: 'unreachable' | 'no-quick-connect';
}

let sent: string | null = null;

/** Whether a phone gave this server, so signing in to it goes on there. */
export const phoneGave = (base: string): boolean => sent === base;

export function setPhoneGave(base: string | null): void {
  sent = base;
}
