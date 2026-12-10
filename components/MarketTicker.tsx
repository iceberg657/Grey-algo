
import React, { useState, useEffect, useRef, memo } from 'react';
import type { MarketDataItem } from '../types';
import { biquoteLiveFeed } from '../services/biquoteLiveStream';
import { ACCURATE_MARKET_FALLBACKS } from '../services/marketDataConstants';

interface TickerItemProps {
    item: MarketDataItem;
    onClick?: (symbol: string) => void;
}

const TickerItem = memo<TickerItemProps>(({ item, onClick }) => {
    const isPositive = (item.change || 0) >= 0;
    const pricePrecision = item.symbol.includes('JPY') ? 3 : (item.symbol.includes('EUR/') || item.symbol.includes('GBP/') || item.symbol.includes('AUD/') || item.symbol.includes('USD/CAD') || item.symbol.includes('USD/CHF') ? 5 : (item.price > 1000 ? 2 : 2));

    return (
        <div 
            onClick={() => onClick?.(item.symbol)}
            className="inline-flex items-center shrink-0 mr-8 text-xs sm:text-sm cursor-pointer hover:bg-slate-300/30 dark:hover:bg-white/10 px-2.5 py-1 rounded-lg transition-colors group"
        >
            <span className="font-bold text-slate-800 dark:text-slate-200 mr-2 group-hover:text-emerald-500 dark:group-hover:text-emerald-400 transition-colors whitespace-nowrap">
                {item.symbol}
            </span>
            <span className="font-mono font-black text-slate-900 dark:text-cyan-300 mr-2 whitespace-nowrap">
                {item.price.toFixed(pricePrecision)}
            </span>
            <div className={`flex items-center font-mono text-[11px] font-bold px-1.5 py-0.5 rounded ${
                isPositive 
                    ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10' 
                    : 'text-rose-700 dark:text-rose-400 bg-rose-500/10'
            }`}>
                <span className="mr-0.5">{isPositive ? '▲' : '▼'}</span>
                <span>{Math.abs(item.change || 0).toFixed(pricePrecision === 5 ? 4 : 2)} ({Math.abs(item.changePercent || 0).toFixed(2)}%)</span>
            </div>
        </div>
    );
}, (prev, next) => {
    return prev.item.price === next.item.price && 
           prev.item.change === next.item.change && 
           prev.item.changePercent === next.item.changePercent &&
           prev.item.symbol === next.item.symbol;
});

TickerItem.displayName = 'TickerItem';

export const MarketTicker: React.FC<{ onAssetClick?: (s: string) => void }> = ({ onAssetClick }) => {
    // Initialize immediately with live BiQuote+Deriv feed list so all instruments appear on frame 1
    const [data, setData] = useState<MarketDataItem[]>(() => {
        const current = biquoteLiveFeed.getLatestPrices();
        if (current && current.length >= 10) return current;
        return Object.entries(ACCURATE_MARKET_FALLBACKS).map(([symbol, fallback]) => ({
            symbol,
            price: fallback.price,
            change: fallback.change,
            changePercent: fallback.changePercent,
            timestamp: fallback.timestamp
        }));
    });

    const lastUpdateRef = useRef<number>(Date.now());
    const pendingDataRef = useRef<MarketDataItem[] | null>(null);

    useEffect(() => {
        // Subscribe to persistent BiQuote SignalR stream (with Deriv backup & synthetics)
        const unsubscribe = biquoteLiveFeed.subscribe((streamedData) => {
            if (streamedData && streamedData.length > 0) {
                pendingDataRef.current = streamedData;
                const now = Date.now();
                if (now - lastUpdateRef.current > 1500) {
                    lastUpdateRef.current = now;
                    setData([...streamedData]);
                }
            }
        });

        const flushInterval = setInterval(() => {
            if (pendingDataRef.current) {
                setData([...pendingDataRef.current]);
                pendingDataRef.current = null;
                lastUpdateRef.current = Date.now();
            }
        }, 2000);

        return () => {
            unsubscribe();
            clearInterval(flushInterval);
        };
    }, []);

    return (
        <div className="w-full bg-slate-200/50 dark:bg-slate-900/40 backdrop-blur-md p-2.5 rounded-xl border border-slate-300/50 dark:border-emerald-500/10 shadow-sm overflow-hidden select-none group">
            {/* Seamless 2-track marquee that loops continuously without resetting */}
            <div 
                className="flex w-max animate-marquee will-change-transform group-hover:[animation-play-state:paused]"
                style={{ animationDuration: '95s' }}
            >
                <div className="flex shrink-0 items-center">
                    {data.map((item) => (
                        <TickerItem 
                            key={`primary-${item.symbol}`} 
                            item={item} 
                            onClick={onAssetClick}
                        />
                    ))}
                </div>
                <div aria-hidden="true" className="flex shrink-0 items-center">
                    {data.map((item) => (
                        <TickerItem 
                            key={`dup-${item.symbol}`} 
                            item={item} 
                            onClick={onAssetClick}
                        />
                    ))}
                </div>
            </div>
        </div>
    );
};
