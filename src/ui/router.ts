import { create } from 'zustand';

/**
 * Minimal history router (no dependency). Paths match the manifest shortcuts:
 * /bill?new=1, /quick-sale, /purchases/new.
 */
interface RouteState {
  path: string;
  search: string;
  navigate: (to: string, opts?: { replace?: boolean }) => void;
}

const current = () => ({ path: location.pathname, search: location.search });

export const useRoute = create<RouteState>((set) => ({
  ...current(),
  navigate: (to, opts) => {
    const url = new URL(to, location.origin);
    if (url.origin !== location.origin) throw new Error('External navigation is not routed');
    if (opts?.replace) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
    set({ path: url.pathname, search: url.search });
    // "/settings#backup": scroll to that section once the page has rendered.
    if (url.hash) setTimeout(() => document.getElementById(decodeURIComponent(url.hash.slice(1)))?.scrollIntoView({ block: 'start' }), 60);
    else window.scrollTo(0, 0);
  },
}));

addEventListener('popstate', () => useRoute.setState(current()));

export const navigate = (to: string, opts?: { replace?: boolean }) => useRoute.getState().navigate(to, opts);
