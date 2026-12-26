// dsh-recycle-bin — browser half.
// Plain-JS client plugin: contributes a Settings section, a full-size recycle
// bin panel beside the sidebar workspaces, and a native session context-menu
// command through public DSH slots. The sidebar row also accepts DSH's own
// session drag payload so a session can be dragged straight into the trash.
// No bundler, and no package imports other than the platform React module.

window.__ModuleLoader__.load({
  id: 'dsh-recycle-bin',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useRef, useState } = React;

    const API = '/api/dsh-recycle-bin';
    const DAY_MS = 24 * 60 * 60 * 1000;
    const PRESETS = [3, 7, 30];
    const POLL_MS = 5000;
    const MIN_DAYS = 1;
    const MAX_DAYS = 3650;
    const LOG = '[dsh-recycle-bin]';
    const SESSION_DRAG_TYPE = 'application/x-dsh-session';
    const CHANGE_EVENT = 'dsh-recycle-bin:changed';

    const S = {
      page: {
        display: 'flex', flexDirection: 'column', gap: '14px', width: '100%', minWidth: 0,
        color: 'var(--dsw-alias-label-primary, #1f2329)', boxSizing: 'border-box',
      },
      card: {
        background: 'var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.72)))',
        border: '1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, rgba(127,127,127,0.20)))',
        borderRadius: 'var(--dsw-radius-panel, 24px)', boxSizing: 'border-box', overflow: 'hidden',
      },
      headerCard: { padding: '20px 22px 18px', display: 'flex', flexDirection: 'column', gap: '16px' },
      headerTop: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px', flexWrap: 'wrap' },
      titleWrap: { display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 },
      titleIcon: {
        width: '40px', height: '40px', borderRadius: '13px', display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: 'var(--dsw-alias-brand-primary, #4d6bfe)', background: 'var(--dsw-alias-bg-layer-3, rgba(77,107,254,0.10))', flexShrink: 0,
      },
      titleBlock: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 },
      title: { margin: 0, fontSize: '20px', lineHeight: 1.35, fontWeight: 650, color: 'var(--dsw-alias-label-primary, #1f2329)' },
      subtitle: { margin: 0, fontSize: '13px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary, #6b7280)' },
      headerActions: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      edition: {
        display: 'inline-flex', alignItems: 'center', gap: '6px', height: '28px', padding: '0 10px', borderRadius: '999px',
        fontSize: '12px', fontWeight: 550, whiteSpace: 'nowrap',
        color: 'var(--dsw-alias-label-secondary, #4b5563)', background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.10))',
      },
      editionDot: { width: '6px', height: '6px', borderRadius: '50%', background: 'var(--dsw-alias-state-success-primary, #22a06b)', flexShrink: 0 },
      stats: { display: 'flex', alignItems: 'stretch', flexWrap: 'wrap', borderTop: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.16))', paddingTop: '14px', rowGap: '12px' },
      stat: { display: 'flex', flexDirection: 'column', gap: '3px', padding: '0 20px', minWidth: '116px', flex: '1 1 116px' },
      statLabel: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary, #8a9099)', whiteSpace: 'nowrap' },
      statValue: { fontSize: '14px', fontWeight: 600, color: 'var(--dsw-alias-label-primary, #1f2329)', whiteSpace: 'nowrap' },
      dividerV: { width: '1px', background: 'var(--dsw-alias-border-l1, rgba(127,127,127,0.16))', alignSelf: 'stretch' },
      section: { padding: '20px 22px 22px', display: 'flex', flexDirection: 'column', gap: '16px' },
      sectionHead: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px', flexWrap: 'wrap' },
      sectionTitleWrap: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 },
      sectionTitle: { margin: 0, fontSize: '15px', lineHeight: 1.4, fontWeight: 650, color: 'var(--dsw-alias-label-primary, #1f2329)' },
      sectionDesc: { margin: 0, fontSize: '12.5px', lineHeight: 1.65, color: 'var(--dsw-alias-label-secondary, #6b7280)' },
      toggleWrap: { display: 'flex', alignItems: 'center', gap: '9px', flexShrink: 0 },
      toggleLabel: { fontSize: '13px', color: 'var(--dsw-alias-label-secondary, #6b7280)', whiteSpace: 'nowrap' },
      switch: (on) => ({
        width: '42px', height: '24px', borderRadius: '999px', border: 'none', padding: '3px', cursor: 'pointer',
        display: 'inline-flex', alignItems: 'center', justifyContent: on ? 'flex-end' : 'flex-start', boxSizing: 'border-box',
        background: on ? 'var(--dsw-alias-brand-primary, #4d6bfe)' : 'var(--dsw-alias-border-l3, rgba(127,127,127,0.42))',
        transition: 'background 0.16s ease', flexShrink: 0,
      }),
      switchKnob: { width: '18px', height: '18px', borderRadius: '50%', background: '#ffffff', boxShadow: '0 1px 3px rgba(0,0,0,0.22)', flexShrink: 0 },
      choiceRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      choice: (selected, disabled) => ({
        appearance: 'none', fontFamily: 'inherit', height: '36px', minWidth: '76px', padding: '0 16px', borderRadius: '10px',
        fontSize: '13px', fontWeight: selected ? 600 : 500, cursor: disabled ? 'default' : 'pointer', boxSizing: 'border-box',
        color: selected ? 'var(--dsw-alias-brand-primary, #4d6bfe)' : 'var(--dsw-alias-label-secondary, #4b5563)',
        background: selected ? 'var(--dsw-alias-bg-layer-3, rgba(77,107,254,0.09))' : 'transparent',
        border: `1px solid ${selected ? 'var(--dsw-alias-brand-primary, #4d6bfe)' : 'var(--dsw-alias-border-l2, rgba(127,127,127,0.24))'}`,
        opacity: disabled ? 0.6 : 1, transition: 'border-color 0.15s ease, color 0.15s ease, background 0.15s ease',
      }),
      customRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      numberInput: {
        width: '92px', height: '34px', borderRadius: '9px', padding: '0 10px', boxSizing: 'border-box', outline: 'none',
        fontSize: '13px', fontFamily: 'inherit', color: 'var(--dsw-alias-label-primary, #1f2329)',
        background: 'var(--dsw-alias-bg-layer-1, transparent)', border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.28))',
      },
      subtleText: { fontSize: '12.5px', color: 'var(--dsw-alias-label-tertiary, #8a9099)', lineHeight: 1.6 },
      rule: { height: '1px', background: 'var(--dsw-alias-border-l1, rgba(127,127,127,0.16))' },
      infoLine: { display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '12.5px', lineHeight: 1.65, color: 'var(--dsw-alias-label-secondary, #6b7280)' },
      infoIcon: { flexShrink: 0, marginTop: '2px', color: 'var(--dsw-alias-label-tertiary, #8a9099)' },
      listHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', padding: '17px 22px 14px', flexWrap: 'wrap' },
      listTitle: { display: 'flex', alignItems: 'center', gap: '8px', margin: 0, fontSize: '15px', fontWeight: 650 },
      count: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: '20px', height: '20px', padding: '0 6px', boxSizing: 'border-box', borderRadius: '999px', fontSize: '11px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary, #6b7280)', background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.12))' },
      itemWrap: { borderTop: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.14))' },
      item: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px', padding: '15px 22px', flexWrap: 'wrap' },
      itemMain: { display: 'flex', flexDirection: 'column', gap: '7px', minWidth: '220px', flex: '1 1 320px' },
      itemTitleRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 },
      itemGlyph: { display: 'flex', alignItems: 'center', justifyContent: 'center', width: '28px', height: '28px', borderRadius: '9px', flexShrink: 0, color: 'var(--dsw-alias-label-tertiary, #7b8491)', background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.10))' },
      itemTitle: { fontSize: '14px', fontWeight: 600, lineHeight: 1.45, color: 'var(--dsw-alias-label-primary, #1f2329)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' },
      itemMeta: { display: 'flex', alignItems: 'center', gap: '6px 12px', flexWrap: 'wrap', paddingLeft: '36px', fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-label-tertiary, #7e8794)' },
      metaItem: { whiteSpace: 'nowrap' },
      workspaceTag: { display: 'inline-flex', alignItems: 'center', maxWidth: '180px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', padding: '1px 7px', borderRadius: '6px', fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary, #5f6772)', background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.10))' },
      badge: (tone) => ({
        display: 'inline-flex', alignItems: 'center', height: '20px', padding: '0 7px', borderRadius: '6px', fontSize: '11px', fontWeight: 600, whiteSpace: 'nowrap',
        color: tone === 'danger' ? 'var(--dsw-alias-state-error-primary, #d14343)' : tone === 'warn' ? 'var(--dsw-alias-state-warning-primary, #b9770e)' : 'var(--dsw-alias-state-success-primary, #1a8a5a)',
        background: tone === 'danger' ? 'var(--dsw-alias-bg-layer-3, rgba(209,67,67,0.10))' : tone === 'warn' ? 'var(--dsw-alias-bg-layer-3, rgba(185,119,14,0.12))' : 'var(--dsw-alias-bg-layer-3, rgba(26,138,90,0.10))',
      }),
      itemHint: { marginLeft: '36px', fontSize: '11.5px', lineHeight: 1.6, color: 'var(--dsw-alias-state-warning-primary, #a56a0b)' },
      itemActions: { display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 },
      btn: {
        appearance: 'none', fontFamily: 'inherit', height: '32px', padding: '0 11px', borderRadius: '9px', cursor: 'pointer',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '5px', fontSize: '12.5px', fontWeight: 550, whiteSpace: 'nowrap',
        color: 'var(--dsw-alias-label-secondary, #4b5563)', background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.24))', boxSizing: 'border-box',
      },
      btnPrimarySoft: { color: 'var(--dsw-alias-brand-primary, #4d6bfe)', borderColor: 'var(--dsw-alias-border-l2, rgba(127,127,127,0.24))' },
      btnDanger: { color: 'var(--dsw-alias-state-error-primary, #d14343)', borderColor: 'transparent', padding: '0 8px' },
      btnDangerFill: { color: '#ffffff', background: 'var(--dsw-alias-state-error-primary, #d14343)', borderColor: 'transparent' },
      btnPrimaryFill: { color: 'var(--dsw-alias-button-primary-text, #ffffff)', background: 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #4d6bfe))', borderColor: 'transparent' },
      btnDisabled: { opacity: 0.55, cursor: 'default' },
      confirm: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', margin: '0 22px 15px', padding: '11px 13px', borderRadius: '12px', background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.08))', border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.20))' },
      confirmText: { display: 'flex', flexDirection: 'column', gap: '2px', flex: '1 1 260px', fontSize: '12.5px', lineHeight: 1.55, color: 'var(--dsw-alias-label-primary, #1f2329)' },
      confirmNote: { fontSize: '11.5px', color: 'var(--dsw-alias-label-tertiary, #7e8794)' },
      confirmActions: { display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 },
      empty: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '38px 24px 42px', borderTop: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.14))', textAlign: 'center' },
      emptyIcon: { width: '52px', height: '52px', borderRadius: '17px', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: '4px', color: 'var(--dsw-alias-label-tertiary, #8a9099)', background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.09))' },
      emptyTitle: { margin: 0, fontSize: '14px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary, #4b5563)' },
      emptyText: { margin: 0, maxWidth: '410px', fontSize: '12.5px', lineHeight: 1.75, color: 'var(--dsw-alias-label-tertiary, #8a9099)' },
      loading: { padding: '36px 22px', textAlign: 'center', fontSize: '13px', color: 'var(--dsw-alias-label-tertiary, #8a9099)', borderTop: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.14))' },
      footnote: { padding: '12px 22px 14px', borderTop: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.14))', fontSize: '11.5px', lineHeight: 1.65, color: 'var(--dsw-alias-label-tertiary, #8a9099)', display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' },
      banner: (kind) => ({
        display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '10px 12px', borderRadius: '11px', fontSize: '12.5px', lineHeight: 1.55,
        color: kind === 'error' ? 'var(--dsw-alias-state-error-primary, #c93c3c)' : kind === 'warn' ? 'var(--dsw-alias-state-warning-primary, #a56a0b)' : 'var(--dsw-alias-state-success-primary, #1a8a5a)',
        background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.08))',
        border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.18))',
      }),
      bannerText: { flex: 1, minWidth: 0, wordBreak: 'break-word' },
      bannerClose: { appearance: 'none', border: 'none', background: 'transparent', padding: '0 2px', color: 'inherit', cursor: 'pointer', fontSize: '16px', lineHeight: 1.2, opacity: 0.7 },
      modalBackdrop: {
        position: 'fixed', inset: 0, zIndex: 2147482000, display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: '24px', boxSizing: 'border-box', background: 'rgba(0, 0, 0, 0.52)', backdropFilter: 'blur(2px)',
        fontFamily: 'var(--dsw-alias-font-family, system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif)',
      },
      modal: {
        width: 'min(440px, 100%)', maxHeight: 'calc(100vh - 48px)', overflowY: 'auto', boxSizing: 'border-box', padding: '22px',
        display: 'flex', flexDirection: 'column', gap: '14px', color: 'var(--dsw-alias-label-primary, #1f2329)',
        background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, #ffffff))',
        border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.24))', borderRadius: '20px',
        boxShadow: 'var(--dsw-alias-shadow-lv3, 0 18px 55px rgba(0,0,0,0.32))',
      },
      modalHead: { display: 'flex', alignItems: 'flex-start', gap: '12px' },
      modalGlyph: {
        width: '36px', height: '36px', borderRadius: '11px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: 'var(--dsw-alias-state-error-primary, #d14343)', background: 'var(--dsw-alias-bg-layer-3, rgba(209,67,67,0.12))',
      },
      modalTitle: { margin: 0, paddingTop: '5px', fontSize: '16px', lineHeight: 1.45, fontWeight: 650, color: 'var(--dsw-alias-label-primary, #1f2329)' },
      modalText: { margin: 0, fontSize: '13px', lineHeight: 1.75, color: 'var(--dsw-alias-label-secondary, #5f6772)', overflowWrap: 'anywhere' },
      modalNote: {
        margin: 0, padding: '10px 12px', borderRadius: '11px', fontSize: '12px', lineHeight: 1.7,
        color: 'var(--dsw-alias-label-tertiary, #7e8794)', background: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.08))',
        border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.16))', overflowWrap: 'anywhere',
      },
      modalActions: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '2px' },
    };

    const CSS = [
      '.dsrb-btn{transition:filter .15s ease,opacity .15s ease,background .15s ease}',
      '.dsrb-btn:hover:not(:disabled){filter:brightness(.96)}',
      '.dsrb-btn:focus-visible,.dsrb-focus:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:2px}',
      '.dsrb-spin{animation:dsrb-rotate 1s linear infinite}',
      '@keyframes dsrb-rotate{to{transform:rotate(360deg)}}',
      /* Put the contributed panel entry after the built-in More button. */
      '[data-sidebar-scrollport] > nav > :has([data-dsh-recycle-bin-panel]){order:1000 !important}',
      '[data-dsh-recycle-bin-panel]{position:relative;display:inline-flex;align-items:center;justify-content:center;width:100%;height:100%}',
      '[data-sidebar-scrollport] > nav > [data-dsh-rb-over]{background-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 15%,transparent) !important;outline:1.5px dashed var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:-2px;border-radius:var(--dsw-radius-md,10px)}',
      '[data-sidebar-scrollport] > nav > [data-dsh-rb-over] > button{min-width:0;color:var(--dsw-alias-brand-primary,#4d6bfe)}',
      '[data-sidebar-scrollport] > nav > [data-dsh-rb-over]::after{content:"松手移入回收站";flex:none;margin-left:4px;padding-right:8px;color:var(--dsw-alias-brand-primary,#4d6bfe);font-size:11px;font-weight:600;line-height:1;white-space:nowrap;pointer-events:none}',
      '[data-sidebar-scrollport] > nav > [data-dsh-rb-over][data-dsh-rb-compact]::after{display:none}',
      '[data-sidebar-scrollport] > nav > [data-dsh-rb-busy] > button{opacity:.62;cursor:progress}',
      /* Notifications must stay readable with custom wallpapers/themes: never take their foreground or background from theme tokens. */
      '.dsrb-toast{position:fixed;z-index:2147483000;left:50%;bottom:28px;max-width:min(520px,calc(100vw - 32px));padding:10px 16px;border:1px solid #93c5fd;border-radius:12px;box-sizing:border-box;transform:translate(-50%,10px);opacity:0;pointer-events:none;background:#dbeafe !important;color:#1e3a8a !important;-webkit-text-fill-color:#1e3a8a !important;box-shadow:0 10px 28px rgba(30,64,175,.24),0 0 0 1px rgba(30,64,175,.12);font:600 13px/1.55 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;text-align:center;transition:opacity .16s ease,transform .16s ease}',
      '.dsrb-toast.dsrb-toast-show{opacity:1;transform:translate(-50%,0)}',
      '.dsrb-toast[data-kind="error"]{background:#fee2e2 !important;border-color:#fca5a5;color:#7f1d1d !important;-webkit-text-fill-color:#7f1d1d !important}',
    ].join('\n');

    const ICONS = {
      trash: [
        ['path', { d: 'M3 6h18' }],
        ['path', { d: 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2' }],
        ['path', { d: 'M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6' }],
        ['path', { d: 'M10 11v6M14 11v6' }],
      ],
      refresh: [
        ['path', { d: 'M20 11a8 8 0 1 0-2.35 6.35' }],
        ['path', { d: 'M20 4v7h-7' }],
      ],
      restore: [
        ['path', { d: 'M3 12a9 9 0 1 0 3.1-6.8' }],
        ['path', { d: 'M3 4v6h6' }],
        ['path', { d: 'M12 8v4l3 2' }],
      ],
      close: [['path', { d: 'M6 6l12 12M18 6L6 18' }]],
      clock: [
        ['circle', { cx: '12', cy: '12', r: '9' }],
        ['path', { d: 'M12 7v5l3.2 2' }],
      ],
      check: [
        ['circle', { cx: '12', cy: '12', r: '9' }],
        ['path', { d: 'M8 12.2l2.6 2.6L16 9.4' }],
      ],
      alert: [
        ['path', { d: 'M12 3.5l9.2 16H2.8z' }],
        ['path', { d: 'M12 9v4.5M12 16.7v.3' }],
      ],
      info: [
        ['circle', { cx: '12', cy: '12', r: '9' }],
        ['path', { d: 'M12 11v5M12 7.7v.3' }],
      ],
      archive: [
        ['path', { d: 'M4 7.5h16v12H4z' }],
        ['path', { d: 'M3 3.5h18v4H3zM9.5 11.5h5' }],
      ],
    };

    function Icon({ name, size = 16, className, style }) {
      const children = (ICONS[name] || []).map(([tag, attrs]) => h(tag, attrs));
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false, className, style, children,
      });
    }

    let toastTimer = null;

    function showToast(message, kind = 'success') {
      if (typeof document === 'undefined' || !document.body) return;
      let toast = document.getElementById('dsh-recycle-bin-toast');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'dsh-recycle-bin-toast';
        toast.className = 'dsrb-toast';
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');
        document.body.appendChild(toast);
      }
      toast.dataset.kind = kind === 'error' ? 'error' : 'success';
      toast.textContent = message;
      // Inline !important overrides also protect against host/theme stylesheets.
      toast.style.setProperty('background-color', kind === 'error' ? '#fee2e2' : '#dbeafe', 'important');
      toast.style.setProperty('color', kind === 'error' ? '#7f1d1d' : '#1e3a8a', 'important');
      toast.style.setProperty('-webkit-text-fill-color', kind === 'error' ? '#7f1d1d' : '#1e3a8a', 'important');
      toast.style.setProperty('border-color', kind === 'error' ? '#fca5a5' : '#93c5fd', 'important');
      toast.classList.remove('dsrb-toast-show');
      void toast.offsetWidth;
      toast.classList.add('dsrb-toast-show');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        if (toast) toast.classList.remove('dsrb-toast-show');
      }, 3600);
    }

    function announceChange() {
      try {
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new Event(CHANGE_EVENT));
        }
      } catch {}
    }

    function hasSessionDrag(event) {
      const transfer = event && event.dataTransfer;
      if (!transfer || !transfer.types) return false;
      for (let index = 0; index < transfer.types.length; index += 1) {
        if (String(transfer.types[index]).toLowerCase() === SESSION_DRAG_TYPE) return true;
      }
      return false;
    }

    // The session controller owns its own client-side list. After a destructive
    // action, refresh it as well as our page so a disposed session (including
    // the currently open one) cannot remain as a ghost row in the sidebar.
    let clientContext = null;

    async function syncClientSessions() {
      try {
        const sessions = clientContext && typeof clientContext.get === 'function'
          ? clientContext.get('sessions')
          : null;
        if (sessions && typeof sessions.refresh === 'function') {
          await sessions.refresh();
        }
      } catch (error) {
        console.warn(LOG, 'could not refresh the session list after a recycle-bin change:', error);
      }
    }

    async function request(path, body) {
      let response;
      try {
        response = await fetch(API + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body || {}),
          cache: 'no-store',
        });
      } catch (error) {
        throw new Error('无法连接回收站服务，请确认插件已加载后重试');
      }
      let payload = null;
      try { payload = await response.json(); } catch {}
      if (!response.ok || !payload || payload.ok !== true) {
        const error = new Error((payload && payload.error) || `回收站操作失败（HTTP ${response.status}）`);
        error.code = payload && payload.code;
        throw error;
      }
      await syncClientSessions();
      announceChange();
      return payload;
    }

    // One app-level confirmation dialog. Context-menu actions run outside our
    // React tree, so they ask this overlay and wait for the user's decision.
    const confirmBridge = { current: null, listener: null };

    function askConfirm(options) {
      return new Promise((resolve) => {
        if (confirmBridge.current) settleConfirm(false);
        confirmBridge.current = { options, resolve };
        if (confirmBridge.listener) confirmBridge.listener(confirmBridge.current);
      });
    }

    function settleConfirm(accepted) {
      const pending = confirmBridge.current;
      if (!pending) return;
      confirmBridge.current = null;
      if (confirmBridge.listener) confirmBridge.listener(null);
      pending.resolve(Boolean(accepted));
    }

    function ConfirmOverlay() {
      const [pending, setPending] = useState(null);

      useEffect(() => {
        confirmBridge.listener = (next) => setPending(next);
        if (confirmBridge.current) setPending(confirmBridge.current);
        return () => {
          confirmBridge.listener = null;
          if (confirmBridge.current) {
            const waiting = confirmBridge.current;
            confirmBridge.current = null;
            waiting.resolve(false);
          }
        };
      }, []);

      useEffect(() => {
        if (!pending) return undefined;
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            settleConfirm(false);
          }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
      }, [pending]);

      if (!pending) return null;
      const options = pending.options || {};
      return h('div', {
        style: S.modalBackdrop,
        'data-dsh-recycle-confirm-backdrop': '',
        onMouseDown: (event) => {
          if (event.button === 0 && event.target === event.currentTarget) settleConfirm(false);
        },
        onDragOver: (event) => event.preventDefault(),
        onDrop: (event) => event.preventDefault(),
      }, h('div', {
        role: 'alertdialog',
        'aria-modal': true,
        'aria-labelledby': 'dsrb-confirm-title',
        'aria-describedby': 'dsrb-confirm-desc',
        'data-dsh-recycle-confirm': '',
        style: S.modal,
      },
      h('div', { style: S.modalHead },
        h('div', { style: S.modalGlyph }, h(Icon, { name: 'trash', size: 19 })),
        h('h2', { id: 'dsrb-confirm-title', style: S.modalTitle }, options.title || '确认彻底删除？'),
      ),
      h('p', { id: 'dsrb-confirm-desc', style: S.modalText }, options.message || '此操作无法撤销。'),
      h('p', { style: S.modalNote }, options.note || '将清理会话日志目录、项目缓存、工作区引用和置顶/归档状态。其他会话共用的附件不会被删除。'),
      h('div', { style: S.modalActions },
        h('button', {
          type: 'button', className: 'dsrb-btn', 'data-dsh-recycle-confirm-cancel': '',
          style: Object.assign({}, S.btn, S.btnOutline), onClick: () => settleConfirm(false),
        }, '取消'),
        h('button', {
          type: 'button', className: 'dsrb-btn', 'data-dsh-recycle-confirm-ok': '',
          style: Object.assign({}, S.btn, S.btnDangerFill), onClick: () => settleConfirm(true),
        }, options.confirmText || '确认彻底删除'),
      )));
    }

    function currentSessionId(ctx) {
      try {
        const ui = ctx.get ? ctx.get('uiSession') : ctx.uiSession;
        const adapter = ui && ui.adapter;
        const source = adapter && adapter.current;
        const snapshot = source && typeof source.getSnapshot === 'function' ? source.getSnapshot() : null;
        const value = snapshot && snapshot.key;
        if (typeof value !== 'string') return '';
        return value.startsWith('session:') ? value.slice(8) : value;
      } catch {
        return '';
      }
    }

    function notifyUser(menus, text, ok = true) {
      // The context menu's tiny notice is also used internally for failures and
      // can render an empty pill when an action runs after its menu instance
      // has been dismissed. Use our own status bubble so the message is always
      // present, including after the confirmation dialog closes.
      const message = typeof text === 'string' && text.trim() ? text.trim() : (ok ? '操作已完成' : '操作失败，请重试');
      showToast(message, ok ? 'success' : 'error');
    }

    function formatDate(iso) {
      if (!iso) return '—';
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return '—';
      return date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
    }

    function formatShortDate(iso) {
      if (!iso) return '—';
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return '—';
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
      if (date.getFullYear() === now.getFullYear()) return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
    }

    function formatBytes(bytes) {
      const value = Number(bytes) || 0;
      if (value < 1024) return `${value} B`;
      const units = ['KB', 'MB', 'GB', 'TB'];
      let amount = value / 1024;
      let index = 0;
      while (amount >= 1024 && index < units.length - 1) { amount /= 1024; index += 1; }
      return `${amount >= 10 ? amount.toFixed(0) : amount.toFixed(1)} ${units[index]}`;
    }

    function expiryLabel(item) {
      const remaining = Date.parse(item.expiresAt) - Date.now();
      if (!Number.isFinite(remaining)) return '';
      if (remaining <= 0) return item.live ? '已到期 · 等待释放' : '已到期';
      if (remaining < DAY_MS) return '不足 1 天后到期';
      return `${Math.ceil(remaining / DAY_MS)} 天后到期`;
    }

    function SettingsCard() {
      const [data, setData] = useState(null);
      const [loading, setLoading] = useState(true);
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      const [notice, setNotice] = useState(null);
      const [customOpen, setCustomOpen] = useState(false);
      const [customDays, setCustomDays] = useState('14');
      const [confirm, setConfirm] = useState(null);
      const initialized = useRef(false);

      const refresh = useCallback(async (silent = false) => {
        if (!silent) setLoading(true);
        try {
          const response = await fetch(API + '/state', { cache: 'no-store' });
          let payload = null;
          try { payload = await response.json(); } catch {}
          if (!response.ok || !payload || payload.ok !== true) {
            throw new Error((payload && payload.error) || `无法读取回收站状态（HTTP ${response.status}）`);
          }
          setData(payload);
          setError('');
        } catch (err) {
          if (!silent) setError(err && err.message ? err.message : '读取回收站状态失败');
        } finally {
          if (!silent) setLoading(false);
        }
      }, []);

      useEffect(() => {
        refresh(false);
        const timer = setInterval(() => { if (!document.hidden) refresh(true); }, POLL_MS);
        const onVisible = () => { if (!document.hidden) refresh(true); };
        const onChanged = () => { if (!document.hidden) refresh(true); };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener(CHANGE_EVENT, onChanged);
        return () => {
          clearInterval(timer);
          document.removeEventListener('visibilitychange', onVisible);
          window.removeEventListener(CHANGE_EVENT, onChanged);
        };
      }, [refresh]);

      useEffect(() => {
        if (data && !initialized.current) {
          initialized.current = true;
          const days = data.settings.retentionDays;
          if (!PRESETS.includes(days)) {
            setCustomOpen(true);
            setCustomDays(String(days));
          }
        }
      }, [data]);

      useEffect(() => {
        if (!notice) return undefined;
        const timer = setTimeout(() => setNotice(null), 4500);
        return () => clearTimeout(timer);
      }, [notice]);

      useEffect(() => {
        if (confirm && confirm.type === 'delete' && data && !data.items.some((item) => item.sessionId === confirm.sessionId)) {
          setConfirm(null);
        }
      }, [data, confirm]);

      const runAction = useCallback(async (key, fn, successText) => {
        setBusy(key);
        setError('');
        setNotice(null);
        try {
          const result = await fn();
          if (successText) setNotice({ kind: 'success', text: successText });
          await refresh(true);
          return result;
        } catch (err) {
          setError(err && err.message ? err.message : '操作失败，请稍后重试');
          return null;
        } finally {
          setBusy('');
        }
      }, [refresh]);

      const saveConfig = useCallback(async (patch, successText) => {
        return runAction('config', () => request('/config', patch), successText);
      }, [runAction]);

      const chooseRetention = useCallback((days) => {
        if (busy || !data) return;
        if (days === 'custom') {
          setCustomOpen(true);
          setCustomDays(String(PRESETS.includes(data.settings.retentionDays) ? 14 : data.settings.retentionDays));
          return;
        }
        setCustomOpen(false);
        if (data.settings.retentionDays === days) {
          setNotice({ kind: 'success', text: `保留时长已经是 ${days} 天` });
          return;
        }
        saveConfig({ retentionDays: days }, `保留时长已设为 ${days} 天，到期时间已重新计算`);
      }, [busy, data, saveConfig]);

      const applyCustom = useCallback(() => {
        if (busy) return;
        const days = Number(customDays);
        if (!Number.isInteger(days) || days < MIN_DAYS || days > MAX_DAYS) {
          setError(`请输入 ${MIN_DAYS}–${MAX_DAYS} 之间的整数天数`);
          return;
        }
        saveConfig({ retentionDays: days }, `保留时长已设为 ${days} 天，到期时间已重新计算`);
      }, [busy, customDays, saveConfig]);

      const toggleAuto = useCallback(() => {
        if (busy || !data) return;
        const next = !data.settings.autoDelete;
        saveConfig({ autoDelete: next }, next ? '已开启到期自动清理' : '已暂停到期自动清理，回收站中的会话不会被自动删除');
      }, [busy, data, saveConfig]);

      const checkNow = useCallback(async () => {
        if (busy) return;
        const paused = data && data.settings.autoDelete === false;
        const result = await runAction('sweep', () => request('/sweep', {}), null);
        if (!result) return;
        if (paused) {
          setNotice({ kind: 'info', text: '自动清理已暂停，本次仅检查状态，未删除任何会话' });
        } else if (result.errors && result.errors.length > 0) {
          setNotice({ kind: 'warn', text: `检查完成：删除 ${result.deleted || 0} 个，延后 ${result.deferred || 0} 个，${result.errors.length} 个未能处理` });
        } else {
          setNotice({ kind: 'success', text: `检查完成：删除 ${result.deleted || 0} 个会话${result.deferred ? `，${result.deferred} 个仍被占用而延后` : ''}` });
        }
      }, [busy, data, runAction]);

      const restoreItem = useCallback((item) => {
        if (busy) return;
        runAction(`restore:${item.sessionId}`, () => request('/restore', { sessionId: item.sessionId }), `已恢复「${item.title}」，请到原工作区查看`);
      }, [busy, runAction]);

      const deleteItem = useCallback(async (item) => {
        const result = await runAction(`delete:${item.sessionId}`, () => request('/delete', { sessionId: item.sessionId }), null);
        if (result) {
          setConfirm(null);
          setNotice({ kind: 'success', text: `已彻底删除「${item.title}」，此操作不可恢复` });
        }
      }, [runAction]);

      const emptyTrash = useCallback(async () => {
        const result = await runAction('empty', () => request('/empty', {}), null);
        if (!result) return;
        setConfirm(null);
        const parts = [`已彻底删除 ${result.deleted || 0} 个会话`];
        if (result.deferred > 0) parts.push(`${result.deferred} 个仍被占用，已跳过`);
        if (result.errors && result.errors.length > 0) parts.push(`${result.errors.length} 个删除失败`);
        setNotice({ kind: result.errors && result.errors.length ? 'warn' : 'success', text: parts.join('，') });
      }, [runAction]);

      const settings = data && data.settings;
      const autoDelete = settings ? settings.autoDelete !== false : true;
      const retention = settings ? settings.retentionDays : 7;
      const items = (data && data.items) || [];
      const stats = (data && data.stats) || { count: 0, totalBytes: 0, live: 0 };
      const scheduler = data && data.scheduler;
      const edition = data && data.edition;
      const anyBusy = busy !== '';
      const itemsLength = items.length;
      const liveCount = items.filter((item) => item.live).length;

      const button = (variant, extra) => Object.assign(
        { type: 'button', className: 'dsrb-btn', style: Object.assign({}, S.btn, variant ? S[variant] : {}, anyBusy ? S.btnDisabled : {}, extra && extra.style ? extra.style : {}) },
        extra && extra.onClick ? { onClick: extra.onClick, disabled: extra.disabled } : extra && extra.disabled !== undefined ? { disabled: extra.disabled } : {},
      );

      const header = h('section', { style: Object.assign({}, S.card, S.headerCard) },
        h('div', { style: S.headerTop },
          h('div', { style: S.titleWrap },
            h('div', { style: S.titleIcon }, h(Icon, { name: 'trash', size: 20 })),
            h('div', { style: S.titleBlock },
              h('h2', { style: S.title }, '回收站'),
              h('p', { style: S.subtitle }, '先移入回收站，再按保留时长自动彻底清理。'),
            ),
          ),
          h('div', { style: S.headerActions },
            h('span', { style: S.edition, title: data && data.storagePath ? `数据目录：${data.storagePath}` : '自动识别当前 DSH 版本' },
              h('span', { style: S.editionDot }), data ? data.editionLabel : '正在检测版本',
            ),
            h('button', Object.assign(button('', null), { onClick: () => refresh(false), disabled: loading }),
              h(Icon, { name: 'refresh', size: 15, className: loading ? 'dsrb-spin' : undefined }),
              loading && !data ? '读取中…' : '刷新',
            ),
            h('button', Object.assign(button('', null), { onClick: checkNow, disabled: anyBusy || !data }),
              h(Icon, { name: 'clock', size: 15 }), busy === 'sweep' ? '检查中…' : '立即检查',
            ),
          ),
        ),
        error ? h('div', { role: 'alert', style: S.banner('error') },
          h(Icon, { name: 'alert', size: 16, style: { flexShrink: 0, marginTop: '2px' } }),
          h('span', { style: S.bannerText }, error),
          h('button', { type: 'button', style: S.bannerClose, onClick: () => setError(''), 'aria-label': '关闭提示' }, '×'),
        ) : null,
        notice ? h('div', { role: 'status', style: S.banner(notice.kind === 'success' ? 'success' : notice.kind === 'warn' ? 'warn' : 'info') },
          h(Icon, { name: notice.kind === 'success' ? 'check' : 'info', size: 16, style: { flexShrink: 0, marginTop: '2px' } }),
          h('span', { style: S.bannerText }, notice.text),
        ) : null,
        h('div', { style: S.stats },
          h('div', { style: Object.assign({}, S.stat, { paddingLeft: 0 }) },
            h('span', { style: S.statLabel }, '回收站会话'),
            h('span', { style: S.statValue }, data ? `${stats.count} 个` : '—'),
          ),
          h('span', { style: S.dividerV }),
          h('div', { style: S.stat },
            h('span', { style: S.statLabel }, '占用空间'),
            h('span', { style: S.statValue }, data ? formatBytes(stats.totalBytes) : '—'),
          ),
          h('span', { style: S.dividerV }),
          h('div', { style: S.stat },
            h('span', { style: S.statLabel }, '保留策略'),
            h('span', { style: S.statValue }, settings ? (autoDelete ? `${retention} 天后自动删除` : '自动删除已暂停') : '—'),
          ),
          h('span', { style: S.dividerV }),
          h('div', { style: S.stat },
            h('span', { style: S.statLabel }, '下次自动检查'),
            h('span', { style: S.statValue }, scheduler && autoDelete && scheduler.nextSweepAt ? formatShortDate(scheduler.nextSweepAt) : autoDelete ? '等待调度' : '—'),
          ),
        ),
      );

      const retentionSection = h('section', { style: S.card },
        h('div', { style: S.section },
          h('div', { style: S.sectionHead },
            h('div', { style: S.sectionTitleWrap },
              h('h3', { style: S.sectionTitle }, '到期自动清理'),
              h('p', { style: S.sectionDesc }, '会从删除那一刻开始计时。到期后自动移除会话目录和项目缓存，无法恢复。'),
            ),
            h('div', { style: S.toggleWrap },
              h('span', { style: S.toggleLabel }, autoDelete ? '已开启' : '已暂停'),
              h('button', {
                type: 'button', role: 'switch', 'aria-checked': autoDelete, 'aria-label': '到期自动清理', className: 'dsrb-focus',
                style: Object.assign({}, S.switch(autoDelete), anyBusy || !data ? { opacity: 0.6, cursor: 'default' } : {}),
                onClick: toggleAuto, disabled: anyBusy || !data,
              }, h('span', { style: S.switchKnob })),
            ),
          ),
          h('div', { style: S.choiceRow, role: 'group', 'aria-label': '保留时长' },
            PRESETS.map((days) => h('button', {
              key: days, type: 'button', className: 'dsrb-btn', style: S.choice(!customOpen && retention === days, anyBusy || !data),
              onClick: () => chooseRetention(days), disabled: anyBusy || !data, 'aria-pressed': !customOpen && retention === days,
            }, `${days} 天`)),
            h('button', {
              type: 'button', className: 'dsrb-btn', style: S.choice(customOpen || !PRESETS.includes(retention), anyBusy || !data),
              onClick: () => chooseRetention('custom'), disabled: anyBusy || !data, 'aria-expanded': customOpen,
            }, '自定义'),
          ),
          customOpen ? h('div', { style: S.customRow },
            h('span', { style: Object.assign({}, S.subtleText, { color: 'var(--dsw-alias-label-secondary, #5f6772)' }) }, '保留'),
            h('input', {
              type: 'number', min: MIN_DAYS, max: MAX_DAYS, step: 1, inputMode: 'numeric', 'aria-label': '自定义保留天数',
              value: customDays, disabled: busy === 'config', style: S.numberInput,
              onChange: (event) => setCustomDays(event.target.value.replace(/[^\d]/g, '')),
              onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); applyCustom(); } },
            }),
            h('span', { style: S.subtleText }, '天后自动删除'),
            h('button', Object.assign(button('btnPrimarySoft', null), { onClick: applyCustom, disabled: anyBusy || customDays === '' }), busy === 'config' ? '保存中…' : '应用'),
            h('span', { style: S.subtleText }, `可填 ${MIN_DAYS}–${MAX_DAYS} 天`),
          ) : null,
          h('div', { style: S.rule }),
          h('div', { style: S.infoLine },
            h(Icon, { name: 'info', size: 15, style: S.infoIcon }),
            h('span', null, '修改保留天数后，回收站中已有会话的到期时间会按各自的删除时间重新计算；如果新设置让某些会话已到期，它们会立即被清理。'),
          ),
        ),
      );

      const renderConfirm = (text, note, busyKey, onCancel, onConfirm, buttonText) => h('div', { style: S.confirm, role: 'alertdialog', 'aria-label': '确认永久删除' },
        h('div', { style: S.confirmText },
          h('span', null, text),
          note ? h('span', { style: S.confirmNote }, note) : null,
        ),
        h('div', { style: S.confirmActions },
          h('button', { type: 'button', className: 'dsrb-btn', style: Object.assign({}, S.btn, busy ? S.btnDisabled : {}), onClick: onCancel, disabled: busy }, '取消'),
          h('button', { type: 'button', className: 'dsrb-btn', style: Object.assign({}, S.btn, S.btnDangerFill, busy ? S.btnDisabled : {}), onClick: onConfirm, disabled: busy }, busy ? '删除中…' : buttonText),
        ),
      );

      const listCard = h('section', { style: S.card },
        h('div', { style: S.listHead },
          h('h3', { style: S.listTitle }, '回收站中的会话', h('span', { style: S.count }, itemsLength)),
          itemsLength > 0 ? h('button', {
            type: 'button', className: 'dsrb-btn',
            style: Object.assign({}, S.btn, S.btnDanger, anyBusy ? S.btnDisabled : {}),
            onClick: () => setConfirm({ type: 'empty' }), disabled: anyBusy,
          }, h(Icon, { name: 'trash', size: 14 }), '清空回收站') : null,
        ),
        confirm && confirm.type === 'empty' ? renderConfirm(
          '确认永久删除回收站中的所有会话？此操作无法撤销。',
          liveCount > 0 ? `其中 ${liveCount} 个会话仍被占用，会保留到关闭并重启 DSH 后再自动清理。` : '会话目录和项目缓存都会被移除，共享附件不会被删除。',
          busy === 'empty', () => setConfirm(null), emptyTrash, '永久删除全部',
        ) : null,
        loading && !data ? h('div', { style: S.loading }, '正在读取回收站…')
          : itemsLength === 0 ? h('div', { style: S.empty },
            h('div', { style: S.emptyIcon }, h(Icon, { name: 'archive', size: 25 })),
            h('p', { style: S.emptyTitle }, '回收站是空的'),
            h('p', { style: S.emptyText }, '把左侧的会话直接拖到「回收站」，或者右键点击会话选择「移入回收站」。之后可以在这里恢复，或者等待到期自动彻底删除。'),
          )
            : h('div', null, items.map((item) => {
              const isWorking = busy === `restore:${item.sessionId}` || busy === `delete:${item.sessionId}`;
              const deleting = busy === `delete:${item.sessionId}`;
              const expiredLabel = expiryLabel(item);
              const meta = [];
              meta.push(h('span', { key: 'workspace', style: S.workspaceTag, title: `工作区：${item.workspaceTitle}` }, item.workspaceTitle));
              meta.push(h('span', { key: 'deleted', style: S.metaItem, title: formatDate(item.deletedAt) }, `删除于 ${formatDate(item.deletedAt)}`));
              meta.push(h('span', { key: 'expiry', style: S.metaItem, title: formatDate(item.expiresAt) }, `到期 ${formatDate(item.expiresAt)}`));
              meta.push(h('span', { key: 'size', style: S.metaItem }, `占用 ${formatBytes(item.sizeBytes)}`));
              return h('div', { key: item.sessionId, style: S.itemWrap },
                h('div', { style: Object.assign({}, S.item, isWorking ? { opacity: 0.62 } : {}) },
                  h('div', { style: S.itemMain },
                    h('div', { style: S.itemTitleRow },
                      h('span', { style: S.itemGlyph }, h(Icon, { name: 'trash', size: 14 })),
                      h('span', { style: S.itemTitle, title: item.title }, item.title),
                      item.live ? h('span', { style: S.badge('warn') }, '占用中') : null,
                      expiredLabel ? h('span', { style: S.badge(item.live ? 'warn' : 'danger') }, expiredLabel) : null,
                    ),
                    h('div', { style: S.itemMeta }, meta),
                    item.live ? h('div', { style: S.itemHint }, '会话仍在运行或占用：现在可以恢复；彻底删除会延后到关闭并重启 DSH 后自动执行。') : null,
                  ),
                  h('div', { style: S.itemActions },
                    h('button', {
                      type: 'button', className: 'dsrb-btn',
                      style: Object.assign({}, S.btn, S.btnPrimarySoft, anyBusy ? S.btnDisabled : {}),
                      onClick: () => restoreItem(item), disabled: anyBusy,
                    }, h(Icon, { name: 'restore', size: 14 }), busy === `restore:${item.sessionId}` ? '恢复中…' : '恢复'),
                    h('button', {
                      type: 'button', className: 'dsrb-btn',
                      style: Object.assign({}, S.btn, S.btnDanger, anyBusy ? S.btnDisabled : {}),
                      onClick: () => setConfirm({ type: 'delete', sessionId: item.sessionId }), disabled: anyBusy,
                    }, h(Icon, { name: 'close', size: 13 }), '彻底删除'),
                  ),
                ),
                confirm && confirm.type === 'delete' && confirm.sessionId === item.sessionId ? renderConfirm(
                  `永久删除「${item.title}」？与会话相关的日志和项目缓存将被移除，无法恢复。`,
                  item.live ? '该会话仍被占用，现在无法彻底删除。请关闭它并重启 DSH；如果已到期，自动清理会在之后完成。' : '共享附件会保留，以免影响其他会话。',
                  deleting, () => setConfirm(null), () => deleteItem(item), '确认永久删除',
                ) : null,
              );
            })),
        h('div', { style: S.footnote },
          h('span', null, '恢复后会回到原工作区；仍被占用的到期会话会在释放后自动完成清理。'),
          scheduler && scheduler.lastSweepAt ? h('span', null, `上次检查 ${formatShortDate(scheduler.lastSweepAt)}${scheduler.lastSweep && scheduler.lastSweep.deleted ? ` · 删除 ${scheduler.lastSweep.deleted} 个` : ''}${scheduler.lastSweep && scheduler.lastSweep.deferred ? ` · 延后 ${scheduler.lastSweep.deferred} 个` : ''}`) : null,
        ),
      );

      return h('div', { style: S.page },
        h('style', null, CSS),
        header,
        retentionSection,
        listCard,
      );
    }

    function SidebarRecycleBinIcon({ ctx }) {
      const [dragging, setDragging] = useState(false);
      const [busy, setBusy] = useState(false);
      const [compact, setCompact] = useState(false);
      const anchorRef = useRef(null);
      const depthRef = useRef(0);
      const busyRef = useRef(false);

      useEffect(() => {
        const anchor = anchorRef.current;
        if (!anchor) return undefined;
        const button = anchor.closest('button');
        const row = button ? button.parentElement : anchor.parentElement;
        if (!row) return undefined;
        row.setAttribute('data-dsh-rb-row', '');

        const onEnter = (event) => {
          if (!hasSessionDrag(event)) return;
          event.preventDefault();
          event.stopPropagation();
          depthRef.current += 1;
          if (!busyRef.current) setDragging(true);
        };
        const onOver = (event) => {
          if (!hasSessionDrag(event)) return;
          event.preventDefault();
          event.stopPropagation();
          const transfer = event.dataTransfer;
          if (transfer) {
            const allowed = String(transfer.effectAllowed || '').toLowerCase();
            try { transfer.dropEffect = allowed.includes('move') ? 'move' : 'copy'; } catch {}
          }
          if (!busyRef.current) setDragging(true);
        };
        const onLeave = (event) => {
          if (!hasSessionDrag(event)) return;
          depthRef.current = Math.max(0, depthRef.current - 1);
          if (depthRef.current === 0) setDragging(false);
        };
        const onDrop = (event) => {
          if (!hasSessionDrag(event)) return;
          event.preventDefault();
          event.stopPropagation();
          depthRef.current = 0;
          setDragging(false);
          if (busyRef.current) return;
          let sessionId = '';
          try { sessionId = String(event.dataTransfer.getData(SESSION_DRAG_TYPE) || '').trim(); } catch {}
          if (!sessionId) {
            showToast('没有读取到会话信息，请重新拖动一次', 'error');
            return;
          }
          busyRef.current = true;
          setBusy(true);
          request('/trash', { sessionId }).then((result) => {
            const title = result.item && result.item.title ? `「${result.item.title}」` : '';
            showToast(result.already ? '该会话已在回收站中' : `已移入回收站${title}`);
          }).catch((error) => {
            showToast(error && error.message ? error.message : '移入回收站失败，请重试', 'error');
          }).finally(() => {
            busyRef.current = false;
            setBusy(false);
          });
        };

        row.addEventListener('dragenter', onEnter);
        row.addEventListener('dragover', onOver);
        row.addEventListener('dragleave', onLeave);
        row.addEventListener('drop', onDrop);
        return () => {
          row.removeEventListener('dragenter', onEnter);
          row.removeEventListener('dragover', onOver);
          row.removeEventListener('dragleave', onLeave);
          row.removeEventListener('drop', onDrop);
          row.removeAttribute('data-dsh-rb-row');
          row.removeAttribute('data-dsh-rb-over');
          row.removeAttribute('data-dsh-rb-busy');
          row.removeAttribute('data-dsh-rb-compact');
          depthRef.current = 0;
        };
      }, []);

      useEffect(() => {
        const anchor = anchorRef.current;
        if (!anchor) return undefined;
        const button = anchor.closest('button');
        const row = button ? button.parentElement : anchor.parentElement;
        if (!row) return undefined;
        const update = () => {
          const width = row.getBoundingClientRect().width;
          setCompact(width > 0 && width < 160);
        };
        update();
        let observer = null;
        if (typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(update);
          observer.observe(row);
        } else {
          window.addEventListener('resize', update);
        }
        return () => {
          if (observer) observer.disconnect();
          else window.removeEventListener('resize', update);
        };
      }, []);

      useEffect(() => {
        const anchor = anchorRef.current;
        if (!anchor) return undefined;
        const button = anchor.closest('button');
        const row = button ? button.parentElement : anchor.parentElement;
        if (!row) return undefined;
        if (dragging) row.setAttribute('data-dsh-rb-over', '');
        else row.removeAttribute('data-dsh-rb-over');
        if (busy) row.setAttribute('data-dsh-rb-busy', '');
        else row.removeAttribute('data-dsh-rb-busy');
        if (compact) row.setAttribute('data-dsh-rb-compact', '');
        else row.removeAttribute('data-dsh-rb-compact');
        return () => {
          row.removeAttribute('data-dsh-rb-over');
          row.removeAttribute('data-dsh-rb-busy');
          row.removeAttribute('data-dsh-rb-compact');
        };
      }, [dragging, busy, compact]);

      return h('span', {
        ref: anchorRef,
        'data-dsh-recycle-bin-panel': '',
        role: 'img',
        'aria-label': busy ? '正在移入回收站' : dragging ? '松开鼠标将会话移入回收站' : '回收站',
        style: { position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%' },
      },
      h(Icon, { name: dragging ? 'archive' : 'trash', size: 18 }));
    }

    function RecycleBinPanel() {
      return h('div', {
        'data-dsh-recycle-bin-main': '',
        style: { width: '100%', height: '100%', overflowY: 'auto', boxSizing: 'border-box', padding: '24px 28px 48px' },
      }, h('div', { style: { width: '100%', maxWidth: '1040px', margin: '0 auto' } }, h(SettingsCard)));
    }

    function contribute(ctx, key, options, Component, what) {
      try {
        return ctx.slots.inject(key, () => {
          try {
            return ctx.slots.register(options, Component);
          } catch (error) {
            console.error(LOG, `could not register ${what}:`, error);
            return () => {};
          }
        });
      } catch (error) {
        console.error(LOG, `could not inject ${what}:`, error);
        return () => {};
      }
    }

    const inject = ['slots', 'contextMenus', 'uiSession', 'sessions'];

    function apply(ctx) {
      clientContext = ctx;
      ctx.effect(() => () => { if (clientContext === ctx) clientContext = null; }, 'dsh-recycle-bin-client-context');
      ctx.effect(() => {
        let style = document.getElementById('dsh-recycle-bin-styles');
        const owned = !style;
        if (!style) {
          style = document.createElement('style');
          style.id = 'dsh-recycle-bin-styles';
          document.head.appendChild(style);
        }
        style.textContent = CSS;
        return () => {
          if (owned && style.parentNode) style.parentNode.removeChild(style);
        };
      }, 'dsh-recycle-bin-styles');

      ctx.effect(
        () => contribute(ctx, 'main', { name: 'main', key: 'recycle-bin' }, RecycleBinPanel, 'main'),
        'dsh-recycle-bin-main',
      );
      ctx.effect(
        () => contribute(ctx, 'sidebar.panellist', { name: 'sidebar.panellist', id: 'recycle-bin', order: 900, label: '回收站' }, () => h(SidebarRecycleBinIcon, { ctx }), 'sidebar.panellist'),
        'dsh-recycle-bin-sidebar',
      );
      ctx.effect(
        () => contribute(ctx, 'settings.section', { name: 'settings.section', id: 'recycle-bin', order: 230, label: '回收站' }, SettingsCard, 'settings.section'),
        'dsh-recycle-bin-settings-section',
      );
      ctx.effect(
        () => contribute(ctx, 'shell.overlay', { name: 'shell.overlay', id: 'dsh-recycle-bin-confirm', order: 75 }, ConfirmOverlay, 'shell.overlay'),
        'dsh-recycle-bin-confirm-overlay',
      );

      ctx.effect(() => {
        const menus = ctx.contextMenus;
        if (!menus || typeof menus.register !== 'function') {
          console.warn(LOG, 'contextMenus service is unavailable; the recycle bin pages are still active');
          return () => {};
        }
        try {
          return menus.register({
            id: 'dsh-recycle-bin.session-actions',
            target: 'session',
            order: 650,
            resolve: (target) => {
              const sessionId = String(target.sessionId || '');
              const title = target.displayTitle || '未命名会话';
              const current = currentSessionId(ctx);
              const selected = Boolean(current && sessionId === current);
              const suffix = selected ? '（当前会话）' : '';
              return [
                {
                  id: 'move-to-trash',
                  label: `移入回收站${suffix}`,
                  icon: { key: 'workspace.delete' },
                  separatorBefore: true,
                  failureLabel: '移入回收站失败',
                  run: async () => {
                    try {
                      const result = await request('/trash', { sessionId, title });
                      notifyUser(menus, result.already ? '该会话已在回收站中' : '已移入回收站，可在左侧「回收站」中恢复', true);
                    } catch (error) {
                      notifyUser(menus, error && error.message ? error.message : '移入回收站失败，请重试', false);
                    }
                  },
                },
                {
                  id: 'delete-session-forever',
                  label: `删除…${suffix}`,
                  icon: { key: 'workspace.delete' },
                  danger: true,
                  failureLabel: '彻底删除失败',
                  run: async () => {
                    const accepted = await askConfirm({
                      title: '彻底删除这个会话？',
                      message: `确定要永久删除「${title}」吗？删除后无法恢复。`,
                      confirmText: '确认彻底删除',
                    });
                    if (!accepted) return;
                    try {
                      const result = await request('/delete-now', { sessionId, title });
                      const deletedTitle = result.title ? `「${result.title}」` : '';
                      notifyUser(menus, `已彻底删除${deletedTitle}`, true);
                    } catch (error) {
                      notifyUser(menus, error && error.message ? error.message : '彻底删除失败，请重试', false);
                    }
                  },
                },
              ];
            },
          });
        } catch (error) {
          console.error(LOG, 'could not register session context-menu action:', error);
          return () => {};
        }
      }, 'dsh-recycle-bin-context-menu');
    }

    return { inject, apply };
  },
});
