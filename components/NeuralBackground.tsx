import React from 'react';
import { useTheme } from './contexts/ThemeContext';

export const NeuralBackground: React.FC = () => {
    const { theme } = useTheme();
    const isMidnight = theme === 'midnight';
    const isDark = theme === 'dark' || isMidnight;

    return (
        <div 
            aria-hidden="true" 
            className={`fixed inset-0 w-full h-full pointer-events-none z-0 overflow-hidden ${
                isMidnight 
                    ? 'bg-black' 
                    : isDark 
                        ? 'bg-[#070b14]' 
                        : 'bg-[#dfe4ec]'
            } transition-colors duration-500`}
        >
            {/* Ultra-smooth, zero-GPU-overhead Ambient CSS Mesh Gradient */}
            <div 
                className="absolute inset-0 w-full h-full opacity-100 transition-opacity duration-500"
                style={{
                    backgroundImage: isMidnight
                        ? `radial-gradient(circle at 20% 15%, rgba(30, 41, 59, 0.25) 0%, transparent 45%),
                           radial-gradient(circle at 80% 80%, rgba(15, 23, 42, 0.3) 0%, transparent 50%)`
                        : isDark
                            ? `radial-gradient(circle at 10% 15%, rgba(79, 70, 229, 0.12) 0%, transparent 45%),
                               radial-gradient(circle at 90% 25%, rgba(6, 182, 212, 0.10) 0%, transparent 40%),
                               radial-gradient(circle at 50% 90%, rgba(16, 185, 129, 0.08) 0%, transparent 45%),
                               radial-gradient(circle at 85% 85%, rgba(219, 39, 119, 0.06) 0%, transparent 40%)`
                            : `radial-gradient(circle at 15% 15%, rgba(99, 102, 241, 0.07) 0%, transparent 50%),
                               radial-gradient(circle at 85% 20%, rgba(6, 182, 212, 0.06) 0%, transparent 45%),
                               radial-gradient(circle at 50% 85%, rgba(16, 185, 129, 0.05) 0%, transparent 50%)`
                }}
            />

            {/* Subtle high-tech grid lines with very low opacity for institutional quant look (Desktop only to guarantee 120Hz smooth scrolling on mobile) */}
            <div 
                className={`hidden sm:block absolute inset-0 w-full h-full ${
                    isMidnight ? 'opacity-[0.015]' : isDark ? 'opacity-[0.025]' : 'opacity-[0.02]'
                }`}
                style={{
                    backgroundImage: `linear-gradient(to right, currentColor 1px, transparent 1px),
                                      linear-gradient(to bottom, currentColor 1px, transparent 1px)`,
                    backgroundSize: '64px 64px',
                    transform: 'translateZ(0)'
                }}
            />
        </div>
    );
};
