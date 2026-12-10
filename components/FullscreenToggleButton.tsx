import React, { useState, useEffect } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';

/**
 * Detects whether the current device is a mobile phone (smartphone)
 * as opposed to a tablet (e.g. iPad, Galaxy Tab) or laptop/desktop.
 * Fullscreen mode is enabled only for laptops and tablets.
 */
const checkIsMobilePhone = (): boolean => {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;

    const ua = navigator.userAgent || '';

    // Explicit smartphone user-agent patterns:
    // - iPhone / iPod / Windows Phone / BlackBerry
    // - Android phones have 'Mobile' in UA (e.g. 'Android ... Mobile Safari')
    // - Android tablets have 'Android' but omit 'Mobile'
    // - iPads have 'iPad' or 'Macintosh' with touch points
    const isPhoneUA = /iPhone|iPod|Windows Phone|BlackBerry|BB10|webOS/i.test(ua) ||
                      (/Android/i.test(ua) && /Mobile/i.test(ua));

    // Physical screen short dimension check:
    // Smartphones have physical short dimension < 600px (e.g. 360-430px).
    // Tablets have physical short dimension >= 600px (e.g. 768px on iPad mini, 800px on Android tablets).
    const screenWidth = window.screen?.width || window.innerWidth;
    const screenHeight = window.screen?.height || window.innerHeight;
    const minScreenDim = Math.min(screenWidth, screenHeight);
    const isSmallScreen = window.innerWidth < 768 || minScreenDim < 600;

    return Boolean(isPhoneUA || isSmallScreen);
};

export const FullscreenToggleButton: React.FC<{ className?: string }> = ({ className = '' }) => {
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [supported, setSupported] = useState(false);
    const [isMobile, setIsMobile] = useState(true);

    useEffect(() => {
        const updateDeviceEligibility = () => {
            const hasFsApi = Boolean(document.documentElement?.requestFullscreen);
            const mobileDevice = checkIsMobilePhone();
            setSupported(hasFsApi);
            setIsMobile(mobileDevice);
        };

        updateDeviceEligibility();

        const onFsChange = () => {
            setIsFullscreen(Boolean(document.fullscreenElement));
        };

        window.addEventListener('resize', updateDeviceEligibility);
        document.addEventListener('fullscreenchange', onFsChange);

        return () => {
            window.removeEventListener('resize', updateDeviceEligibility);
            document.removeEventListener('fullscreenchange', onFsChange);
        };
    }, []);

    const handleToggle = async () => {
        try {
            if (!document.fullscreenElement) {
                await document.documentElement.requestFullscreen();
            } else {
                await document.exitFullscreen();
            }
        } catch (err) {
            console.warn('Fullscreen toggle unavailable in current frame:', err);
        }
    };

    // Fullscreen mode is strictly restricted to laptops and tablets
    if (!supported || isMobile) return null;

    return (
        <button
            type="button"
            onClick={handleToggle}
            className={`hidden md:inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-full bg-white/75 dark:bg-slate-800/65 midnight:bg-black/90 backdrop-blur-md border border-slate-300/60 dark:border-white/10 midnight:border-white/15 text-slate-700 dark:text-slate-200 hover:text-emerald-500 dark:hover:text-emerald-400 transition-all shadow-sm cursor-pointer text-[11px] font-bold ${className}`}
            title={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen Mode'}
            aria-label={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen Mode'}
        >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            <span className="hidden xl:inline">{isFullscreen ? 'Exit Full' : 'Fullscreen'}</span>
        </button>
    );
};
