import React, { useLayoutEffect, useRef, useState } from 'react';

/**
 * Holds the section dock and the customer ticker at the bottom of the window,
 * as wide as the page content so the sidebar stays clear. The dock sits on top
 * of the ticker, or takes its place when there is no ranking to show.
 */
const BottomBar: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState<{ left: number; width: number } | null>(null);

  useLayoutEffect(() => {
    const content = ref.current?.closest('.erp-app-content') ?? ref.current?.parentElement;
    if (!content) return undefined;
    const measure = () => {
      const { left, width } = content.getBoundingClientRect();
      if (width > 0) setBounds((b) => (b?.left === left && b.width === width ? b : { left, width }));
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(content);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, []);

  return <div ref={ref} className="d27-bottom" style={bounds ?? { left: 0, width: '100%' }}>{children}</div>;
};

export default BottomBar;
