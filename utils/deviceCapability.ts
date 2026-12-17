import { useState, useEffect } from 'react';

export interface DesktopCapabilityState {
  isDesktopOrLaptop: boolean;
  reason: 'supported' | 'small_viewport' | 'mobile_device' | 'tablet_device';
  viewportWidth: number;
  viewportHeight: number;
}

/**
 * Evaluates whether the current client is a desktop or laptop device.
 * Combines responsive viewport geometry, pointer precision, touch-screen heuristics,
 * and platform user-agent hints so both phones and tablets (including iPadOS Safari
 * masquerading as Macintosh desktop UA) are reliably blocked from laptop-only views.
 */
export function evaluateDesktopCapability(): DesktopCapabilityState {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      isDesktopOrLaptop: true,
      reason: 'supported',
      viewportWidth: 1440,
      viewportHeight: 900,
    };
  }

  const vw = window.innerWidth || document.documentElement.clientWidth || 0;
  const vh = window.innerHeight || document.documentElement.clientHeight || 0;
  const ua = (navigator.userAgent || '').toLowerCase();
  const maxTouch = navigator.maxTouchPoints || 0;
  const platform = ((navigator as any).userAgentData?.platform || navigator.platform || '').toLowerCase();
  const mobileHint = (navigator as any).userAgentData?.mobile === true;

  const isPhoneUA = /iphone|ipod|android.*mobile|windows phone|blackberry|opera mini|iemobile|mobile/i.test(ua);
  // iPadOS 13+ reports Macintosh in UA unless checked via maxTouchPoints
  const isIPadOS =
    /ipad/i.test(ua) ||
    (/macintosh|mac os x/i.test(ua) && maxTouch > 1) ||
    (platform === 'macintel' && maxTouch > 1);
  const isAndroidTablet = /android/i.test(ua) && !/mobile/i.test(ua);
  const isGenericTabletUA = /tablet|kindle|silk|playbook|nexus 7|nexus 9|nexus 10|sm-t|gt-p/i.test(ua);

  const hasCoarsePrimaryPointer = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
  const hasAnyFinePointer = window.matchMedia?.('(any-pointer: fine)')?.matches ?? false;
  const hasHover = window.matchMedia?.('(hover: hover)')?.matches ?? true;

  // Reject explicit mobile phones
  if (mobileHint || isPhoneUA) {
    return {
      isDesktopOrLaptop: false,
      reason: 'mobile_device',
      viewportWidth: vw,
      viewportHeight: vh,
    };
  }

  // Reject iPads, Android tablets, or pure touch-only coarse-pointer devices without mouse/trackpad
  if (isIPadOS || isAndroidTablet || isGenericTabletUA || (hasCoarsePrimaryPointer && !hasAnyFinePointer && !hasHover)) {
    return {
      isDesktopOrLaptop: false,
      reason: 'tablet_device',
      viewportWidth: vw,
      viewportHeight: vh,
    };
  }

  // Enforce laptop/desktop viewport dimensions (tablets & phones cannot bypass even with desktop mode)
  if (vw < 1024 || vh < 560) {
    return {
      isDesktopOrLaptop: false,
      reason: 'small_viewport',
      viewportWidth: vw,
      viewportHeight: vh,
    };
  }

  return {
    isDesktopOrLaptop: true,
    reason: 'supported',
    viewportWidth: vw,
    viewportHeight: vh,
  };
}

export function useDesktopTerminalCapability(): DesktopCapabilityState {
  const [state, setState] = useState<DesktopCapabilityState>(() => evaluateDesktopCapability());

  useEffect(() => {
    const update = () => {
      const next = evaluateDesktopCapability();
      setState((prev) =>
        prev.isDesktopOrLaptop === next.isDesktopOrLaptop &&
        prev.reason === next.reason &&
        prev.viewportWidth === next.viewportWidth &&
        prev.viewportHeight === next.viewportHeight
          ? prev
          : next
      );
    };

    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    const fineQuery = window.matchMedia?.('(pointer: coarse)');
    fineQuery?.addEventListener?.('change', update);

    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      fineQuery?.removeEventListener?.('change', update);
    };
  }, []);

  return state;
}
