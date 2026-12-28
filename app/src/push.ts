import { backend, DEMO } from './data/index.ts';
import { UserError } from './data/types.ts';

export type PushState = 'on' | 'off' | 'blocked' | 'needs-install' | 'unsupported';

const vapidKey = import.meta.env.VITE_VAPID_PUBLIC_KEY;
let demoOn = false;

// iPads say they are Macs, but Macs have no touch screen.
const isApplePhone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || ('standalone' in navigator && navigator.standalone === true);

const keyBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

function save(subscription: PushSubscription) {
  return backend!.savePush({ endpoint: subscription.endpoint, keys: subscription.toJSON().keys ?? {} });
}

function usable(): PushState | null {
  if (isApplePhone() && !isInstalled()) return 'needs-install';
  if (DEMO) return null;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window) || !vapidKey) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return null;
}

/** Also saves the address again, because the laptop deletes addresses that stop working. */
export async function pushState(): Promise<PushState> {
  const stuck = usable();
  if (stuck) return stuck;
  if (DEMO) return demoOn ? 'on' : 'off';
  const subscription = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  if (!subscription || Notification.permission !== 'granted') return 'off';
  await save(subscription);
  return 'on';
}

/** Must be called straight from a tap, or iPhones refuse. */
export async function turnOnPush(): Promise<PushState> {
  if (DEMO) { demoOn = true; return pushState(); }
  if (await Notification.requestPermission() !== 'granted') return usable() ?? 'off';
  let subscription: PushSubscription;
  try {
    const { pushManager } = await navigator.serviceWorker.ready;
    // One made with an older key would make subscribe() fail.
    await (await pushManager.getSubscription())?.unsubscribe();
    subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(vapidKey!) });
  } catch (error) {
    console.error(error);
    throw new UserError("This phone couldn't turn on notifications. Try again.");
  }
  try {
    await save(subscription);
  } catch (error) {
    await subscription.unsubscribe();
    throw error;
  }
  return 'on';
}

export async function turnOffPush(): Promise<PushState> {
  if (DEMO) { demoOn = false; return pushState(); }
  const subscription = await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription();
  if (subscription) {
    // Once unsubscribed nothing can arrive, and the laptop clears the old address by itself.
    await subscription.unsubscribe();
    await backend!.removePush(subscription.endpoint).catch(() => {});
  }
  return usable() ?? 'off';
}
