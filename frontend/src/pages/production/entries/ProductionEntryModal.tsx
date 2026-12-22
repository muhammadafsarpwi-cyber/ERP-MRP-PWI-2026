import React, { useState } from 'react';
import { Space, Button, Tooltip, Popconfirm, Tag, Modal, message, theme, Grid } from 'antd';
import {
  MinusOutlined,
  EyeOutlined,
  EyeInvisibleOutlined,
  ExclamationCircleFilled,
  DeleteOutlined,
  ReloadOutlined,
  BarChartOutlined,
} from '@ant-design/icons';
import { useEntryDockStore } from './entryDockStore';
import EntryForm from './EntryForm';
import { entrySheetVars } from './entrySheet';
import './productionEntryModal.css';

export const ProductionEntryModal: React.FC = () => {
  const { token } = theme.useToken();
  const screens = Grid.useBreakpoint();
  const isMobile = !screens.md;

  const {
    isOpen,
    isMinimized,
    isMaximized,
    showLinkedView,
    entryParams,
    hasUnsavedChanges,
    closeEntry,
    minimize,
    toggleMaximize,
    toggleLinkedView,
  } = useEntryDockStore();

  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const handleRefresh = () => {
    setIsRefreshing(true);
    setRefreshKey((prev) => prev + 1);
    setTimeout(() => {
      setIsRefreshing(false);
      message.success('Production entry data refreshed');
    }, 400);
  };

  // If the entry session is not active at all, do not render.
  // When minimized, we keep the component MOUNTED with display: none so all user input,
  // selections, and calculations are 100% preserved without blanking when restored!
  if (!isOpen) {
    return null;
  }

  const machineLabel = entryParams?.machineName || entryParams?.machineCode || 'Machine Production Entry';
  const shiftLabel = entryParams?.shiftName || 'Current Shift';
  const dateLabel = entryParams?.entryDate || '';

  const handleCloseClick = () => {
    if (hasUnsavedChanges) {
      setCloseConfirmOpen(true);
    } else {
      closeEntry();
    }
  };

  return (
    <>
      <div
        className="entry-modal-backdrop"
        style={{
          display: isMinimized ? 'none' : 'flex',
          pointerEvents: isMinimized ? 'none' : 'auto',
          zIndex: 60000,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={`entry-modal-window entry-sheet ${isMaximized ? 'mode-maximized' : 'mode-normal'}`}
          data-testid="production-entry-modal"
          style={{ ...entrySheetVars(token), zIndex: 60001 }}
        >
          <div className="entry-modal-inner">
          {/* ── Window Header Bar ── */}
          <div
            className="entry-window-header"
            style={
              isMobile
                ? {
                    padding: '6px 10px',
                    gap: 6,
                    flexWrap: 'nowrap',
                  }
                : undefined
            }
          >
            <div className="entry-window-title-group" style={{ minWidth: 0, flex: 1 }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                {!isMobile && <div className="entry-window-eyebrow">Daily Production Entry</div>}
                <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 5 : 8, flexWrap: isMobile ? 'nowrap' : 'wrap' }}>
                  <h3
                    className="entry-window-title"
                    style={{
                      fontSize: isMobile ? 14 : undefined,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      margin: 0,
                    }}
                  >
                    {machineLabel}
                  </h3>
                  {!isMobile && (
                    <Tag color="success" style={{ fontWeight: 600, margin: 0 }}>
                      {shiftLabel}
                    </Tag>
                  )}
                  {!isMobile && dateLabel && (
                    <Tag style={{ margin: 0, background: token.colorFillAlter, color: token.colorText, border: 'none', fontWeight: 600 }}>
                      {dateLabel}
                    </Tag>
                  )}
                </div>
                {isMobile ? (
                  <div
                    style={{
                      fontSize: 10.5,
                      color: token.colorTextSecondary,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      lineHeight: 1.2,
                    }}
                  >
                    <span style={{ color: token.colorSuccessText, fontWeight: 600 }}>{shiftLabel}</span>
                    {dateLabel ? ` • ${dateLabel}` : ''}
                  </div>
                ) : null}
              </div>
            </div>

            {/* Progression Step Indicator (Steps 1 & 2 -> Step 3 Active) */}
            {!isMobile && (
              <div className="entry-progression-stepper" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '4px 10px',
                    borderRadius: 16,
                    backgroundColor: token.colorFillAlter,
                    color: token.colorTextSecondary,
                    fontWeight: 700,
                    fontSize: 11,
                    userSelect: 'none',
                  }}
                >
                  <span>1 Shift & Area</span>
                </div>
                <span style={{ color: token.colorTextTertiary, fontSize: 10 }}>➔</span>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '4px 10px',
                    borderRadius: 16,
                    backgroundColor: token.colorFillAlter,
                    color: token.colorTextSecondary,
                    fontWeight: 700,
                    fontSize: 11,
                    userSelect: 'none',
                  }}
                >
                  <span>2 Department & Machines</span>
                </div>
                <span style={{ color: token.colorTextTertiary, fontSize: 10 }}>➔</span>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '4px 12px',
                    borderRadius: 16,
                    backgroundColor: token.colorPrimary,
                    color: token.colorTextLightSolid,
                    fontWeight: 700,
                    fontSize: 11.5,
                    userSelect: 'none',
                  }}
                >
                  <span>3 Production Details</span>
                </div>
              </div>
            )}

            {/* Window Controls */}
            <div className="entry-window-controls" style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 4 : 8, flexShrink: 0 }}>
              {/* Refresh Form & Data */}
              <Tooltip title={isMobile ? '' : 'Refresh Form & Reload Live Data'} open={isMobile ? false : undefined}>
                <button
                  type="button"
                  className="entry-window-view-toggle"
                  onClick={handleRefresh}
                  disabled={isRefreshing}
                  aria-label="Refresh Form"
                  style={{
                    cursor: isRefreshing ? 'wait' : 'pointer',
                    fontWeight: 600,
                    padding: isMobile ? '4px 7px' : '5px 12px',
                    fontSize: isMobile ? 12 : 12,
                    height: isMobile ? 28 : undefined,
                  }}
                >
                  <ReloadOutlined spin={isRefreshing} />
                  {!isMobile && <span>{isRefreshing ? '…' : 'Refresh'}</span>}
                </button>
              </Tooltip>

              {/* View Details Toggle */}
              <Tooltip title={isMobile ? '' : (showLinkedView ? 'Hide Live Details' : 'View Live Details')} open={isMobile ? false : undefined}>
                <button
                  type="button"
                  className="entry-window-view-toggle"
                  onClick={toggleLinkedView}
                  style={{
                    padding: isMobile ? '4px 7px' : '5px 12px',
                    fontSize: isMobile ? 11 : 12,
                    height: isMobile ? 28 : undefined,
                  }}
                >
                  {showLinkedView ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                  {!isMobile && <span>{showLinkedView ? 'Hide Details' : 'View Details'}</span>}
                </button>
              </Tooltip>

              {/* Minimize */}
              <Tooltip title={isMobile ? '' : 'Minimize to Dock (-)'} open={isMobile ? false : undefined}>
                <button
                  type="button"
                  className="entry-window-ctrl-btn"
                  onClick={minimize}
                  aria-label="Minimize Window"
                >
                  <span aria-hidden="true">{'\u2014'}</span>
                </button>
              </Tooltip>

              {/* Maximize / Restore (Desktop Only) */}
              {!isMobile && (
                <Tooltip title={isMaximized ? 'Restore Window Size' : 'Maximize Fullscreen'}>
                  <button
                    type="button"
                    className="entry-window-ctrl-btn"
                    onClick={toggleMaximize}
                    aria-label="Toggle Fullscreen"
                  >
                    <span aria-hidden="true">{isMaximized ? '\u2921' : '\u2922'}</span>
                  </button>
                </Tooltip>
              )}

              {/* Close */}
              <Tooltip title={isMobile ? '' : 'Close Entry Window (Esc)'} open={isMobile ? false : undefined}>
                <button
                  type="button"
                  className="entry-window-ctrl-btn btn-close"
                  onClick={handleCloseClick}
                  aria-label="Close Window"
                >
                  <span aria-hidden="true">{'\u2715'}</span>
                </button>
              </Tooltip>
            </div>
          </div>

          {/* ── Window Content: EntryForm in Modal Split-Book Mode ── */}
          <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <EntryForm
              key={`entry-form-${refreshKey}`}
              mode={(entryParams?.mode as 'create' | 'edit') || 'create'}
              isModal={true}
              modalParams={entryParams || undefined}
              showLinkedDetails={showLinkedView}
              onCloseModal={closeEntry}
            />
          </div>
          </div>
        </div>
      </div>

      {/* ── Custom Unsaved Changes Confirmation Modal ── */}
      <Modal
        open={closeConfirmOpen}
        onCancel={() => setCloseConfirmOpen(false)}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{
              width: 32,
              height: 32,
              borderRadius: '50%',
              background: token.colorWarningBg,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: token.colorWarning,
            }}>
              <ExclamationCircleFilled style={{ fontSize: 18 }} />
            </div>
            <span style={{ fontSize: 16, fontWeight: 700 }}>Unsaved Production Entry</span>
          </div>
        }
        footer={null}
        centered
        destroyOnClose
        zIndex={100000}
      >
        <div style={{ padding: '8px 0 12px' }}>
          <p style={{ fontSize: 13.5, color: token.colorText, lineHeight: 1.6, marginBottom: 20 }}>
            You have unsaved production data for <strong>{machineLabel}</strong> ({shiftLabel}).
            Would you like to keep this in the background as a draft or discard your changes?
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {/* Primary Action: Minimize and keep in dock */}
            <Button
              type="primary"
              icon={<MinusOutlined />}
              onClick={() => {
                setCloseConfirmOpen(false);
                minimize();
              }}
              style={{
                height: 42,
                borderRadius: 8,
                fontWeight: 700,
                fontSize: 13.5,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
              }}
            >
              Minimize & Keep as Draft (Save Progress)
            </Button>

            {/* Danger Action: Discard and close */}
            <Button
              danger
              icon={<DeleteOutlined />}
              onClick={() => {
                setCloseConfirmOpen(false);
                closeEntry();
              }}
              style={{
                height: 40,
                borderRadius: 8,
                fontWeight: 600,
                fontSize: 13,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
              }}
            >
              Discard Changes & Close
            </Button>

            {/* Neutral Action: Stay and keep editing */}
            <Button
              onClick={() => setCloseConfirmOpen(false)}
              style={{
                height: 38,
                borderRadius: 8,
                fontWeight: 500,
              }}
            >
              Keep Editing (Cancel)
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
};

export default ProductionEntryModal;
