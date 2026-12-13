import React, { useEffect, useRef, useState } from 'react';
import { theme } from 'antd';
import { AppstoreOutlined, LineChartOutlined, PieChartOutlined, TeamOutlined, ToolOutlined } from '@ant-design/icons';

const SECTIONS = [
  { id: 'overview', label: 'Overview', icon: <AppstoreOutlined /> },
  { id: 'customers', label: 'Customers', icon: <TeamOutlined /> },
  { id: 'breakdown', label: 'Breakdown', icon: <PieChartOutlined /> },
  { id: 'trends', label: 'Trends', icon: <LineChartOutlined /> },
  { id: 'operations', label: 'Operations', icon: <ToolOutlined /> },
] as const;

type SectionId = typeof SECTIONS[number]['id'];

const elementId = (id: SectionId): string => `d27-section-${id}`;

interface JumpTargetProps { id: SectionId; className?: string; children: React.ReactNode }

/** Section the dock can scroll to and focus. */
export const JumpTarget: React.FC<JumpTargetProps> = ({ id, className, children }) => {
  const { token } = theme.useToken();
  return (
    <div
      id={elementId(id)}
      tabIndex={-1}
      role="region"
      aria-label={SECTIONS.find((s) => s.id === id)?.label}
      className={['d27-jump', className].filter(Boolean).join(' ')}
      style={{ '--d27-jump-ring': token.colorPrimary, borderRadius: token.borderRadiusLG * 2 } as React.CSSProperties}
    >
      {children}
    </div>
  );
};

const jumpTo = (id: SectionId): void => {
  const target = document.getElementById(elementId(id));
  if (!target) return;
  // The app header is sticky and its height depends on the screen width.
  const header = document.querySelector('.erp-app-header')?.getBoundingClientRect().height ?? 0;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  target.style.scrollMarginTop = `${header + 12}px`;
  target.focus({ preventScroll: true });
  // Two sections can share a row, so a brief ring shows which one was chosen.
  target.dataset.jumped = '';
  window.setTimeout(() => { delete target.dataset.jumped; }, 1500);
  target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
};

/** Floating pill that jumps between the sections of the page. */
const QuickJumpDock: React.FC<{ hidden?: SectionId[] }> = ({ hidden = [] }) => {
  const { token } = theme.useToken();
  const ref = useRef<HTMLElement>(null);
  const [centre, setCentre] = useState<number | null>(null);

  // Centred on the page content rather than the window, because of the sidebar.
  useEffect(() => {
    const page = ref.current?.parentElement;
    if (!page) return undefined;
    const measure = () => {
      const { left, width } = page.getBoundingClientRect();
      if (width > 0) setCentre(left + width / 2);
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(page);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, []);

  return (
    <nav
      ref={ref}
      aria-label="Dashboard sections"
      className="d27-dock"
      style={{
        left: centre ?? '50%',
        background: token.colorBgElevated,
        border: `1px solid ${token.colorBorderSecondary}`,
        boxShadow: token.boxShadowSecondary,
        color: token.colorText,
        fontSize: token.fontSizeSM,
        '--d27-dock-hover': token.colorFillSecondary,
        '--d27-dock-focus': token.colorPrimary,
      } as React.CSSProperties}
    >
      {SECTIONS.filter((s) => !hidden.includes(s.id)).map((section) => (
        <button key={section.id} type="button" title={section.label} aria-label={section.label} onClick={() => jumpTo(section.id)}>
          <span aria-hidden="true" style={{ fontSize: token.fontSizeLG, lineHeight: 1 }}>{section.icon}</span>
          <span className="d27-dock__label">{section.label}</span>
        </button>
      ))}
    </nav>
  );
};

export default QuickJumpDock;
