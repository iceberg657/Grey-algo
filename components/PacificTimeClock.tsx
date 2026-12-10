
import React, { useState, useEffect } from 'react';

export const PacificTimeClock: React.FC = () => {
    const [time, setTime] = useState('');

    useEffect(() => {
        const updateClock = () => {
            const now = new Date();
            const timeString = now.toLocaleString('en-US', {
                timeZone: 'America/Los_Angeles',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: true,
            });
            setTime(timeString + ' PST');
        };

        updateClock();
        const intervalId = setInterval(updateClock, 1000);

        return () => clearInterval(intervalId);
    }, []);

    return (
        <div className="bg-white/80 dark:bg-slate-900/80 midnight:bg-[#070b14]/90 backdrop-blur-md text-slate-800 dark:text-slate-200 px-3.5 py-2 rounded-2xl shadow-xs border border-slate-200/80 dark:border-white/10 flex items-center">
            <p className="font-mono tabular-nums text-xs font-bold tracking-wider">{time}</p>
        </div>
    );
};
