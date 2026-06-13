// Notifications store: bridges S.notifications / S.unreadCount (kept live by the SSE handlers in sse.js)
// and re-exports markAllRead. The bell badge and the notifications drawer read these.
import { sStore } from '../store.js';
import { markAllRead } from '../../lib/app-core.js';

export const notifications = sStore('notifications');
export const unreadCount = sStore('unreadCount');
export { markAllRead };
