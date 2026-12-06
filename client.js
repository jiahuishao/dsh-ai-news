window.__ModuleLoader__.load({
  id: '@local/ai-news',
  factory(require) {
    'use strict'

    // React arrives from the page's own module table: no second copy is bundled
    // and no JSX transform is needed, so elements are built with `h`.
    const React = require('react')
    const { useCallback, useEffect, useMemo, useRef, useState } = React
    const h = React.createElement

    /** Dictionary namespace owned by this plugin. */
    const NS = 'ai-news'
    /** Main-panel key and sidebar entry id; the same string by design. */
    const PANEL_ID = 'ai-news'
    /** Host routes registered by `index.js`; every call is relative to it. */
    const API = '/dsh-news/api'

    const zh = {
      panel: 'AI 资讯',
      title: 'AI 资讯',
      intro: '从 AIbase 与第一财经采集的资讯，本地 SQLite 存储，随时离线翻阅。',
      search: '搜索标题或正文',
      refresh: '立即抓取',
      backfill: '补抓正文',
      backfillOk: '正文补抓完成：恢复 {fetched} 篇',
      backfillNone: '没有需要补抓的正文',
      backfillFail: '补抓失败',
      refreshing: '抓取中…',
      settings: '抓取设置',
      total: '共',
      unit: '条',
      all: '全部',
      loading: '正在读取资讯…',
      empty: '还没有资讯。点「立即抓取」从数据源拉取最新内容。',
      emptyFilter: '没有符合条件的资讯，换个关键词或分类试试。',
      retry: '重试',
      openSource: '原文',
      back: '返回列表',
      published: '发布',
      fetched: '抓取',
      author: '来源',
      tags: '标签',
      noBody: '这条资讯没有正文，点「原文」查看完整内容。',

      settingsTitle: '抓取设置',

      langZh: '中文',
      langEn: '英文',
      categories: '抓取分类',
      pageSize: '每次每分类条数',
      maxPages: '每个分类最多翻页',
      sources: '数据源',
      sourceAll: '全部来源',

      paused: '已暂停',
      sourceHint: '每个来源单独配置，暂停的来源不会被抓取。只采集有正文的文章，视频与图集不抓。',
      onlySection: '采集范围',
      interest: '感兴趣',
      interestMark: '标记为感兴趣',
      interestClear: '取消标记',
      interestMarked: '已标记为感兴趣',
      interestCleared: '已取消标记',
      interestOnly: '只看感兴趣',
      interestEmpty: '还没有标记任何新闻。点卡片右上角的 ☆ 把感兴趣的记下来。',
      interestAll: '全部',
      interestCount: '感兴趣',
      interestHint: '标记会连同时间一起记录，用于以后分析你的偏好。',
      interestStats: '兴趣分布',
      atLeastOne: '至少要保留一个启用的来源',
      openHome: '打开网站',
      autoFetch: '自动抓取',
      autoFetchHint: '插件启动时补抓一次，之后按间隔定时抓取。',
      interval: '抓取间隔',
      minutes: '分钟',
      off: '关闭',
      save: '保存',
      saving: '保存中…',
      cancel: '关闭',
      saved: '设置已保存',
      fetchOk: '抓取完成：新增 {inserted} 条，更新 {updated} 条',
      fetchFail: '抓取失败',
      fetchPartial: '部分来源失败：{detail}',
      never: '还没有抓取记录',
      lastFetch: '上次抓取',
      failed: '失败',

      category_1: '新闻资讯',
      category_2: '模型动态',
      category_3: '工具应用',
      category_4: '视频',
      category_5: 'API',
      category_6: 'AI日报',
      statToday: '今日',
      statTotal: '总计',
      more: '加载更多',

    }

    const en = {
      panel: 'AI news',
      title: 'AI news',
      intro: 'News collected from AIbase and Yicai, kept in a local SQLite file so it reads offline.',
      search: 'Search titles and bodies',
      refresh: 'Fetch now',
      backfill: 'Backfill bodies',
      backfillOk: 'Backfilled {fetched} article bodies',
      backfillNone: 'No missing bodies to backfill',
      backfillFail: 'Backfill failed',
      refreshing: 'Fetching…',
      settings: 'Fetch settings',
      total: 'Total',
      unit: 'items',
      all: 'All',
      loading: 'Reading the feed…',
      empty: 'Nothing stored yet. Press "Fetch now" to pull the latest from the source.',
      emptyFilter: 'No article matches these filters — try another keyword or category.',
      retry: 'Retry',
      openSource: 'Source',
      back: 'Back to list',
      published: 'Published',
      fetched: 'Fetched',
      author: 'Source',
      tags: 'Tags',
      noBody: 'This item has no stored body; open the source link for the full article.',

      settingsTitle: 'Fetch settings',

      langZh: 'Chinese',
      langEn: 'English',
      categories: 'Categories',
      pageSize: 'Items per category per page',
      maxPages: 'Max pages per category',
      sources: 'Sources',
      sourceAll: 'All sources',

      paused: 'Paused',
      sourceHint: 'Each source is configured on its own; a paused source is never fetched. Only written articles are collected, never video or picture stories.',
      onlySection: 'Section',
      interest: 'Interesting',
      interestMark: 'Mark as interesting',
      interestClear: 'Clear the mark',
      interestMarked: 'Marked as interesting',
      interestCleared: 'Mark cleared',
      interestOnly: 'Interesting only',
      interestEmpty: 'Nothing is marked yet — tap the ☆ on a card to keep it.',
      interestAll: 'All',
      interestCount: 'Interesting',
      interestHint: 'The mark is stored with its timestamp, for analysing your preferences later.',
      interestStats: 'Interest breakdown',
      atLeastOne: 'At least one source must stay enabled',
      openHome: 'Open site',
      autoFetch: 'Fetch automatically',
      autoFetchHint: 'Catch up at startup, then fetch on the interval.',
      interval: 'Interval',
      minutes: 'minutes',
      off: 'off',
      save: 'Save',
      saving: 'Saving…',
      cancel: 'Close',
      saved: 'Settings saved',
      fetchOk: 'Fetch finished: {inserted} new, {updated} refreshed',
      fetchFail: 'Fetch failed',
      fetchPartial: 'Some sources failed: {detail}',
      never: 'No fetch has run yet',
      lastFetch: 'Last fetch',
      failed: 'failed',


      category_1: 'News',
      category_2: 'Models',
      category_3: 'Tools',
      category_4: 'Videos',
      category_5: 'API',
      category_6: 'Daily digest',
      statToday: 'Today',
      statTotal: 'Stored',
      more: 'Load more',

    }

    const STYLE = `
.an-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  box-sizing: border-box;
  background:
    radial-gradient(900px 320px at 8% -12%, color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent), transparent 70%),
    var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 1.5;
}
.an-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  box-sizing: border-box;
  padding: calc(var(--dsh-frame-top-clearance, 0px) + 16px) 24px 12px;
  /* The desktop shell marks the strip above the page as a window drag region, and
     a drag region swallows mouse presses; the header opts out so its controls work. */
  -webkit-app-region: no-drag;
}
.an-head button,
.an-head input,
.an-head select,
.an-head a,
.an-head label {
  -webkit-app-region: no-drag;
}
.an-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  color: #fff;
  background: linear-gradient(145deg, color-mix(in srgb, var(--dsw-alias-brand-primary) 85%, #fff 15%), color-mix(in srgb, var(--dsw-alias-brand-primary) 75%, #000 25%));
  box-shadow: 0 2px 8px color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent);
}
.an-headtext {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.an-title {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  letter-spacing: -0.01em;
}
.an-intro {
  margin: 0;
  overflow: hidden;
  max-width: 48ch;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.an-total {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  flex: none;
  margin-left: auto;
  padding: 4px 10px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 80%, transparent);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.an-total b {
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 600;
}
.an-button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  box-sizing: border-box;
  height: 30px;
  padding: 0 12px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 9px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 85%, transparent);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
}
.an-button:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
}
.an-button:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.an-button:disabled {
  opacity: 0.5;
  cursor: default;
}
.an-button[data-primary='true'] {
  border-color: transparent;
  background: var(--dsw-alias-brand-primary);
  color: #fff;
}
.an-button[data-primary='true']:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 88%, #000 12%);
}
.an-button[data-ghost='true'] {
  height: 28px;
  padding: 0 9px;
  border-color: transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
}
.an-button[data-ghost='true']:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
  color: var(--dsw-alias-label-primary);
}
.an-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  box-sizing: border-box;
  padding: 0 24px 10px;
  -webkit-app-region: no-drag;
}
.an-tabs {
  display: inline-flex;
  gap: 2px;
  flex-wrap: wrap;
  padding: 2px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 70%, transparent);
}
.an-tab {
  padding: 3px 10px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease;
}
.an-tab:hover:not([data-active='true']) {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);
  color: var(--dsw-alias-label-primary);
}
.an-tab[data-active='true'] {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 13%, transparent);
  color: var(--dsw-alias-label-primary);
}
.an-tab:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.an-search {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: 1 1 200px;
  min-width: 160px;
  max-width: 360px;
}
.an-search svg {
  position: absolute;
  left: 9px;
  color: var(--dsw-alias-label-tertiary);
  pointer-events: none;
}
.an-input {
  box-sizing: border-box;
  width: 100%;
  height: 30px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 9px;
  background: color-mix(in srgb, var(--dsw-alias-bg-base) 70%, transparent);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
}
.an-search .an-input {
  padding-left: 30px;
}
.an-input:focus {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, transparent);
  outline: 2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, transparent);
  outline-offset: 0;
}
.an-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  box-sizing: border-box;
  padding: 0 24px 10px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
}
.an-status b {
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
}
.an-dot {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.5;
}
.an-notice {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  box-sizing: border-box;
  margin: 0 24px 10px;
  padding: 8px 11px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  font-size: 12px;
}
.an-notice[data-kind='error'] {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent);
  color: var(--dsw-alias-state-error-primary);
}
.an-notice[data-kind='ok'] {
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 38%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 9%, transparent);
  color: var(--dsw-alias-label-primary);
}
.an-notice span {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}
.an-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  box-sizing: border-box;
  padding: 0 24px 24px;
  scrollbar-gutter: stable;
}
.an-list {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  align-items: stretch;
}
/* Three columns need room for the title to breathe; the widths where that stops
   being true fall back to two and then one rather than squeezing words to a stack. */
@media (max-width: 1080px) {
  .an-list { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 720px) {
  .an-list { grid-template-columns: minmax(0, 1fr); }
}
.an-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  box-sizing: border-box;
  height: 100%;
  padding: 12px 13px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 78%, transparent);
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease;
}
/* A marked card keeps a visible edge so the column reads at a glance. */
.an-card[data-marked='true'] {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, var(--dsw-alias-bg-layer-1));
}
.an-card:hover {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1));
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 96%, transparent);
}
.an-card:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.an-cardmain {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  flex: 1 1 auto;
}
.an-cardtitle {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.an-cardsummary {
  margin: 0;
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.an-cardmeta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.an-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 11%, transparent);
  color: color-mix(in srgb, var(--dsw-alias-brand-primary) 82%, var(--dsw-alias-label-primary));
  font-size: 10.5px;
  font-weight: 500;
  white-space: nowrap;
}
.an-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 10.5px;
  white-space: nowrap;
}
/* In the grid the picture is a banner across the card top, not a side thumbnail. */
.an-thumb {
  order: -1;
  width: 100%;
  height: 104px;
  margin: -2px 0 0;
  border-radius: 9px;
  object-fit: cover;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);
}
.an-cardhead {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}
.an-cardhead .an-cardtitle {
  flex: 1 1 auto;
  min-width: 0;
}
.an-star {
  flex: none;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  transition: color 140ms ease, background 140ms ease;
}
.an-star:hover {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent);
  color: var(--dsw-alias-brand-primary);
}
.an-star-on {
  color: color-mix(in srgb, var(--dsw-alias-brand-primary) 88%, #f5a623);
}
.an-star:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.an-flag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  padding: 4px 10px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 140ms ease, color 140ms ease, background 140ms ease;
}
.an-flag:hover {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 40%, var(--dsw-alias-border-l1));
  color: var(--dsw-alias-brand-primary);
}
.an-flag-on {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent);
  color: color-mix(in srgb, var(--dsw-alias-brand-primary) 88%, #f5a623);
}
.an-flag:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.an-flagcount {
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.an-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  margin: 48px auto;
  max-width: 380px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12.5px;
  text-align: center;
}
.an-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 28px 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}
.an-more {
  display: flex;
  justify-content: center;
  padding: 12px 0 4px;
}
.an-reader {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 760px;
  box-sizing: border-box;
  padding: 4px 0 24px;
}
.an-readerbar {
  display: flex;
  align-items: center;
  gap: 8px;
}
.an-readertitle {
  margin: 0;
  font-size: 19px;
  font-weight: 650;
  line-height: 1.4;
  letter-spacing: -0.01em;
  overflow-wrap: anywhere;
}
.an-readermeta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.an-article {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13.5px;
  line-height: 1.85;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.an-lede {
  margin: 0;
  padding: 10px 12px;
  border-left: 2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, transparent);
  border-radius: 0 8px 8px 0;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, transparent);
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  line-height: 1.7;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.an-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  padding: 24px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 32%, transparent);
  -webkit-backdrop-filter: blur(2px);
  backdrop-filter: blur(2px);
  animation: an-fade 120ms ease-out;
}
.an-dialog {
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-sizing: border-box;
  width: min(460px, 100%);
  max-height: min(640px, calc(100vh - 48px));
  overflow-y: auto;
  padding: 18px 20px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 14px;
  background: var(--dsw-alias-bg-base);
  box-shadow: 0 18px 48px color-mix(in srgb, var(--dsw-alias-label-primary) 22%, transparent);
}
.an-dialogtitle {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
}
.an-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.an-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  font-weight: 500;
}
.an-hint {
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
}
.an-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.an-checks {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.an-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  cursor: pointer;
  user-select: none;
}
.an-check[data-on='true'] {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent);
  color: var(--dsw-alias-label-primary);
}
.an-check input {
  margin: 0;
  accent-color: var(--dsw-alias-brand-primary);
}
.an-select {
  box-sizing: border-box;
  height: 30px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 9px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
}
.an-switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.an-switch input {
  margin: 0;
  width: 15px;
  height: 15px;
  accent-color: var(--dsw-alias-brand-primary);
}
.an-dialogrow {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 2px;
}
.an-fieldset {
  display: flex;
  flex-direction: column;
  gap: 8px;
  box-sizing: border-box;
  margin: 0;
  padding: 10px 12px 12px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 11px;
}
.an-fieldset[data-off='true'] {
  opacity: 0.62;
}
.an-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 0 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  font-weight: 600;
}
.an-pill {
  padding: 1px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-label-tertiary) 16%, transparent);
  color: var(--dsw-alias-label-tertiary);
  font-size: 10.5px;
  font-weight: 500;
}
.an-link {
  margin-left: auto;
  color: var(--dsw-alias-label-tertiary);
  font-size: 10.5px;
  font-weight: 500;
  text-decoration: none;
}
.an-link:hover {
  color: var(--dsw-alias-brand-primary);
  text-decoration: underline;
}
.an-hint-warn {
  color: color-mix(in srgb, #d97706 82%, var(--dsw-alias-label-primary));
}
.an-spin {
  animation: an-rotate 900ms linear infinite;
}
@keyframes an-rotate {
  to { transform: rotate(360deg); }
}
@keyframes an-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .an-root * {
    transition-duration: 1ms !important;
    animation-duration: 1ms !important;
    animation-iteration-count: 1 !important;
  }
}
`

    /** Marker attribute keeping the stylesheet single-instance in the document. */
    const STYLE_ATTR = 'data-dsh-ainews-style'

    /** When a story went out, in the reader's own clock. */
    const TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })

    /** Render an epoch-millisecond stamp; an absent stamp renders as an em dash. */
    function formatTime(value) {
      return typeof value === 'number' && Number.isFinite(value) ? TIME_FORMAT.format(new Date(value)) : '—'
    }

    /**
     * "3 小时前" instead of an absolute stamp for anything from the last two days,
     * where the exact minute matters less than the distance from now.
     */
    function relativeTime(value, locale) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return ''
      const delta = Date.now() - value
      if (delta < 0) return ''
      const minutes = Math.floor(delta / 60000)
      if (minutes < 1) return locale === 'en' ? 'just now' : '刚刚'
      if (minutes < 60) return locale === 'en' ? `${minutes} min ago` : `${minutes} 分钟前`
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return locale === 'en' ? `${hours} h ago` : `${hours} 小时前`
      const days = Math.floor(hours / 24)
      if (days < 2) return locale === 'en' ? 'yesterday' : '昨天'
      return formatTime(value)
    }

    /** Read the page language from the document, which the shell keeps in sync. */
    function detectLocale() {
      return typeof document !== 'undefined' && document.documentElement.lang?.startsWith('en') ? 'en' : 'zh'
    }

    /**
     * The label of one item's section.
     *
     * `categoryLabel` is written by the adapter that knew the source's sections, so
     * it is the only correct label across two publishers whose numeric category ids
     * overlap (aibase 1 is 新闻, yicai 1 does not exist). The dictionary key is kept as
     * a fallback for a row stored before that column existed.
     */
    function categoryText(item, t) {
      if (typeof item.categoryLabel === 'string' && item.categoryLabel !== '') return item.categoryLabel
      const key = `category_${item.category}`
      const text = t(key)
      return text === key ? String(item.category) : text
    }

    /** The publisher's short name, as stored on the item. */
    function sourceText(item) {
      return typeof item.sourceName === 'string' && item.sourceName !== '' ? item.sourceName : item.source
    }

    /** Strip a summary down to one clean line for a card. */
    function plainSummary(text) {
      if (typeof text !== 'string') return ''
      return text.replace(/\s+/g, ' ').trim()
    }

    /** Send one request to the Host half and unwrap its JSON envelope. */
    async function call(method, path, body) {
      const init = { method, headers: {} }
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = JSON.stringify(body)
      }
      const response = await fetch(API + path, init)
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new Error(`${method} ${path} → HTTP ${response.status}`)
      }
      if (payload.ok !== true) throw new Error(payload.error ?? `HTTP ${response.status}`)
      return payload
    }

    /** Sidebar glyph: a feed paper with a spark, drawn inline so no icon package ships. */
    function NewsIcon({ size }) {
      return h('svg', {
        width: size ?? 18,
        height: size ?? 18,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        focusable: 'false',
      },
        h('rect', {
          x: 2.1, y: 2.1, width: 9.4, height: 11.8, rx: 1.9,
          stroke: 'currentColor', strokeWidth: 1.25, opacity: 0.6,
        }),
        h('path', {
          d: 'M4.4 5.4h4.8M4.4 7.9h4.8M4.4 10.4h3',
          stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round', opacity: 0.55,
        }),
        h('path', {
          d: 'M12.2 1.1v3.4M10.5 2.8h3.4',
          stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round',
        }),
      )
    }

    function IconRefresh({ size }) {
      return h('svg', {
        width: size ?? 13, height: size ?? 13, viewBox: '0 0 16 16', fill: 'none',
        'aria-hidden': 'true', focusable: 'false',
      },
        h('path', {
          d: 'M13.4 8a5.4 5.4 0 1 1-1.8-4.05',
          stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M13.6 1.9v3.1h-3.1',
          stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    function IconSearch({ size }) {
      return h('svg', {
        width: size ?? 13, height: size ?? 13, viewBox: '0 0 16 16', fill: 'none',
        'aria-hidden': 'true', focusable: 'false',
      },
        h('circle', { cx: 7, cy: 7, r: 4.4, stroke: 'currentColor', strokeWidth: 1.4 }),
        h('path', { d: 'M10.4 10.4 14 14', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
      )
    }

    function IconSliders({ size }) {
      return h('svg', {
        width: size ?? 13, height: size ?? 13, viewBox: '0 0 16 16', fill: 'none',
        'aria-hidden': 'true', focusable: 'false',
      },
        h('path', { d: 'M2.4 4.6h11.2M2.4 8h11.2M2.4 11.4h11.2', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('circle', { cx: 5.6, cy: 4.6, r: 1.5, fill: 'var(--dsw-alias-bg-base)', stroke: 'currentColor', strokeWidth: 1.3 }),
        h('circle', { cx: 10.6, cy: 8, r: 1.5, fill: 'var(--dsw-alias-bg-base)', stroke: 'currentColor', strokeWidth: 1.3 }),
        h('circle', { cx: 7.2, cy: 11.4, r: 1.5, fill: 'var(--dsw-alias-bg-base)', stroke: 'currentColor', strokeWidth: 1.3 }),
      )
    }

    function IconBack({ size }) {
      return h('svg', {
        width: size ?? 13, height: size ?? 13, viewBox: '0 0 16 16', fill: 'none',
        'aria-hidden': 'true', focusable: 'false',
      },
        h('path', {
          d: 'M9.8 3.4 5.2 8l4.6 4.6',
          stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    function IconExternal({ size }) {
      return h('svg', {
        width: size ?? 12, height: size ?? 12, viewBox: '0 0 16 16', fill: 'none',
        'aria-hidden': 'true', focusable: 'false',
      },
        h('path', {
          d: 'M6.2 3.2h6.6v6.6',
          stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M12.8 3.2 6.9 9.1',
          stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M11.4 9.6v2.2a1.2 1.2 0 0 1-1.2 1.2H4.2A1.2 1.2 0 0 1 3 11.8V5.8a1.2 1.2 0 0 1 1.2-1.2h2.2',
          stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round',
        }),
      )
    }

    function IconSpinner({ size }) {
      return h('svg', {
        className: 'an-spin',
        width: size ?? 13, height: size ?? 13, viewBox: '0 0 16 16', fill: 'none',
        'aria-hidden': 'true', focusable: 'false',
      },
        h('circle', { cx: 8, cy: 8, r: 5.6, stroke: 'currentColor', strokeWidth: 1.6, opacity: 0.25 }),
        h('path', {
          d: 'M13.6 8A5.6 5.6 0 0 0 8 2.4',
          stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round',
        }),
      )
    }

    /** One card in the feed. */
    function NewsCard({ item, t, onOpen, onToggleInterest, index }) {
      const summary = plainSummary(item.summary) || plainSummary(item.subtitle)
      const opened = () => onOpen(item.id)
      const marked = item.interestAt !== null && item.interestAt !== undefined
      // The button sits inside the card, which is itself a button-like region, so it
      // has to stop both the click and the keyboard event from opening the article.
      const toggle = (event) => {
        event.preventDefault()
        event.stopPropagation()
        onToggleInterest(item, !marked)
      }
      return h('article', {
        className: 'an-card',
        role: 'button',
        tabIndex: 0,
        'data-marked': marked ? 'true' : 'false',
        'aria-label': item.title,
        onClick: opened,
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            opened()
          }
        },
      },
        h('div', { className: 'an-cardhead' },
          h('h2', { className: 'an-cardtitle' }, item.title),
          h('button', {
            type: 'button',
            className: marked ? 'an-star an-star-on' : 'an-star',
            title: marked ? t('interestClear') : t('interestMark'),
            'aria-label': marked ? t('interestClear') : t('interestMark'),
            'aria-pressed': marked ? 'true' : 'false',
            onClick: toggle,
            onKeyDown: (event) => { event.stopPropagation() },
          }, marked ? '★' : '☆'),
        ),
        h('div', { className: 'an-cardmain' },
          summary === '' ? null : h('p', { className: 'an-cardsummary' }, summary),
          h('div', { className: 'an-cardmeta' },
            h('span', { className: 'an-chip' }, categoryText(item, t)),
            h('span', { title: formatTime(item.publishedAt) }, relativeTime(item.publishedAt, detectLocale())),
            h('span', null, sourceText(item)),
            item.channel === '' ? null : h('span', null, item.channel),
            item.tags.slice(0, 3).map((tag, tagIndex) => h('span', {
              className: 'an-tag',
              key: `${item.id}-tag-${tagIndex}`,
            }, tag)),
          ),
        ),
        item.thumb === '' ? null : h('img', {
          className: 'an-thumb',
          src: item.thumb,
          alt: '',
          loading: 'lazy',
          referrerPolicy: 'no-referrer',
          onError: (event) => { event.currentTarget.style.display = 'none' },
        }),
      )
    }

    /** Full article view; fetched on open so the list stays light. */
    function ArticleReader({ id, t, onBack }) {
      const [item, setItem] = useState(null)
      const [phase, setPhase] = useState('loading')
      const [error, setError] = useState(null)
      const mounted = useRef(true)
      useEffect(() => () => { mounted.current = false }, [])

      useEffect(() => {
        setPhase('loading')
        void call('GET', `/items?id=${encodeURIComponent(id)}`).then((payload) => {
          if (!mounted.current) return
          setItem(payload.item)
          setPhase('ready')
        }).catch((failure) => {
          if (!mounted.current) return
          setError(String(failure.message ?? failure))
          setPhase('failed')
        })
      }, [id])

      const back = h('button', {
        type: 'button',
        className: 'an-button',
        'data-ghost': 'true',
        onClick: onBack,
      }, h(IconBack, { size: 13 }), t('back'))

      if (phase === 'loading') {
        return h('div', { className: 'an-reader' },
          h('div', { className: 'an-readerbar' }, back),
          h('div', { className: 'an-loading' }, h(IconSpinner, { size: 14 }), t('loading')),
        )
      }

      if (phase === 'failed') {
        return h('div', { className: 'an-reader' },
          h('div', { className: 'an-readerbar' }, back),
          h('div', { className: 'an-notice', 'data-kind': 'error' }, h('span', null, error)),
        )
      }

      const body = typeof item.contentText === 'string' && item.contentText.trim() !== ''
        ? item.contentText.trim()
        : ''

      return h('div', { className: 'an-reader' },
        h('div', { className: 'an-readerbar' },
          back,
          h('a', {
            className: 'an-button',
            'data-ghost': 'true',
            href: item.url,
            target: '_blank',
            rel: 'noreferrer noopener',
          }, h(IconExternal, { size: 12 }), t('openSource')),
        ),
        h('h1', { className: 'an-readertitle' }, item.title),
        h('div', { className: 'an-readermeta' },
          h('span', { className: 'an-chip' }, categoryText(item, t)),
          h('span', null, `${t('published')} ${formatTime(item.publishedAt)}`),
          h('span', null, `${t('author')} ${sourceText(item)}`),
          h('span', null, `${t('fetched')} ${formatTime(item.fetchedAt)}`),
        ),
        item.tags.length === 0 ? null : h('div', { className: 'an-cardmeta' },
          h('span', null, `${t('tags')}:`),
          item.tags.map((tag, tagIndex) => h('span', { className: 'an-tag', key: `tag-${tagIndex}` }, tag)),
        ),
        item.summary === '' ? null : h('p', { className: 'an-lede' }, item.summary),
        body === ''
          ? h('div', { className: 'an-notice', 'data-kind': 'ok' }, h('span', null, t('noBody')))
          : h('p', { className: 'an-article' }, body),
      )
    }

    /**
     * Settings dialog: each source configured on its own, plus the shared schedule.
     *
     * The two publishers are configured independently because their sections and
     * paging differ (AIbase takes a language and caps pages at 10, 第一财经 mixes six
     * `NewsType`s in one feed and costs a request per body), so one flat form would
     * have to lie about at least one of them.
     * @param props - `t`, `settings`, `sources` descriptors, `busy`, `onSave`, `onClose`.
     * @returns the modal.
     */
    function SettingsDialog({ t, settings, sources, busy, onSave, onClose }) {
      const [draft, setDraft] = useState(() => ({
        autoFetch: settings.autoFetch,
        intervalMinutes: settings.intervalMinutes,
        sources: Object.fromEntries(Object.entries(settings.sources).map(([id, entry]) => [
          id,
          { ...entry, categories: [...entry.categories] },
        ])),
      }))
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape') { event.preventDefault(); onClose() }
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
      }, [onClose])

      const patch = (id, fields) => setDraft((current) => ({
        ...current,
        sources: { ...current.sources, [id]: { ...current.sources[id], ...fields } },
      }))

      const toggleCategory = (id, categoryId) => setDraft((current) => {
        const entry = current.sources[id]
        const on = entry.categories.includes(categoryId)
          ? entry.categories.filter((value) => value !== categoryId)
          : [...entry.categories, categoryId].sort((a, b) => a - b)
        return { ...current, sources: { ...current.sources, [id]: { ...entry, categories: on } } }
      })

      const enabledCount = sources.filter((entry) => draft.sources[entry.id]?.enabled === true).length
      const blocked = sources.some((entry) => (draft.sources[entry.id]?.categories.length ?? 0) === 0)
      const english = detectLocale() === 'en'

      return h('div', {
        className: 'an-overlay',
        onMouseDown: (event) => { if (event.target === event.currentTarget) onClose() },
      },
        h('div', { className: 'an-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('settingsTitle') },
          h('h2', { className: 'an-dialogtitle' }, t('settingsTitle')),
          h('span', { className: 'an-hint' }, t('sourceHint')),

          sources.map((descriptor) => {
            const entry = draft.sources[descriptor.id]
            if (entry === undefined) return null
            return h('fieldset', { className: 'an-fieldset', key: `src-${descriptor.id}`, 'data-off': entry.enabled ? 'false' : 'true' },
              h('legend', { className: 'an-legend' },
                h('label', { className: 'an-switch' },
                  h('input', {
                    type: 'checkbox',
                    checked: entry.enabled,
                    onChange: (event) => patch(descriptor.id, { enabled: event.currentTarget.checked }),
                  }),
                  english ? descriptor.en ?? descriptor.name : descriptor.name,
                ),
                entry.enabled ? null : h('span', { className: 'an-pill' }, t('paused')),
                h('a', {
                  className: 'an-link',
                  href: descriptor.home,
                  target: '_blank',
                  rel: 'noreferrer noopener',
                }, t('openHome')),
              ),
              entry.lang === undefined
                ? null
                : h('div', { className: 'an-row' },
                  h('label', { className: 'an-check', 'data-on': entry.lang === 'zh' ? 'true' : 'false' },
                    h('input', {
                      type: 'radio',
                      name: `an-lang-${descriptor.id}`,
                      checked: entry.lang === 'zh',
                      onChange: () => patch(descriptor.id, { lang: 'zh' }),
                    }),
                    t('langZh'),
                  ),
                  h('label', { className: 'an-check', 'data-on': entry.lang === 'en' ? 'true' : 'false' },
                    h('input', {
                      type: 'radio',
                      name: `an-lang-${descriptor.id}`,
                      checked: entry.lang === 'en',
                      onChange: () => patch(descriptor.id, { lang: 'en' }),
                    }),
                    t('langEn'),
                  ),
                ),
              // A source that collects one section has nothing to choose: the plugin
              // only keeps written articles, so the section is stated rather than
              // offered as a single checkbox the user could uncheck into an empty feed.
              descriptor.categories.length === 1
                ? h('span', { className: 'an-hint' },
                  `${t('onlySection')}: ${english ? descriptor.categories[0].en : descriptor.categories[0].zh}`)
                : h('div', { className: 'an-checks' },
                  descriptor.categories.map((category) => h('label', {
                    className: 'an-check',
                    'data-on': entry.categories.includes(category.id) ? 'true' : 'false',
                    key: `cat-${descriptor.id}-${category.id}`,
                  },
                    h('input', {
                      type: 'checkbox',
                      checked: entry.categories.includes(category.id),
                      onChange: () => toggleCategory(descriptor.id, category.id),
                    }),
                    english ? category.en : category.zh,
                  )),
                ),
              h('div', { className: 'an-row' },
                h('label', { className: 'an-field', style: { flex: '1 1 140px' } },
                  h('span', { className: 'an-label' }, t('pageSize')),
                  h('select', {
                    className: 'an-select',
                    value: String(entry.pageSize),
                    onChange: (event) => patch(descriptor.id, { pageSize: Number(event.currentTarget.value) }),
                  }, [10, 20, 30, 50].map((size) => h('option', { value: String(size), key: `ps-${size}` }, String(size)))),
                ),
                h('label', { className: 'an-field', style: { flex: '1 1 140px' } },
                  h('span', { className: 'an-label' }, t('maxPages')),
                  h('select', {
                    className: 'an-select',
                    value: String(entry.maxPages),
                    onChange: (event) => patch(descriptor.id, { maxPages: Number(event.currentTarget.value) }),
                  }, [1, 2, 3, 5, 10].map((pages) => h('option', { value: String(pages), key: `mp-${pages}` }, String(pages)))),
                ),
              ),
            )
          }),

          h('div', { className: 'an-field' },
            h('label', { className: 'an-switch' },
              h('input', {
                type: 'checkbox',
                checked: draft.autoFetch,
                onChange: (event) => setDraft({ ...draft, autoFetch: event.currentTarget.checked }),
              }),
              t('autoFetch'),
            ),
            h('span', { className: 'an-hint' }, t('autoFetchHint')),
          ),
          draftsInterval(draft, t, (value) => setDraft({ ...draft, intervalMinutes: value })),
          enabledCount === 0 ? h('span', { className: 'an-hint an-hint-warn' }, t('atLeastOne')) : null,
          blocked ? h('span', { className: 'an-hint an-hint-warn' }, t('categories')) : null,
          h('div', { className: 'an-dialogrow' },
            h('button', { type: 'button', className: 'an-button', onClick: onClose }, t('cancel')),
            h('button', {
              type: 'button',
              className: 'an-button',
              'data-primary': 'true',
              disabled: busy || enabledCount === 0 || blocked,
              onClick: () => onSave({
                autoFetch: draft.autoFetch,
                intervalMinutes: draft.intervalMinutes,
                sources: draft.sources,
              }),
            }, busy ? t('saving') : t('save')),
          ),
        ),
      )
    }

    /** The interval row, kept separate so the dialog body stays readable. */
    function draftsInterval(draft, t, onChange) {
      const options = [0, 10, 30, 60, 180, 360, 720]
      return h('label', { className: 'an-field' },
        h('span', { className: 'an-label' }, t('interval')),
        h('select', {
          className: 'an-select',
          value: String(draft.intervalMinutes),
          disabled: !draft.autoFetch,
          onChange: (event) => onChange(Number(event.currentTarget.value)),
        }, options.map((value) => h('option', { value: String(value), key: `iv-${value}` },
          value === 0 ? t('off') : `${value} ${t('minutes')}`))),
      )
    }

    /**
     * The panel: filters over the stored feed, the list, a reader, and settings.
     * @param props - `t`, the translation function bound to this namespace.
     * @returns the news page.
     */
    function NewsView({ t }) {
      const [items, setItems] = useState([])
      const [total, setTotal] = useState(0)
      const [stats, setStats] = useState(null)
      const [settings, setSettings] = useState(null)
      const [sources, setSources] = useState([])
      const [fetchState, setFetchState] = useState({ running: false, lastError: null, lastRun: null })
      const [phase, setPhase] = useState('loading')
      const [error, setError] = useState(null)
      const [notice, setNotice] = useState(null)
      const [keyword, setKeyword] = useState('')
      const [search, setSearch] = useState('')
      const [source, setSource] = useState('')
      const [category, setCategory] = useState(0)
      const [interestOnly, setInterestOnly] = useState(false)
      const [interest, setInterest] = useState(null)
      const [limit, setLimit] = useState(50)
      const [openId, setOpenId] = useState(null)
      const [showSettings, setShowSettings] = useState(false)
      const [busy, setBusy] = useState(false)
      const [saving, setSaving] = useState(false)
      const mounted = useRef(true)

      useEffect(() => () => { mounted.current = false }, [])

      // Debounce the search box: a keystroke should not query SQLite per character.
      useEffect(() => {
        const handle = setTimeout(() => setSearch(keyword.trim()), 250)
        return () => clearTimeout(handle)
      }, [keyword])

      const load = useCallback(async (options = {}) => {
        const quiet = options.quiet === true
        if (!quiet) setPhase((current) => (current === 'ready' ? 'ready' : 'loading'))
        try {
          const query = new URLSearchParams({
            limit: String(limit),
            offset: '0',
          })
          if (source !== '') query.set('source', source)
          if (category !== 0) query.set('category', String(category))
          if (search !== '') query.set('keyword', search)
          if (interestOnly) query.set('interest', 'marked')
          const payload = await call('GET', `/state?${query.toString()}`)
          if (!mounted.current) return
          setItems(payload.items)
          setTotal(payload.total)
          setStats(payload.stats)
          setSettings(payload.settings)
          setSources(payload.sources)
          setFetchState(payload.fetch)
          setInterest(payload.interest ?? null)
          setError(null)
          setPhase('ready')
        } catch (failure) {
          if (!mounted.current) return
          setError(String(failure.message ?? failure))
          setPhase('failed')
        }
      }, [source, category, search, limit, interestOnly])

      useEffect(() => { void load() }, [load])

      // A filter that outlived its source (the source was paused) would hide the list
      // behind an empty result, so the filter resets with the source.
      useEffect(() => {
        if (source !== '' && sources.length > 0 && !sources.some((entry) => entry.id === source)) {
          setSource('')
          setCategory(0)
        }
      }, [source, sources])

      // The agent can fetch through the `ai_news` tool while this panel is open, so
      // a window regaining focus refreshes quietly instead of showing a stale list.
      useEffect(() => {
        const refresh = () => {
          if (document.visibilityState !== 'visible') return
          void load({ quiet: true })
        }
        window.addEventListener('focus', refresh)
        document.addEventListener('visibilitychange', refresh)
        return () => {
          window.removeEventListener('focus', refresh)
          document.removeEventListener('visibilitychange', refresh)
        }
      }, [load])

      const runFetch = useCallback(async () => {
        setBusy(true)
        setNotice(null)
        try {
          const payload = await call('POST', '/fetch', {})
          if (!mounted.current) return
          const run = payload.run
          const failed = (run.sources ?? []).filter((entry) => entry.ok !== true)
          const detail = failed.map((entry) => `${entry.source}: ${entry.error || '—'}`).join('; ')
          if (run.ok) {
            const summary = t('fetchOk').replace('{inserted}', String(run.inserted)).replace('{updated}', String(run.updated))
            setNotice(failed.length === 0
              ? { kind: 'ok', text: summary }
              : { kind: 'error', text: `${summary} · ${t('fetchPartial').replace('{detail}', detail)}` })
          } else {
            setNotice({ kind: 'error', text: `${t('fetchFail')}: ${detail || run.error || '—'}` })
          }
          await load({ quiet: true })
        } catch (failure) {
          if (mounted.current) setNotice({ kind: 'error', text: `${t('fetchFail')}: ${String(failure.message ?? failure)}` })
        } finally {
          if (mounted.current) setBusy(false)
        }
      }, [load, t])

      // The star updates in place instead of reloading the list: a reload would lose
      // the scroll position every time a story is marked, which is the opposite of
      // what a quick triage pass needs.
      const toggleInterest = useCallback(async (item, next) => {
        const previous = item.interestAt
        setItems((current) => current.map((entry) => (entry.id === item.id
          ? { ...entry, interestAt: next ? Date.now() : null }
          : entry)))
        try {
          const payload = await call('POST', '/interest', { id: item.id, marked: next })
          if (!mounted.current) return
          setInterest(payload.interest ?? null)
          setNotice({ kind: 'ok', text: next ? t('interestMarked') : t('interestCleared') })
        } catch (failure) {
          if (!mounted.current) return
          // Put the old value back so the star does not claim a state the database
          // does not have.
          setItems((current) => current.map((entry) => (entry.id === item.id
            ? { ...entry, interestAt: previous }
            : entry)))
          setNotice({ kind: 'error', text: String(failure.message ?? failure) })
        }
      }, [t])

      // A body that failed once is retried automatically on later runs, but a
      // backlog (an old import, a day the source was flaky) is drained on demand:
      // this walks every stored article whose text is still missing.
      const runBackfill = useCallback(async () => {
        setBusy(true)
        setNotice(null)
        try {
          const payload = await call('POST', '/backfill', {})
          if (!mounted.current) return
          setNotice({
            kind: payload.fetched > 0 ? 'ok' : 'ok',
            text: payload.fetched > 0
              ? t('backfillOk').replace('{fetched}', String(payload.fetched))
              : t('backfillNone'),
          })
          await load({ quiet: true })
        } catch (failure) {
          if (mounted.current) setNotice({ kind: 'error', text: `${t('backfillFail')}: ${String(failure.message ?? failure)}` })
        } finally {
          if (mounted.current) setBusy(false)
        }
      }, [load, t])

      const saveSettings = useCallback(async (patch) => {
        setSaving(true)
        try {
          const payload = await call('POST', '/settings', patch)
          if (!mounted.current) return
          setSettings(payload.settings)
          setShowSettings(false)
          setNotice({ kind: 'ok', text: t('saved') })
          await load({ quiet: true })
        } catch (failure) {
          if (mounted.current) setNotice({ kind: 'error', text: String(failure.message ?? failure) })
        } finally {
          if (mounted.current) setSaving(false)
        }
      }, [load, t])

      // Section ids collide between publishers (both number from their own catalogue),
      // so a category filter is only offered once one source is chosen.
      const activeCategories = useMemo(() => {
        if (source === '') return []
        return sources.find((entry) => entry.id === source)?.categories ?? []
      }, [source, sources])

      const lastRun = fetchState.lastRun
      const statusLine = useMemo(() => {
        const parts = []
        if (stats !== null) {
          parts.push({ key: 'stored', text: `${t('statTotal')} ${stats.total}` })
          parts.push({ key: 'today', text: `${t('statToday')} ${stats.today}` })
        }
        if (lastRun === null) {
          parts.push({ key: 'never', text: t('never') })
        } else {
          parts.push({ key: 'last', text: `${t('lastFetch')} ${relativeTime(lastRun.finishedAt ?? lastRun.startedAt, detectLocale()) || formatTime(lastRun.startedAt)}` })
          if (!lastRun.ok) parts.push({ key: 'failed', text: t('failed'), bad: true })
        }
        return parts
      }, [stats, lastRun, t])

      const showNotice = notice ?? (fetchState.lastError !== null && fetchState.lastError !== ''
        ? { kind: 'error', text: fetchState.lastError }
        : null)

      const visible = useMemo(() => (items.length > total ? items.slice(0, total) : items), [items, total])

      return h('div', { className: 'an-root' },
        h('style', { [STYLE_ATTR]: '1' }, STYLE),
        h('header', { className: 'an-head' },
          h('span', { className: 'an-badge' }, h(NewsIcon, { size: 18 })),
          h('div', { className: 'an-headtext' },
            h('h1', { className: 'an-title' }, t('title')),
            h('p', { className: 'an-intro' }, t('intro')),
          ),
          h('button', {
            type: 'button',
            className: 'an-button',
            'data-ghost': 'true',
            onClick: () => setShowSettings(true),
            disabled: settings === null,
          }, h(IconSliders, { size: 13 }), t('settings')),
          h('button', {
            type: 'button',
            className: 'an-button',
            'data-ghost': 'true',
            disabled: busy || fetchState.running,
            title: t('backfill'),
            onClick: () => void runBackfill(),
          }, t('backfill')),
          h('button', {
            type: 'button',
            className: 'an-button',
            'data-primary': 'true',
            disabled: busy || fetchState.running,
            onClick: () => void runFetch(),
          }, busy || fetchState.running ? h(IconSpinner, { size: 13 }) : h(IconRefresh, { size: 13 }),
            busy || fetchState.running ? t('refreshing') : t('refresh')),
          h('span', { className: 'an-total' },
            h('span', null, t('total')),
            h('b', null, String(total)),
            h('span', null, t('unit')),
          ),
        ),
        openId !== null
          ? null
          : h('div', { className: 'an-toolbar' },
            h('div', { className: 'an-tabs', role: 'group', 'aria-label': t('sources') },
              h('button', {
                type: 'button',
                className: 'an-tab',
                'data-active': source === '' ? 'true' : undefined,
                'aria-pressed': source === '',
                onClick: () => { setSource(''); setCategory(0) },
              }, t('sourceAll')),
              sources.map((entry) => h('button', {
                type: 'button',
                className: 'an-tab',
                key: `src-${entry.id}`,
                'data-active': source === entry.id ? 'true' : undefined,
                'aria-pressed': source === entry.id,
                onClick: () => { setSource(entry.id); setCategory(0) },
              }, detectLocale() === 'en' ? entry.en ?? entry.name : entry.name)),
            ),
            h('div', { className: 'an-search' },
              h(IconSearch, { size: 13 }),
              h('input', {
                className: 'an-input',
                type: 'text',
                value: keyword,
                placeholder: t('search'),
                'aria-label': t('search'),
                autoComplete: 'off',
                onChange: (event) => setKeyword(event.currentTarget.value),
              }),
            ),
            h('button', {
              type: 'button',
              className: interestOnly ? 'an-flag an-flag-on' : 'an-flag',
              'aria-pressed': interestOnly,
              title: t('interestHint'),
              onClick: () => setInterestOnly((current) => !current),
            },
              interestOnly ? '★' : '☆',
              h('span', null, t('interestOnly')),
              interest === null || interest.total === 0
                ? null
                : h('span', { className: 'an-flagcount' }, String(interest.total)),
            ),
          ),
        openId !== null
          ? null
          : activeCategories.length <= 1
            ? null
            : h('div', { className: 'an-toolbar' },
              h('div', { className: 'an-tabs', role: 'group', 'aria-label': t('categories') },
                h('button', {
                  type: 'button',
                  className: 'an-tab',
                  'data-active': category === 0 ? 'true' : undefined,
                  'aria-pressed': category === 0,
                  onClick: () => setCategory(0),
                }, t('all')),
                activeCategories.map((entry) => h('button', {
                  type: 'button',
                  className: 'an-tab',
                  key: `cat-${entry.id}`,
                  'data-active': category === entry.id ? 'true' : undefined,
                  'aria-pressed': category === entry.id,
                  onClick: () => setCategory(entry.id),
                }, detectLocale() === 'en' ? entry.en : entry.zh)),
              ),
            ),
        openId !== null
          ? null
          : h('div', { className: 'an-status' },
            statusLine.map((part, index) => h(React.Fragment, { key: part.key },
              index > 0 ? h('span', { className: 'an-dot' }) : null,
              h('span', { style: part.bad === true ? { color: 'var(--dsw-alias-state-error-primary)' } : undefined }, part.text),
            )),
            fetchState.running ? h('span', { className: 'an-dot' }) : null,
            fetchState.running ? h('span', null, t('refreshing')) : null,
          ),
        showNotice === null || openId !== null
          ? null
          : h('div', { className: 'an-notice', 'data-kind': showNotice.kind },
            h('span', null, showNotice.text),
            h('button', {
              type: 'button',
              className: 'an-button',
              'data-ghost': 'true',
              onClick: () => setNotice(null),
            }, '×'),
          ),
        h('div', { className: 'an-body' },
          openId !== null
            ? h(ArticleReader, { id: openId, t, onBack: () => setOpenId(null) })
            : phase === 'loading'
              ? h('div', { className: 'an-loading' }, h(IconSpinner, { size: 14 }), t('loading'))
              : phase === 'failed'
                ? h('div', { className: 'an-notice', 'data-kind': 'error' },
                  h('span', null, error),
                  h('button', {
                    type: 'button',
                    className: 'an-button',
                    onClick: () => void load(),
                  }, t('retry')),
                )
                : visible.length === 0
                  ? h('div', { className: 'an-empty' },
                    h(NewsIcon, { size: 28 }),
                    h('span', null, total === 0 && search === '' && category === 0 && source === '' && !interestOnly
                      ? t('empty')
                      : interestOnly && total === 0
                        ? t('interestEmpty')
                        : t('emptyFilter')),
                    total === 0
                      ? h('button', {
                        type: 'button',
                        className: 'an-button',
                        'data-primary': 'true',
                        disabled: busy || fetchState.running,
                        onClick: () => void runFetch(),
                      }, h(IconRefresh, { size: 13 }), t('refresh'))
                      : null,
                  )
                  : h(React.Fragment, null,
                    h('div', { className: 'an-list' },
                      visible.map((item) => h(NewsCard, {
                        key: item.id,
                        item,
                        t,
                        onOpen: setOpenId,
                        onToggleInterest: toggleInterest,
                      })),
                    ),
                    total > visible.length
                      ? h('div', { className: 'an-more' },
                        h('button', {
                          type: 'button',
                          className: 'an-button',
                          onClick: () => setLimit((current) => Math.min(current + 50, 200)),
                        }, t('more')),
                      )
                      : null,
                  ),
        ),
        showSettings && settings !== null
          ? h(SettingsDialog, {
            t,
            settings,
            sources,
            busy: saving,
            onSave: (patch) => void saveSettings(patch),
            onClose: () => setShowSettings(false),
          })
          : null,
      )
    }

    /**
     * Client plugin body: dictionaries, the news panel, and the sidebar entry that
     * opens it. Both registrations go through `ctx.slots.inject`, so they install
     * when their slot exists and dispose with this plugin.
     * @param ctx - Client plugin context.
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ai-news: dictionaries')
      const t = ctx.locale.bind(NS)
      const News = (props) => h(NewsView, { ...props, t })

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
      }, News))

      // The sidebar owns the button and its tooltip; this occupant is only the glyph.
      // `order: 30` keeps it below Automation tasks (10) and Todo board (20).
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 30,
        locale: NS,
        label: () => t('panel'),
      }, NewsIcon))
    }

    return { inject: ['slots', 'locale'], apply }
  },
})
