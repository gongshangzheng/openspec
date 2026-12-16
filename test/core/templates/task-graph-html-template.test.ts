import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  TASK_GRAPH_HTML_DATA_PLACEHOLDER,
  TASK_GRAPH_HTML_TEMPLATE,
  TASK_GRAPH_HTML_TEMPLATE_VERSION,
  TASK_GRAPH_HTML_TITLE_PLACEHOLDER,
} from '../../../src/core/templates/task-graph-html.js';

const MODULE_PATH = path.join(process.cwd(), 'src', 'core', 'templates', 'task-graph-html.ts');
const TEMPLATE_SOURCE = readFileSync(MODULE_PATH, 'utf8');

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

describe('task graph HTML template', () => {
  it('matches the committed template snapshot', () => {
    expect(TASK_GRAPH_HTML_TEMPLATE).toMatchInlineSnapshot(`
      "<!DOCTYPE html>
      <html lang="zh-CN" data-theme="dark">
      <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="openspec-template" content="task-graph-html-v1" />
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'" />
      <title>__TASK_GRAPH_TITLE__</title>
      <style>
      *, *::before, *::after { box-sizing: border-box; }
      :root {
        color-scheme: dark;
        --bg: #0d1017;
        --panel: #151a24;
        --panel-2: #1a2130;
        --panel-3: #212a3b;
        --line: #252d3c;
        --line-strong: #36415a;
        --text: #e8ecf3;
        --muted: #8d99ad;
        --accent: #5b8cff;
        --accent-soft: #5b8cff26;
        --state-todo: #8d99ad;
        --state-doing: #d29922;
        --state-waiting: #a371f7;
        --state-done: #3fb950;
        --state-cancelled: #6e7681;
        --state-aborted: #f85149;
        --danger: #f85149;
        --warn: #d29922;
        --shadow: 0 18px 48px #00000059;
        --node-bg: #1d2432;
        --node-line: #3a465e;
        --frame-line: #39465e;
        --edge: #5b93ff;
        --edge-done: #59677d;
        --edge-cycle: #f85149;
        --column-bg: #131b27;
        --column-line: #263244;
        --glow: #5b8cff33;
        --grid: #ffffff08;
      }
      :root[data-theme="light"] {
        color-scheme: light;
        --bg: #f5f7fb;
        --panel: #ffffff;
        --panel-2: #eef1f8;
        --panel-3: #e3e8f3;
        --line: #dfe3ee;
        --line-strong: #bcc5da;
        --text: #111722;
        --muted: #5b6478;
        --accent: #2f6bff;
        --accent-soft: #2f6bff1f;
        --state-todo: #6b7488;
        --state-doing: #a86b00;
        --state-waiting: #7b3fe4;
        --state-done: #1a7f37;
        --state-cancelled: #7d8595;
        --state-aborted: #cf222e;
        --danger: #cf222e;
        --warn: #a86b00;
        --shadow: 0 18px 48px #14203a26;
        --node-bg: #ffffff;
        --node-line: #c3cbdd;
        --frame-line: #aab4ca;
        --edge: #2f6bff;
        --edge-done: #8a96ab;
        --edge-cycle: #cf222e;
        --column-bg: #eef2f9;
        --column-line: #d8dfeb;
        --glow: #2f6bff22;
        --grid: #0b12200a;
      }
      html, body { height: 100%; }
      body {
        margin: 0;
        font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans SC", sans-serif;
        font-size: 13px;
        line-height: 1.55;
        background: var(--bg);
        color: var(--text);
        -webkit-font-smoothing: antialiased;
      }
      button, input, select { font: inherit; color: inherit; }
      h1, h2, h3, h4 { margin: 0; font-weight: 600; }
      code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; }

      .app {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        grid-template-rows: auto minmax(0, 1fr) auto;
        grid-template-areas:
          "toolbar toolbar toolbar"
          "sidebar canvas detail"
          "timeline timeline timeline";
        height: 100vh;
        min-height: 0;
      }

      /* ---------- toolbar ---------- */
      .toolbar {
        grid-area: toolbar;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 14px;
        padding: 10px 16px;
        background: var(--panel);
        border-bottom: 1px solid var(--line);
        z-index: 4;
      }
      .toolbar__brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
      .toolbar__mark {
        width: 10px; height: 26px; border-radius: 3px;
        background: linear-gradient(180deg, var(--accent), var(--state-done));
      }
      .toolbar__meta { min-width: 0; }
      .toolbar__title { font-size: 15px; line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .toolbar__sub { margin: 2px 0 0; color: var(--muted); font-size: 12px; white-space: nowrap; }
      .toolbar__group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .toolbar__group--right { margin-left: auto; }

      .chips { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .chip {
        display: inline-flex; align-items: center; gap: 6px;
        padding: 3px 9px; border-radius: 999px;
        border: 1px solid var(--line-strong);
        background: var(--panel-2);
        color: var(--muted);
        font-size: 12px; cursor: pointer;
      }
      .chip:hover { border-color: var(--accent); color: var(--text); }
      .chip[aria-pressed="true"], .chip.is-active { border-color: var(--accent); background: var(--accent-soft); color: var(--text); }
      .chip__count { font-variant-numeric: tabular-nums; color: var(--muted); }
      .chip__dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
      .chip--state { cursor: default; }
      .chip--code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; font-size: 11px; }
      .chip--danger { border-color: var(--danger); color: var(--danger); }
      .state-TODO { color: var(--state-todo); }
      .state-DOING { color: var(--state-doing); }
      .state-WAITING { color: var(--state-waiting); }
      .state-DONE { color: var(--state-done); }
      .state-CANCELLED { color: var(--state-cancelled); }
      .state-ABORTED { color: var(--state-aborted); }

      .field { display: inline-flex; align-items: center; gap: 6px; }
      .field__label { color: var(--muted); font-size: 12px; }
      .field input[type="search"], .field select {
        padding: 4px 8px; border-radius: 6px;
        border: 1px solid var(--line-strong);
        background: var(--panel-2);
        min-width: 140px;
      }
      .field input[type="search"]:focus, .field select:focus, .button:focus-visible, .chip:focus-visible {
        outline: 2px solid var(--accent); outline-offset: 1px;
      }
      .button {
        padding: 5px 11px; border-radius: 6px;
        border: 1px solid var(--line-strong);
        background: var(--panel-2);
        cursor: pointer;
      }
      .button:hover { border-color: var(--accent); }
      .button:disabled { opacity: 0.45; cursor: not-allowed; }
      .button--ghost { border-color: transparent; background: transparent; }
      .button--primary { border-color: var(--accent); background: var(--accent-soft); }
      .button[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); }

      /* ---------- sidebar ---------- */
      .sidebar {
        grid-area: sidebar;
        width: 232px;
        padding: 14px;
        background: var(--panel);
        border-right: 1px solid var(--line);
        overflow: auto;
      }
      .sidebar[hidden] { display: none; }
      .sidebar__title { font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); margin-bottom: 8px; }
      .sidebar__status { margin: 0 0 10px; font-size: 12px; color: var(--muted); }
      .sidebar__status.is-error { color: var(--danger); }
      .sidebar__list { display: flex; flex-direction: column; gap: 6px; }
      .change {
        display: flex; flex-direction: column; align-items: flex-start; gap: 2px;
        padding: 8px 10px; border-radius: 8px; text-align: left;
        border: 1px solid var(--line);
        background: var(--panel-2);
        cursor: pointer;
      }
      .change:hover { border-color: var(--accent); }
      .change[aria-selected="true"] { border-color: var(--accent); background: var(--accent-soft); }
      .change[disabled] { opacity: 0.6; cursor: not-allowed; }
      .change__name { font-weight: 600; word-break: break-all; }
      .change__meta { font-size: 11px; color: var(--muted); }

      /* ---------- canvas ---------- */
      .canvas {
        grid-area: canvas;
        position: relative;
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
        background:
          radial-gradient(1200px 600px at 20% 0%, var(--grid), transparent 70%),
          var(--bg);
        overflow: hidden;
      }
      .warnings {
        display: flex; flex-direction: column; gap: 4px;
        padding: 7px 16px;
        border-bottom: 1px solid var(--line);
        background: var(--panel-2);
        color: var(--danger);
        font-size: 12px;
      }
      .warnings[hidden] { display: none; }
      .warnings__item { display: flex; gap: 6px; align-items: baseline; }
      .warnings__tag { font-weight: 600; white-space: nowrap; }
      .warnings__note { color: var(--warn); }
      .legend {
        display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px;
        padding: 6px 16px;
        border-bottom: 1px solid var(--line);
        background: var(--panel-2);
        color: var(--muted);
        font-size: 11px;
      }
      .legend__item { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
      .legend__swatch { display: inline-block; width: 16px; height: 0; border-top: 2px solid var(--edge); }
      .legend__swatch--satisfied { border-top: 2px dashed var(--edge-done); }
      .legend__swatch--cycle { border-top: 2px dashed var(--edge-cycle); }
      .legend__frame { display: inline-block; width: 14px; height: 10px; border: 1px dashed var(--frame-line); border-radius: 3px; }
      .legend__dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; }
      .canvas__viewport {
        flex: 1 1 auto;
        min-height: 0;
        overflow: auto;
        cursor: grab;
      }
      .canvas__viewport.is-panning { cursor: grabbing; }
      .canvas__empty { margin: 18px; color: var(--muted); }
      .canvas__empty[hidden] { display: none; }
      .canvas__hint { margin: 0; padding: 6px 16px 9px; color: var(--muted); font-size: 11px; border-top: 1px solid var(--line); }
      .graph { display: block; user-select: none; }
      .graph:focus { outline: none; }

      .column__box { fill: var(--column-bg); stroke: var(--column-line); stroke-width: 1; }
      .column__label { fill: var(--text); font-size: 13px; font-weight: 600; }
      .column__count { fill: var(--muted); font-size: 11px; }
      .column.is-focus .column__box { stroke: var(--accent); stroke-width: 1.8; }
      .frame__box { fill: var(--panel-2); stroke: var(--frame-line); stroke-width: 1; stroke-dasharray: 5 4; opacity: 0.5; }
      .frame__label { fill: var(--muted); font-size: 10px; font-weight: 600; }
      .frame__badge { cursor: pointer; }
      .frame__badge-box { fill: var(--panel-3); stroke: var(--line-strong); stroke-width: 1; }
      .frame__badge-text { fill: var(--text); font-size: 10px; text-anchor: middle; }
      .frame.is-collapsed .frame__box { opacity: 0.9; fill: var(--panel-3); stroke-dasharray: none; }
      .node { cursor: pointer; outline: none; }
      .node__box { fill: var(--node-bg); stroke: var(--node-line); stroke-width: 1.5; }
      .node__rail { stroke: none; }
      .node__position { fill: var(--text); font-size: 13px; font-weight: 600; }
      .node__title { fill: var(--text); font-size: 11px; }
      .node__state { fill: var(--muted); font-size: 10px; }
      .node__block { fill: var(--danger); font-size: 10px; }
      .node__parent { fill: var(--muted); font-size: 10px; }
      .node__badge-text { fill: var(--text); font-size: 10px; font-weight: 600; }
      .node__dot { stroke: none; }
      .node[tabindex]:focus-visible .node__box { stroke: var(--accent); stroke-width: 2.5; }
      .node.is-selected .node__box { stroke: var(--accent); stroke-width: 2.5; fill: var(--accent-soft); }
      .node.is-chain .node__box { stroke: var(--accent); stroke-dasharray: 3 3; }
      .node.is-dim { opacity: 0.16; }
      .node.is-lit .node__box { fill: var(--accent-soft); stroke: var(--accent); stroke-width: 2; }
      .node.is-startable .node__box { stroke: var(--state-done); stroke-width: 2; }
      .node.is-blocked .node__box { stroke: var(--state-aborted); }
      .node.is-closed { opacity: 0.55; }
      .node.is-closed .node__position { fill: var(--muted); }
      .node.is-cycle .node__box { stroke: var(--edge-cycle); stroke-width: 2.4; stroke-dasharray: 5 3; }
      .node.is-conflict .node__box { stroke: var(--danger); stroke-width: 2.4; }
      .node.is-doing .node__dot { animation: breathe 2.4s ease-in-out infinite; }
      .node.is-match .node__box { stroke: var(--state-done); stroke-width: 2.5; }
      .node.is-filtered { display: none; }

      .edge path.edge__line { fill: none; stroke: var(--edge); stroke-width: 2; }
      .edge path.edge__line.satisfied { stroke: var(--edge-done); stroke-width: 1.4; stroke-dasharray: 5 4; }
      .edge path.edge__line.cycle { stroke: var(--edge-cycle); stroke-width: 2; stroke-dasharray: 6 3; }
      .edge polygon { stroke: none; fill: var(--edge); }
      .edge polygon.satisfied { fill: var(--edge-done); }
      .edge polygon.cycle { fill: var(--edge-cycle); }
      .edge.is-dim { opacity: 0.1; }
      .edge.is-lit path.edge__line { stroke-width: 2.8; }
      .edge.is-hidden { display: none; }
      .edge.is-filtered { display: none; }

      @keyframes breathe { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }

      /* ---------- detail ---------- */
      .detail {
        grid-area: detail;
        width: 400px;
        background: var(--panel);
        border-left: 1px solid var(--line);
        box-shadow: var(--shadow);
        display: flex;
        flex-direction: column;
        min-height: 0;
      }
      .detail[hidden] { display: none; }
      .detail__head {
        display: flex; align-items: flex-start; gap: 10px;
        padding: 14px 16px 10px;
        border-bottom: 1px solid var(--line);
      }
      .detail__title { flex: 1 1 auto; font-size: 14px; line-height: 1.35; word-break: break-word; }
      .detail__body { flex: 1 1 auto; overflow: auto; padding: 14px 16px 24px; }
      .detail__meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 12px; }
      .detail__hint { color: var(--muted); font-size: 11px; }
      .detail__section { margin-bottom: 18px; }
      .detail__section > h3 {
        font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em;
        color: var(--muted); margin-bottom: 6px;
      }
      .detail__empty { margin: 0; color: var(--muted); font-size: 12px; }
      .detail__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
      .detail__link {
        display: flex; align-items: baseline; gap: 8px; width: 100%;
        padding: 4px 6px; border-radius: 6px; text-align: left;
        border: 1px solid transparent; background: transparent; cursor: pointer;
      }
      .detail__link:hover { border-color: var(--line-strong); background: var(--panel-2); }
      .detail__link-position { font-weight: 600; font-variant-numeric: tabular-nums; }
      .detail__link-title { color: var(--muted); font-size: 12px; }
      .detail__row { display: flex; gap: 8px; align-items: baseline; padding: 3px 0; font-size: 12px; border-bottom: 1px dashed var(--line); }
      .detail__row:last-child { border-bottom: none; }
      .detail__chips { display: flex; flex-wrap: wrap; gap: 6px; }
      .evidence { border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; background: var(--panel-2); }
      .evidence + .evidence { margin-top: 6px; }
      .evidence__head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; font-size: 11px; color: var(--muted); }
      .evidence__result { font-weight: 600; }
      .evidence__line { margin: 4px 0 0; white-space: pre-wrap; word-break: break-word; }
      .conflict-item { color: var(--danger); font-size: 12px; padding: 3px 0; }
      .blocked-item { color: var(--danger); font-size: 12px; padding: 3px 0; }
      .blocked-item__meta { color: var(--muted); font-size: 11px; }

      .org-heading { font-size: 13px; margin: 10px 0 4px; }
      .org-heading[data-level="3"] { font-size: 12px; }
      .org-heading[data-level="4"] { font-size: 12px; color: var(--muted); }
      .org-paragraph { margin: 0 0 8px; white-space: pre-wrap; word-break: break-word; }
      .org-list { margin: 0 0 8px; padding-left: 20px; }
      .org-list .org-list { margin: 2px 0 2px; }
      .org-code {
        padding: 1px 4px; border-radius: 4px;
        background: var(--panel-3);
        border: 1px solid var(--line);
        font-size: 12px;
      }
      .org-source {
        margin: 0 0 8px; padding: 8px 10px; overflow: auto;
        border-radius: 8px; border: 1px solid var(--line);
        background: var(--panel-2);
        font-size: 12px; white-space: pre;
      }
      .org-drawer { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; margin: 0 0 8px; font-size: 12px; }
      .org-drawer dt { color: var(--muted); }
      .org-drawer dd { margin: 0; }
      .org-link { color: var(--accent); text-decoration: underline; }

      /* ---------- timeline ---------- */
      .timeline {
        grid-area: timeline;
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        grid-template-areas:
          "controls legend"
          "scrub scrub"
          "meter meter";
        gap: 6px 18px;
        padding: 10px 18px 12px;
        background: var(--panel);
        border-top: 1px solid var(--line);
      }
      .timeline__controls { grid-area: controls; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .timeline__legend { grid-area: legend; margin: 0; color: var(--muted); font-size: 11px; text-align: right; align-self: center; }
      .timeline__clock { color: var(--text); font-variant-numeric: tabular-nums; font-size: 12px; }
      .timeline__scrub { grid-area: scrub; width: 100%; accent-color: var(--accent); margin: 0; }
      .timeline__meter { grid-area: meter; height: 3px; border-radius: 999px; background: var(--panel-3); overflow: hidden; }
      .timeline__fill { height: 100%; width: 0%; background: linear-gradient(90deg, var(--accent), var(--state-done)); }

      .statusbar {
        position: fixed; left: 50%; bottom: 84px; transform: translateX(-50%);
        max-width: min(720px, 90vw);
        padding: 8px 14px; border-radius: 8px;
        background: var(--panel-3); border: 1px solid var(--line-strong);
        box-shadow: var(--shadow); font-size: 12px; z-index: 10;
      }
      .statusbar[hidden] { display: none; }
      .statusbar.is-error { border-color: var(--danger); color: var(--danger); }

      @media (max-width: 1080px) {
        .detail { width: 330px; }
        .sidebar { width: 196px; }
      }
      @media (max-width: 860px) {
        .app {
          grid-template-columns: minmax(0, 1fr);
          grid-template-rows: auto auto minmax(0, 1fr) auto;
          grid-template-areas: "toolbar" "sidebar" "canvas" "timeline";
        }
        .sidebar { width: auto; max-height: 120px; overflow: auto; }
        .detail { display: none; }
      }
      @media (prefers-reduced-motion: reduce) {
        .node.is-doing .node__dot { animation: none; }
        * { scroll-behavior: auto; }
      }
      </style>
      </head>
      <body>
      <div class="app" id="app">
        <header class="toolbar">
          <div class="toolbar__brand">
            <span class="toolbar__mark" aria-hidden="true"></span>
            <div class="toolbar__meta">
              <h1 class="toolbar__title" id="change-name">任务图</h1>
              <p class="toolbar__sub" id="mode-line">正在读取数据…</p>
            </div>
          </div>
          <div class="toolbar__group">
            <div class="chips" id="state-filters" role="group" aria-label="按状态筛选"></div>
          </div>
          <div class="toolbar__group">
            <label class="field">
              <span class="field__label">搜索</span>
              <input id="search" type="search" autocomplete="off" spellcheck="false" placeholder="编号或标题" aria-label="按编号或标题搜索任务" />
            </label>
            <div class="chips" id="wave-chips" role="group" aria-label="按波次查看"></div>
            <button class="button" id="startable-filter" type="button" aria-pressed="false">现在可开工</button>
          </div>
          <div class="toolbar__group toolbar__group--right">
            <button class="button" id="wave-toggle" type="button" aria-pressed="false">只看当前波</button>
            <button class="button" id="zoom-out" type="button" aria-label="缩小">缩小</button>
            <button class="button" id="zoom-in" type="button" aria-label="放大">放大</button>
            <button class="button" id="zoom-fit" type="button">适应画布</button>
            <button class="button" id="theme-toggle" type="button" aria-pressed="false">浅色主题</button>
          </div>
        </header>

        <aside class="sidebar" id="sidebar" hidden aria-label="变更列表">
          <h2 class="sidebar__title">变更</h2>
          <p class="sidebar__status" id="connection-status">未连接</p>
          <div class="sidebar__list" id="change-list" role="listbox" aria-label="选择变更"></div>
        </aside>

        <main class="canvas" id="canvas">
          <div class="warnings" id="warnings" role="alert" hidden></div>
          <div class="legend" id="legend" role="note" aria-label="图例">
            <span class="legend__item"><span class="legend__swatch"></span>依赖箭头：被依赖节点 → 依赖方（左到右，X = 波次）</span>
            <span class="legend__item"><span class="legend__swatch legend__swatch--satisfied"></span>已完成依赖（不阻塞波次，虚线）</span>
            <span class="legend__item"><span class="legend__swatch legend__swatch--cycle"></span>依赖环（红色虚线）</span>
            <span class="legend__item"><span class="legend__frame"></span>父子包含：虚线分组框 / 卡片内缩进（不改变 X）</span>
            <span class="legend__item"><span class="legend__dot" style="background:var(--state-done)"></span>▶ 可开工</span>
            <span class="legend__item"><span class="legend__dot" style="background:var(--state-aborted)"></span>■ 阻塞（显示直接依赖数）</span>
            <span class="legend__item"><span class="legend__dot" style="background:var(--state-doing)"></span>◐ 进行中</span>
            <span class="legend__item"><span class="legend__dot" style="background:var(--muted)"></span>✓ 已完成/已关闭</span>
            <span class="legend__item"><span class="legend__dot" style="background:var(--danger)"></span>! 同波冲突角标</span>
          </div>
          <div class="canvas__viewport" id="viewport">
            <svg id="graph" class="graph" viewBox="0 0 1200 800" role="group" aria-label="任务依赖波次图"></svg>
          </div>
          <p class="canvas__empty" id="canvas-empty" hidden>没有可显示的节点。</p>
          <p class="canvas__hint">横向列 = 依赖波次（左侧更早可开工）；实线箭头从被依赖节点指向依赖方；虚线框/缩进 = 父子包含，不是横向偏移；点击节点或按 Tab 后回车查看详情；拖动平移或滚动浏览，Ctrl+滚轮缩放；父任务角标可收起或展开子树。</p>
        </main>

        <aside class="detail" id="detail" hidden aria-labelledby="detail-title">
          <header class="detail__head">
            <h2 class="detail__title" id="detail-title"></h2>
            <button class="button button--ghost" id="detail-close" type="button" aria-label="关闭详情">关闭</button>
          </header>
          <div class="detail__body" id="detail-body"></div>
        </aside>

        <footer class="timeline">
          <div class="timeline__controls">
            <button class="button button--primary" id="play" type="button">播放</button>
            <button class="button" id="wave-prev" type="button">上一波</button>
            <button class="button" id="wave-next" type="button">下一波</button>
            <label class="field">
              <span class="field__label">倍速</span>
              <select id="speed" aria-label="播放倍速">
                <option value="0.5">0.5×</option>
                <option value="1" selected>1×</option>
                <option value="2">2×</option>
                <option value="4">4×</option>
              </select>
            </label>
            <span class="timeline__clock" id="clock">Wave 0 / 0 · 可开工 0</span>
          </div>
          <p class="timeline__legend" id="timeline-legend"></p>
          <input class="timeline__scrub" id="scrub" type="range" min="0" max="1000" value="0" step="1" aria-label="波次步进进度" />
          <div class="timeline__meter" aria-hidden="true"><div class="timeline__fill" id="fill"></div></div>
        </footer>

        <div class="statusbar" id="status-bar" role="status" hidden></div>
      </div>
      <script type="application/json" id="task-graph-data">__TASK_GRAPH_DATA__</script>
      <script>
      (function () {
        'use strict';

        var doc = document;
        var graphEl = doc.getElementById('graph');
        if (!graphEl) { return; }
        var SVG_NS = graphEl.namespaceURI;
        var STATE_ORDER = ['TODO', 'DOING', 'WAITING', 'DONE', 'CANCELLED', 'ABORTED'];
        var STATE_TEXT = {
          TODO: '待办', DOING: '进行中', WAITING: '等待',
          DONE: '完成', CANCELLED: '取消', ABORTED: '中止'
        };
        var STATE_ICON = {
          TODO: '○', DOING: '◐', WAITING: '⏸', DONE: '✓', CANCELLED: '✕', ABORTED: '!'
        };
        var NODE_W = 216;
        var NODE_H = 84;
        var COL_GAP = 82;
        var ROW_GAP = 18;
        var LEFT = 68;
        var HEADER_TOP = 58;
        var HEADER_H = 38;
        var ROUTING_BASE = 104;
        var LANE_GAP = 9;
        var FRAME_PAD = 14;
        var FRAME_HEAD = 20;
        var STEP_MS = 700;
        var HOLD_MS = 1400;
        var state = {
          payload: readPayload(),
          model: null,
          nodeById: {},
          nodeList: [],
          edges: [],
          boxes: {},
          hidden: {},
          collapsed: {},
          selected: null,
          filter: 'all',
          query: '',
          theme: 'dark',
          focusWave: null,
          stepIndex: 0,
          startableOnly: false,
          playing: false,
          speed: 1,
          lastTick: 0,
          raf: 0,
          reduced: false,
          zoom: 1,
          content: { w: 600, h: 400 },
          children: {},
          nodeEls: {},
          edgeEls: [],
          frameEls: {},
          columnEls: {},
          waveCount: 1,
          drag: null,
          revision: 0,
          pending: {},
          serve: null,
          source: null,
          resyncing: false
        };

        function readPayload() {
          var holder = doc.getElementById('task-graph-data');
          if (!holder) { return null; }
          try { return JSON.parse(holder.textContent || 'null'); } catch (err) { return null; }
        }

        function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
        function toArray(value) { return Array.isArray(value) ? value : []; }
        function text(value) { return value === null || value === undefined ? '' : String(value); }
        function num(value, fallback) { return typeof value === 'number' && isFinite(value) ? value : fallback; }
        function clamp(value, low, high) { return value < low ? low : (value > high ? high : value); }

        function el(tag, cls, content) {
          var node = doc.createElementNS(SVG_NS, tag);
          if (cls) { node.setAttribute('class', cls); }
          if (content !== undefined && content !== null) { node.textContent = String(content); }
          return node;
        }
        function html(tag, cls, content) {
          var node = doc.createElement(tag);
          if (cls) { node.className = cls; }
          if (content !== undefined && content !== null) { node.textContent = String(content); }
          return node;
        }
        function clear(node) {
          while (node && node.firstChild) { node.removeChild(node.firstChild); }
        }
        function svgTitle(parent, value) {
          var title = doc.createElementNS(SVG_NS, 'title');
          title.textContent = value;
          parent.appendChild(title);
        }
        function truncate(value, max) {
          var valueText = text(value);
          return valueText.length > max ? valueText.slice(0, max - 1) + '…' : valueText;
        }

        function normalizeConflicts(value) {
          return toArray(value).filter(isObject).map(function (item) {
            return {
              otherTaskId: text(item.otherTaskId),
              kind: text(item.kind),
              pattern: text(item.pattern),
              detail: text(item.detail)
            };
          });
        }

        function normalizeBlockedBy(value) {
          return toArray(value).filter(isObject).map(function (item) {
            return {
              dependencyId: text(item.dependencyId),
              dependencyPosition: text(item.dependencyPosition),
              dependencyTitle: text(item.dependencyTitle),
              dependencyState: text(item.dependencyState),
              sourceTaskId: text(item.sourceTaskId),
              sourcePosition: text(item.sourcePosition),
              inherited: !!item.inherited,
              reason: text(item.reason)
            };
          });
        }

        function normalizePayload(payload) {
          var model = {
            change: '', mode: 'wave-demo', waves: 0, loopPeriodMs: 0, durationMs: 0,
            stats: {}, nodes: [], edges: [], steps: [], changes: [], serve: null, template: '',
            waveMeta: [], warnings: { unresolvedEdges: [], cycles: [], hiddenLeaves: 0, hiddenNodes: 0, omittedDependencies: 0, depth: null }
          };
          if (!isObject(payload)) { return model; }
          var graph = isObject(payload.graph) ? payload.graph : payload;
          model.change = text(graph.change || payload.change);
          model.mode = graph.mode === 'replay' ? 'replay' : 'wave-demo';
          model.waves = num(graph.waves, 0);
          model.loopPeriodMs = num(graph.loopPeriodMs, 0);
          model.durationMs = num(graph.durationMs, 0);
          model.stats = isObject(graph.stats) ? graph.stats : {};
          model.template = text(graph.template);
          model.nodes = toArray(graph.nodes).filter(isObject).map(function (node, index) {
            return {
              id: text(node.id),
              position: text(node.position),
              title: text(node.title),
              state: text(node.state || 'TODO'),
              depth: num(node.depth, 0),
              level: num(node.level, 0),
              wave: num(node.wave, 0),
              order: index,
              parentId: node.parentId ? text(node.parentId) : '',
              childIds: toArray(node.childIds).map(text),
              role: text(node.role),
              dependencies: toArray(node.dependencies).map(text),
              dependents: toArray(node.dependents).map(text),
              waveDependencies: toArray(node.waveDependencies).map(text),
              incompleteDependencies: toArray(node.incompleteDependencies).map(text),
              files: toArray(node.files).map(text),
              resources: toArray(node.resources).map(text),
              driver: text(node.driver),
              roleHint: text(node.roleHint),
              effort: text(node.effort),
              entryReady: !!node.entryReady,
              closed: !!node.closed,
              startable: !!node.startable,
              cycle: !!node.cycle,
              conflicts: normalizeConflicts(node.conflicts),
              blockedBy: normalizeBlockedBy(node.blockedBy),
              collapsed: !!node.collapsed,
              hiddenDescendantCount: num(node.hiddenDescendantCount, 0),
              descriptionBlocks: toArray(node.descriptionBlocks),
              criteriaBlocks: toArray(node.criteriaBlocks),
              evidenceSummaries: toArray(node.evidenceSummaries).map(function (item) {
                return isObject(item) ? {
                  result: text(item.result || item.status),
                  recordedAt: text(item.recordedAt || item.time || item.timestamp),
                  summary: text(item.summary || item.line)
                } : { result: '', recordedAt: '', summary: text(item) };
              }),
              evidenceBlocks: toArray(node.evidenceBlocks)
            };
          });
          model.edges = toArray(graph.edges).filter(isObject).map(function (edge) {
            return { from: text(edge.fromTaskId || edge.from), to: text(edge.toTaskId || edge.to) };
          });
          model.steps = toArray(graph.steps).filter(isObject).map(function (step) {
            return { atMs: num(step.atMs, 0), nodeIds: toArray(step.nodeIds).map(text) };
          });
          model.waveMeta = toArray(graph.waveMeta).filter(isObject).map(function (item) {
            return {
              wave: num(item.wave, 0),
              totalLeaves: num(item.totalLeaves, 0),
              visibleLeaves: num(item.visibleLeaves, 0),
              hiddenLeaves: num(item.hiddenLeaves, 0),
              startableLeaves: num(item.startableLeaves, 0),
              visibleStartable: num(item.visibleStartable, 0),
              visibleLeafIds: toArray(item.visibleLeafIds).map(text)
            };
          });
          if (isObject(graph.warnings)) {
            model.warnings = {
              unresolvedEdges: toArray(graph.warnings.unresolvedEdges).filter(isObject).map(function (item) {
                return {
                  fromTaskId: text(item.fromTaskId),
                  toTaskId: text(item.toTaskId),
                  fromPosition: text(item.fromPosition)
                };
              }),
              cycles: toArray(graph.warnings.cycles).filter(isObject).map(function (item) {
                return {
                  taskIds: toArray(item.taskIds).map(text),
                  positions: toArray(item.positions).map(text)
                };
              }),
              hiddenLeaves: num(graph.warnings.hiddenLeaves, 0),
              hiddenNodes: num(graph.warnings.hiddenNodes, 0),
              omittedDependencies: num(graph.warnings.omittedDependencies, 0),
              depth: graph.warnings.depth === null || graph.warnings.depth === undefined ? null : num(graph.warnings.depth, null),
              maxNodes: graph.warnings.maxNodes === undefined ? undefined : num(graph.warnings.maxNodes, 0)
            };
          }
          model.changes = toArray(payload.changes || graph.changes).filter(isObject).map(function (change) {
            return {
              name: text(change.name),
              active: !!change.active,
              status: text(change.status || 'ready'),
              reason: text(change.reason),
              leafCount: num(change.leafCount, 0),
              deliveredLeafCount: num(change.deliveredLeafCount, 0),
              closedLeafCount: num(change.closedLeafCount, 0),
              incompleteLeafCount: num(change.incompleteLeafCount, 0)
            };
          });
          model.serve = isObject(payload.serve) ? payload.serve : (isObject(graph.serve) ? graph.serve : null);
          return model;
        }

        function reindex() {
          state.nodeById = {};
          state.nodeList = state.model.nodes;
          state.nodeList.forEach(function (node, index) {
            node.order = index;
            state.nodeById[node.id] = node;
          });
          state.edges = state.model.edges;
          state.children = {};
          state.nodeList.forEach(function (node) {
            if (node.parentId) {
              if (!state.children[node.parentId]) { state.children[node.parentId] = []; }
              state.children[node.parentId].push(node.id);
            }
          });
          var maxWave = 0;
          state.model.waveMeta.forEach(function (meta) { maxWave = Math.max(maxWave, meta.wave); });
          state.nodeList.forEach(function (node) { maxWave = Math.max(maxWave, node.wave); });
          state.waveCount = maxWave + 1;
        }

        function descendantsOf(id) {
          var out = [];
          var stack = (state.children[id] || []).slice();
          while (stack.length) {
            var next = stack.pop();
            out.push(next);
            (state.children[next] || []).forEach(function (childId) { stack.push(childId); });
          }
          return out;
        }

        function computeHidden() {
          var hidden = {};
          state.nodeList.forEach(function (node) {
            var parent = node.parentId;
            while (parent) {
              if (state.collapsed[parent]) { hidden[node.id] = true; break; }
              var parentNode = state.nodeById[parent];
              parent = parentNode ? parentNode.parentId : '';
            }
          });
          return hidden;
        }

        function startableContext() {
          var keep = {};
          var closure = function (startId) {
            var stack = [startId];
            while (stack.length) {
              var id = stack.pop();
              if (!id || keep[id] || !state.nodeById[id]) { continue; }
              keep[id] = true;
              var node = state.nodeById[id];
              node.waveDependencies.concat(node.dependencies).forEach(function (depId) { stack.push(depId); });
            }
          };
          state.nodeList.forEach(function (node) {
            if (node.role === 'leaf' && node.startable && !state.hidden[node.id]) {
              closure(node.id);
            }
          });
          return keep;
        }

        function statePriority(node) {
          if (node.role !== 'leaf') { return 9; }
          if (node.startable) { return 0; }
          if (node.state === 'DOING') { return 1; }
          if (node.closed) { return 4; }
          if (node.cycle) { return 2; }
          return node.entryReady ? 2 : 3;
        }

        function computeLayout() {
          state.hidden = computeHidden();
          var keep = state.startableOnly ? startableContext() : null;
          state.keepContext = keep;
          var leaves = state.nodeList.filter(function (node) {
            return node.role === 'leaf' && !state.hidden[node.id] && (!keep || keep[node.id]);
          });
          var byWave = {};
          leaves.forEach(function (node) {
            if (!byWave[node.wave]) { byWave[node.wave] = []; }
            byWave[node.wave].push(node);
          });
          Object.keys(byWave).forEach(function (key) {
            byWave[key].sort(function (a, b) {
              return statePriority(a) - statePriority(b) || a.order - b.order;
            });
          });

          var displayedEdges = [];
          state.edges.forEach(function (edge) {
            var dependency = state.nodeById[edge.to];
            var dependent = state.nodeById[edge.from];
            if (!dependency || !dependent) { return; }
            if (state.hidden[edge.from] || state.hidden[edge.to]) { return; }
            if (keep && (!keep[edge.from] || !keep[edge.to])) { return; }
            displayedEdges.push(edge);
          });
          var skipEdges = displayedEdges.filter(function (edge) {
            var depWave = state.nodeById[edge.to].wave;
            var dependentWave = state.nodeById[edge.from].wave;
            return dependentWave - depWave > 1;
          });
          var laneByEdge = {};
          skipEdges.forEach(function (edge, index) {
            laneByEdge[edge.from + '->' + edge.to] = index;
          });
          state.laneByEdge = laneByEdge;
          var top = ROUTING_BASE + Math.max(1, skipEdges.length) * LANE_GAP + 14;
          state.top = top;

          var boxes = {};
          var columnRows = {};
          for (var wave = 0; wave < state.waveCount; wave += 1) {
            var x = LEFT + wave * (NODE_W + COL_GAP);
            var waveLeaves = byWave[wave] || [];
            columnRows[wave] = waveLeaves.length;
            waveLeaves.forEach(function (node, row) {
              boxes[node.id] = {
                x: x, y: top + row * (NODE_H + ROW_GAP),
                w: NODE_W, h: NODE_H, kind: 'leaf', wave: wave
              };
            });
          }
          var collapsedParents = state.nodeList.filter(function (node) {
            return node.role === 'parent' && !state.hidden[node.id] && (state.collapsed[node.id] || node.hiddenDescendantCount > 0 && node.collapsed);
          });
          var collapsedByWave = {};
          collapsedParents.forEach(function (parent) {
            var row = columnRows[parent.wave] || 0;
            var x = LEFT + parent.wave * (NODE_W + COL_GAP);
            boxes[parent.id] = {
              x: x, y: top + row * (NODE_H + ROW_GAP),
              w: NODE_W, h: NODE_H, kind: 'collapsed', wave: parent.wave
            };
            columnRows[parent.wave] = row + 1;
          });
          state.boxes = boxes;
          state.columnRows = columnRows;
          state.displayedLeaves = leaves;
          state.displayedEdges = displayedEdges;
          state.collapsedParents = collapsedParents;

          var maxRow = 1;
          Object.keys(columnRows).forEach(function (key) { maxRow = Math.max(maxRow, columnRows[key]); });
          var bottom = top + maxRow * (NODE_H + ROW_GAP) + 26;
          state.content = {
            w: Math.max(620, LEFT * 2 + state.waveCount * NODE_W + (state.waveCount - 1) * COL_GAP),
            h: Math.max(320, bottom)
          };
        }

        function stateSlug(value) { return STATE_TEXT[value] ? value : 'TODO'; }
        function stateText(value) { return STATE_TEXT[value] || text(value); }
        function stateIcon(value) { return STATE_ICON[value] || '○'; }
        function nodeStatus(node) {
          if (node.role !== 'leaf') { return { cls: 'parent', label: '父任务', icon: '▣' }; }
          if (node.closed) {
            if (node.state === 'CANCELLED') { return { cls: 'closed', label: '已取消', icon: '✕' }; }
            return { cls: 'closed', label: '已完成', icon: '✓' };
          }
          if (node.cycle) { return { cls: 'blocked', label: '依赖环', icon: '↻' }; }
          if (node.startable) { return { cls: 'startable', label: '可开工', icon: '▶' }; }
          if (node.state === 'DOING') { return { cls: 'doing', label: '进行中', icon: '◐' }; }
          if (!node.entryReady) { return { cls: 'blocked', label: '被阻塞', icon: '■' }; }
          return { cls: 'waiting', label: stateText(node.state), icon: stateIcon(node.state) };
        }
        function blockerLabel(item) {
          var position = item.dependencyPosition || ('id:' + item.dependencyId);
          return position + (item.inherited ? '（继承自 ' + (item.sourcePosition || '祖先') + '）' : '');
        }
        function blockerReason(reason) {
          if (reason === 'not_delivered') { return '未交付'; }
          if (reason === 'cycle') { return '依赖环'; }
          if (reason === 'aborted') { return '已中止'; }
          if (reason === 'cancelled') { return '已取消'; }
          if (reason === 'unknown') { return '未解析'; }
          return text(reason);
        }
        function conflictTooltip(node) {
          if (!node.conflicts.length) { return ''; }
          return node.conflicts.map(function (item) {
            var other = state.nodeById[item.otherTaskId];
            return '与 ' + (other ? other.position : item.otherTaskId) + ' 冲突：' + item.detail;
          }).join('；');
        }
        function nodeTooltip(node) {
          var lines = [];
          var status = nodeStatus(node);
          lines.push((node.position ? node.position + ' ' : '') + node.title);
          lines.push('状态：' + status.label + ' · Wave ' + node.wave + (node.role === 'parent' ? ' · 父任务' : ''));
          if (node.blockedBy.length) {
            lines.push('阻塞 ' + node.blockedBy.length + ' 项：' + node.blockedBy.map(blockerLabel).join(', '));
          }
          if (node.conflicts.length) { lines.push(conflictTooltip(node)); }
          return lines.join('\\n');
        }

        function edgePath(depBox, dependentBox, edgeKey) {
          var startX = depBox.x + depBox.w;
          var startY = depBox.y + depBox.h / 2;
          var endX = dependentBox.x;
          var endY = dependentBox.y + dependentBox.h / 2;
          if (depBox.x === dependentBox.x) {
            if (depBox.y === dependentBox.y) {
              var loopX = depBox.x - 26;
              return {
                d: 'M ' + Math.round(depBox.x) + ' ' + Math.round(startY) + ' C ' + loopX + ' ' + Math.round(startY - 26) + ' ' + loopX + ' ' + Math.round(endY + 26) + ' ' + Math.round(endX) + ' ' + Math.round(endY + 8),
                ex: Math.round(endX), ey: Math.round(endY + 8)
              };
            }
            var channel = depBox.x - COL_GAP / 2;
            return {
              d: 'M ' + Math.round(depBox.x) + ' ' + Math.round(startY) + ' H ' + Math.round(channel) + ' V ' + Math.round(endY) + ' H ' + Math.round(endX),
              ex: Math.round(endX), ey: Math.round(endY)
            };
          }
          var sourceChannel = depBox.x + depBox.w + COL_GAP / 2;
          var targetChannel = dependentBox.x - COL_GAP / 2;
          var waveDistance = Math.round((dependentBox.x - depBox.x) / (NODE_W + COL_GAP));
          if (waveDistance <= 1) {
            var midX = (startX + endX) / 2;
            return {
              d: 'M ' + Math.round(startX) + ' ' + Math.round(startY) + ' H ' + Math.round(midX) + ' V ' + Math.round(endY) + ' H ' + Math.round(endX),
              ex: Math.round(endX), ey: Math.round(endY)
            };
          }
          var lane = state.laneByEdge[edgeKey] || 0;
          var laneY = ROUTING_BASE + lane * LANE_GAP;
          return {
            d: 'M ' + Math.round(startX) + ' ' + Math.round(startY) + ' H ' + Math.round(sourceChannel) + ' V ' + Math.round(laneY) + ' H ' + Math.round(targetChannel) + ' V ' + Math.round(endY) + ' H ' + Math.round(endX),
            ex: Math.round(endX), ey: Math.round(endY)
          };
        }

        function drawGraph() {
          clear(graphEl);
          var columnsLayer = el('g', 'columns');
          var framesLayer = el('g', 'frames');
          var edgesLayer = el('g', 'edges');
          var nodesLayer = el('g', 'nodes');
          graphEl.appendChild(columnsLayer);
          graphEl.appendChild(framesLayer);
          graphEl.appendChild(edgesLayer);
          graphEl.appendChild(nodesLayer);
          state.nodeEls = {};
          state.edgeEls = [];
          state.frameEls = {};
          state.columnEls = {};
          var content = state.content;
          graphEl.setAttribute('viewBox', '0 0 ' + Math.round(content.w) + ' ' + Math.round(content.h));
          graphEl.setAttribute('width', String(Math.round(content.w * state.zoom)));
          graphEl.setAttribute('height', String(Math.round(content.h * state.zoom)));

          var visibleCounts = {};
          state.displayedLeaves.forEach(function (node) {
            visibleCounts[node.wave] = (visibleCounts[node.wave] || 0) + 1;
          });
          var startableCounts = {};
          state.displayedLeaves.forEach(function (node) {
            if (node.startable) { startableCounts[node.wave] = (startableCounts[node.wave] || 0) + 1; }
          });
          for (var wave = 0; wave < state.waveCount; wave += 1) {
            var x = LEFT + wave * (NODE_W + COL_GAP);
            var rows = state.columnRows[wave] || 0;
            var colBottom = Math.max(HEADER_TOP + HEADER_H + 18, state.top + Math.max(1, rows) * (NODE_H + ROW_GAP) + 18);
            var colGroup = el('g', 'column');
            colGroup.setAttribute('data-wave', String(wave));
            var colBox = el('rect', 'column__box');
            colBox.setAttribute('x', String(x - FRAME_PAD));
            colBox.setAttribute('y', String(HEADER_TOP));
            colBox.setAttribute('width', String(NODE_W + FRAME_PAD * 2));
            colBox.setAttribute('height', String(colBottom - HEADER_TOP));
            colBox.setAttribute('rx', '10');
            colGroup.appendChild(colBox);
            var label = el('text', 'column__label', 'Wave ' + wave);
            label.setAttribute('x', String(x));
            label.setAttribute('y', String(HEADER_TOP + 17));
            colGroup.appendChild(label);
            var meta = state.model.waveMeta.find(function (item) { return item.wave === wave; });
            var totalLeaves = meta ? meta.totalLeaves : (visibleCounts[wave] || 0);
            var hiddenHere = Math.max(0, totalLeaves - (visibleCounts[wave] || 0));
            var countText = (visibleCounts[wave] || 0) + ' 节点 · ' + (startableCounts[wave] || 0) + ' 可开工';
            if (hiddenHere > 0) { countText += (state.startableOnly ? ' · 过滤 ' : ' · 隐藏 ') + hiddenHere + ' 叶'; }
            if (state.startableOnly) { countText += '（可开工上下文）'; }
            var detail = el('text', 'column__count', countText);
            detail.setAttribute('data-col-count', String(wave));
            detail.setAttribute('x', String(x));
            detail.setAttribute('y', String(HEADER_TOP + 32));
            colGroup.appendChild(detail);
            columnsLayer.appendChild(colGroup);
            state.columnEls[wave] = { group: colGroup, count: detail };
          }

          var frameParents = state.nodeList.filter(function (node) {
            return node.role === 'parent' && !state.hidden[node.id] && !state.collapsed[node.id];
          });
          frameParents.sort(function (a, b) { return b.depth - a.depth; });
          frameParents.forEach(function (parent) {
            var descendants = descendantsOf(parent.id);
            var bounds = null;
            descendants.forEach(function (childId) {
              var box = state.boxes[childId];
              if (!box || box.kind !== 'leaf') { return; }
              if (!bounds) { bounds = { x: box.x, y: box.y, w: box.w, h: box.h }; return; }
              var right = Math.max(bounds.x + bounds.w, box.x + box.w);
              var bottom = Math.max(bounds.y + bounds.h, box.y + box.h);
              bounds.x = Math.min(bounds.x, box.x);
              bounds.y = Math.min(bounds.y, box.y);
              bounds.w = right - bounds.x;
              bounds.h = bottom - bounds.y;
            });
            if (!bounds) { return; }
            var group = el('g', 'frame');
            group.setAttribute('data-parent-id', parent.id);
            var rect = el('rect', 'frame__box');
            rect.setAttribute('x', String(bounds.x - FRAME_PAD));
            rect.setAttribute('y', String(bounds.y - FRAME_PAD - FRAME_HEAD));
            rect.setAttribute('width', String(bounds.w + FRAME_PAD * 2));
            rect.setAttribute('height', String(bounds.h + FRAME_PAD * 2 + FRAME_HEAD));
            rect.setAttribute('rx', '9');
            group.appendChild(rect);
            var frameLabel = el('text', 'frame__label', parent.position + ' 父任务组');
            frameLabel.setAttribute('x', String(bounds.x - FRAME_PAD + 8));
            frameLabel.setAttribute('y', String(bounds.y - FRAME_PAD - 6));
            group.appendChild(frameLabel);
            var hiddenCount = descendants.filter(function (id) { return state.hidden[id]; }).length;
            var badgeText = hiddenCount > 0 ? '展开 ' + hiddenCount : '收起';
            var badgeWidth = hiddenCount > 0 ? 58 : 34;
            var badge = el('g', 'frame__badge');
            badge.setAttribute('data-action', 'toggle-collapse');
            badge.setAttribute('data-id', parent.id);
            badge.setAttribute('role', 'button');
            badge.setAttribute('aria-label', (hiddenCount > 0 ? '展开' : '收起') + '父任务 ' + parent.position + ' 的子树');
            var badgeRect = el('rect', 'frame__badge-box');
            badgeRect.setAttribute('x', String(bounds.x + bounds.w + FRAME_PAD - badgeWidth - 6));
            badgeRect.setAttribute('y', String(bounds.y - FRAME_PAD - FRAME_HEAD + 3));
            badgeRect.setAttribute('width', String(badgeWidth));
            badgeRect.setAttribute('height', '15');
            badgeRect.setAttribute('rx', '7');
            badge.appendChild(badgeRect);
            var badgeLabel = el('text', 'frame__badge-text', badgeText);
            badgeLabel.setAttribute('x', String(bounds.x + bounds.w + FRAME_PAD - badgeWidth / 2 - 6));
            badgeLabel.setAttribute('y', String(bounds.y - FRAME_PAD - FRAME_HEAD + 14));
            badge.appendChild(badgeLabel);
            group.appendChild(badge);
            framesLayer.appendChild(group);
            state.frameEls[parent.id] = group;
          });

          state.collapsedParents.forEach(function (parent) {
            var box = state.boxes[parent.id];
            if (!box) { return; }
            var hiddenCount = descendantsOf(parent.id).filter(function (id) { return state.hidden[id]; }).length;
            if (hiddenCount === 0) { hiddenCount = parent.hiddenDescendantCount; }
            var group = el('g', 'frame is-collapsed');
            group.setAttribute('data-id', parent.id);
            group.setAttribute('tabindex', '0');
            group.setAttribute('role', 'button');
            group.setAttribute('aria-label', '父任务 ' + parent.position + '，已折叠并隐藏 ' + hiddenCount + ' 个叶任务，点击展开');
            var rect = el('rect', 'frame__box');
            rect.setAttribute('x', String(box.x));
            rect.setAttribute('y', String(box.y));
            rect.setAttribute('width', String(box.w));
            rect.setAttribute('height', String(box.h));
            rect.setAttribute('rx', '8');
            group.appendChild(rect);
            var label = el('text', 'node__position', parent.position + ' · 已折叠');
            label.setAttribute('x', String(box.x + 12));
            label.setAttribute('y', String(box.y + 26));
            group.appendChild(label);
            var sub = el('text', 'node__state', '隐藏 ' + hiddenCount + ' 个叶任务 · 点击展开');
            sub.setAttribute('x', String(box.x + 12));
            sub.setAttribute('y', String(box.y + 44));
            group.appendChild(sub);
            var badge = el('g', 'frame__badge');
            badge.setAttribute('data-action', 'toggle-collapse');
            badge.setAttribute('data-id', parent.id);
            badge.setAttribute('role', 'button');
            badge.setAttribute('aria-label', '展开父任务 ' + parent.position);
            var badgeRect = el('rect', 'frame__badge-box');
            badgeRect.setAttribute('x', String(box.x + box.w - 54));
            badgeRect.setAttribute('y', String(box.y + box.h - 22));
            badgeRect.setAttribute('width', '44');
            badgeRect.setAttribute('height', '15');
            badgeRect.setAttribute('rx', '7');
            badge.appendChild(badgeRect);
            var badgeText = el('text', 'frame__badge-text', '展开');
            badgeText.setAttribute('x', String(box.x + box.w - 32));
            badgeText.setAttribute('y', String(box.y + box.h - 11));
            badge.appendChild(badgeText);
            group.appendChild(badge);
            svgTitle(group, '父任务 ' + parent.position + ' · 隐藏 ' + hiddenCount + ' 叶');
            framesLayer.appendChild(group);
            state.nodeEls[parent.id] = group;
          });

          state.displayedEdges.forEach(function (edge) {
            var depBox = state.boxes[edge.to];
            var dependentBox = state.boxes[edge.from];
            if (!depBox || !dependentBox || depBox.kind !== 'leaf' || dependentBox.kind !== 'leaf') { return; }
            var dependency = state.nodeById[edge.to];
            var dependent = state.nodeById[edge.from];
            var edgeKey = edge.from + '->' + edge.to;
            var geometry = edgePath(depBox, dependentBox, edgeKey);
            var satisfied = dependency.closed;
            var cyclic = dependent.cycle && dependency.wave === dependent.wave;
            var kindClass = cyclic ? ' cycle' : (satisfied ? ' satisfied' : '');
            var group = el('g', 'edge');
            group.setAttribute('data-from', edge.from);
            group.setAttribute('data-to', edge.to);
            group.setAttribute('data-dependent-wave', String(dependent.wave));
            group.setAttribute('data-dependency-wave', String(dependency.wave));
            var line = el('path', 'edge__line' + kindClass);
            line.setAttribute('d', geometry.d);
            group.appendChild(line);
            var arrow = el('polygon', 'arrow' + kindClass);
            arrow.setAttribute('points', (geometry.ex - 8) + ',' + (geometry.ey - 4) + ' ' + (geometry.ex - 8) + ',' + (geometry.ey + 4) + ' ' + geometry.ex + ',' + geometry.ey);
            group.appendChild(arrow);
            svgTitle(group, '依赖：' + dependency.position + ' → ' + dependent.position + (satisfied ? '（已完成依赖）' : ''));
            edgesLayer.appendChild(group);
            state.edgeEls.push({ from: edge.from, to: edge.to, group: group, dependentWave: dependent.wave, dependencyWave: dependency.wave });
          });

          state.displayedLeaves.forEach(function (node) {
            var box = state.boxes[node.id];
            if (!box) { return; }
            var status = nodeStatus(node);
            var group = el('g', 'node');
            group.setAttribute('data-id', node.id);
            group.setAttribute('data-wave', String(node.wave));
            group.setAttribute('tabindex', '0');
            group.setAttribute('role', 'button');
            group.setAttribute('aria-label', node.position + ' ' + node.title + '，' + status.label + '，Wave ' + node.wave);
            svgTitle(group, nodeTooltip(node));
            var rect = el('rect', 'node__box');
            rect.setAttribute('x', String(box.x));
            rect.setAttribute('y', String(box.y));
            rect.setAttribute('width', String(box.w));
            rect.setAttribute('height', String(box.h));
            rect.setAttribute('rx', '9');
            group.appendChild(rect);
            var rail = el('rect', 'node__rail');
            rail.setAttribute('x', String(box.x + 1));
            rail.setAttribute('y', String(box.y + 1));
            rail.setAttribute('width', '5');
            rail.setAttribute('height', String(box.h - 2));
            rail.setAttribute('fill', 'var(--state-' + stateSlug(node.state) + ')');
            group.appendChild(rail);
            var indent = Math.min(2, Math.max(0, node.depth - 1)) * 8;
            var textX = box.x + 14 + indent;
            var positionText = el('text', 'node__position', node.position);
            positionText.setAttribute('x', String(textX));
            positionText.setAttribute('y', String(box.y + 20));
            group.appendChild(positionText);
            var titleText = el('text', 'node__title', truncate(node.title, 20));
            titleText.setAttribute('x', String(textX + 56));
            titleText.setAttribute('y', String(box.y + 20));
            group.appendChild(titleText);
            var stateLine = el('text', 'node__state', status.icon + ' ' + status.label + ' · ' + stateText(node.state));
            stateLine.setAttribute('x', String(textX));
            stateLine.setAttribute('y', String(box.y + 38));
            group.appendChild(stateLine);
            var parentNode = node.parentId ? state.nodeById[node.parentId] : null;
            if (parentNode) {
              var parentLine = el('text', 'node__parent', '↳ 父任务组 ' + parentNode.position);
              parentLine.setAttribute('x', String(textX));
              parentLine.setAttribute('y', String(box.y + 74));
              group.appendChild(parentLine);
            }
            if (node.role === 'leaf' && node.blockedBy.length > 0) {
              var names = node.blockedBy.slice(0, 2).map(function (item) { return item.dependencyPosition || ('id:' + item.dependencyId); }).join(', ');
              var more = node.blockedBy.length > 2 ? ' +' + (node.blockedBy.length - 2) : '';
              var blockText = '■ 阻塞 ' + node.blockedBy.length + '：' + names + more;
              var blockLine = el('text', 'node__block', truncate(blockText, 30));
              blockLine.setAttribute('x', String(textX));
              blockLine.setAttribute('y', String(box.y + 56));
              group.appendChild(blockLine);
            } else if (node.role === 'leaf' && node.cycle) {
              var cycleLine = el('text', 'node__block', '↻ 在依赖环上');
              cycleLine.setAttribute('x', String(textX));
              cycleLine.setAttribute('y', String(box.y + 56));
              group.appendChild(cycleLine);
            } else if (node.role === 'leaf' && node.startable) {
              var readyLine = el('text', 'node__state', '▶ 立即可开工 · 未完成依赖 0');
              readyLine.setAttribute('x', String(textX));
              readyLine.setAttribute('y', String(box.y + 56));
              group.appendChild(readyLine);
            } else if (node.role === 'leaf' && node.closed) {
              var closedLine = el('text', 'node__state', '✓ 已完成/已关闭（不计入波次阻塞）');
              closedLine.setAttribute('x', String(textX));
              closedLine.setAttribute('y', String(box.y + 56));
              group.appendChild(closedLine);
            }
            if (node.conflicts.length > 0) {
              var badge = el('g', 'node__conflict');
              var badgeRect = el('rect');
              badgeRect.setAttribute('x', String(box.x + box.w - 28));
              badgeRect.setAttribute('y', String(box.y + 5));
              badgeRect.setAttribute('width', '22');
              badgeRect.setAttribute('height', '16');
              badgeRect.setAttribute('rx', '8');
              badgeRect.setAttribute('fill', 'var(--danger)');
              badge.appendChild(badgeRect);
              var badgeText = el('text', 'node__badge-text', '!');
              badgeText.setAttribute('x', String(box.x + box.w - 17));
              badgeText.setAttribute('y', String(box.y + 17));
              badgeText.setAttribute('text-anchor', 'middle');
              badge.appendChild(badgeText);
              group.appendChild(badge);
            }
            if (node.role === 'leaf' && node.depth > 1) {
              group.appendChild(el('rect', 'node__rail'));
            }
            nodesLayer.appendChild(group);
            state.nodeEls[node.id] = group;
          });

          if (!state.displayedLeaves.length && !state.collapsedParents.length) {
            doc.getElementById('canvas-empty').hidden = false;
          } else {
            doc.getElementById('canvas-empty').hidden = true;
          }
          applyZoom();
        }

        function applyZoom() {
          graphEl.setAttribute('width', String(Math.round(state.content.w * state.zoom)));
          graphEl.setAttribute('height', String(Math.round(state.content.h * state.zoom)));
        }

        function searchMatches() {
          var query = state.query.trim().toLowerCase();
          if (!query) { return null; }
          var matches = {};
          state.nodeList.forEach(function (node) {
            var haystack = (node.position + ' ' + node.title).toLowerCase();
            if (haystack.indexOf(query) !== -1) { matches[node.id] = true; }
          });
          return matches;
        }

        function dependencyChain(id) {
          var chain = {};
          if (!id) { return chain; }
          chain[id] = true;
          var byDependent = {};
          var byDependency = {};
          state.edges.forEach(function (edge) {
            if (!byDependent[edge.from]) { byDependent[edge.from] = []; }
            if (!byDependency[edge.to]) { byDependency[edge.to] = []; }
            byDependent[edge.from].push(edge.to);
            byDependency[edge.to].push(edge.from);
          });
          var walk = function (startId, map) {
            var stack = [startId];
            while (stack.length) {
              var current = stack.pop();
              toArray(map[current]).forEach(function (nextId) {
                if (!state.nodeById[nextId] || chain[nextId]) { return; }
                chain[nextId] = true;
                stack.push(nextId);
              });
            }
          };
          walk(id, byDependent);
          walk(id, byDependency);
          return chain;
        }

        function applyVisual() {
          var matches = searchMatches();
          var chain = dependencyChain(state.selected);
          var focus = state.focusWave;
          var selected = state.selected;
          Object.keys(state.nodeEls).forEach(function (id) {
            var node = state.nodeById[id];
            var group = state.nodeEls[id];
            if (!node) {
              if (focus !== null && id) {
                var colParentWave = null;
                state.collapsedParents.forEach(function (parent) {
                  if (parent.id === id) { colParentWave = parent.wave; }
                });
                if (colParentWave !== null) {
                  if (focus !== null && colParentWave !== focus) { group.setAttribute('class', group.getAttribute('class') + ' is-dim'); }
                }
              }
              return;
            }
            var status = nodeStatus(node);
            var dim = false;
            if (state.filter !== 'all' && node.state !== state.filter) { dim = true; }
            if (matches && !matches[id]) { dim = true; }
            if (selected && !chain[id]) { dim = true; }
            if (focus !== null && node.wave !== focus) { dim = true; }
            var classes = ['node'];
            if (node.role === 'parent') { classes = ['frame', 'is-collapsed']; }
            if (selected === id) { classes.push('is-selected'); }
            if (chain[id] && selected !== id) { classes.push('is-chain'); }
            if (matches && matches[id]) { classes.push('is-match'); }
            if (dim) { classes.push('is-dim'); }
            if (focus !== null && node.wave === focus) { classes.push('is-lit'); }
            if (status.cls === 'closed') { classes.push('is-closed'); }
            if (status.cls === 'startable') { classes.push('is-startable'); }
            if (status.cls === 'blocked') { classes.push('is-blocked'); }
            if (status.cls === 'doing') { classes.push('is-doing'); }
            if (node.cycle) { classes.push('is-cycle'); }
            if (node.conflicts.length) { classes.push('is-conflict'); }
            group.setAttribute('class', classes.join(' '));
            group.setAttribute('aria-pressed', selected === id ? 'true' : 'false');
          });
          state.edgeEls.forEach(function (entry) {
            var dim = false;
            if (state.filter !== 'all') {
              var depNode = state.nodeById[entry.to];
              var dependentNode = state.nodeById[entry.from];
              if ((depNode && depNode.state !== state.filter) || (dependentNode && dependentNode.state !== state.filter)) { dim = true; }
            }
            if (matches && !matches[entry.from] && !matches[entry.to]) { dim = true; }
            if (selected && !(chain[entry.from] && chain[entry.to])) { dim = true; }
            var lit = focus !== null && entry.dependentWave === focus;
            if (focus !== null && !lit) { dim = true; }
            entry.group.setAttribute('class', 'edge' + (lit ? ' is-lit' : '') + (dim ? ' is-dim' : ''));
          });
          for (var wave = 0; wave < state.waveCount; wave += 1) {
            var column = state.columnEls[wave];
            if (column) {
              column.group.setAttribute('class', 'column' + (focus === wave ? ' is-focus' : ''));
            }
          }
        }

        function renderWarnings() {
          var host = doc.getElementById('warnings');
          clear(host);
          var hasWarning = false;
          var warnings = state.model.warnings || {};
          var unresolved = toArray(warnings.unresolvedEdges);
          if (unresolved.length) {
            hasWarning = true;
            var item = html('div', 'warnings__item');
            item.appendChild(html('span', 'warnings__tag', '未解析依赖 ' + unresolved.length + ' 条'));
            item.appendChild(html('span', null, unresolved.map(function (edge) {
              return (edge.fromPosition || edge.fromTaskId) + ' (id:' + edge.fromTaskId + ') → id:' + edge.toTaskId;
            }).join('；')));
            host.appendChild(item);
          }
          var cycles = toArray(warnings.cycles);
          if (cycles.length) {
            hasWarning = true;
            cycles.forEach(function (cycle) {
              var item = html('div', 'warnings__item');
              item.appendChild(html('span', 'warnings__tag', '依赖环'));
              var ids = toArray(cycle.taskIds);
              var positions = toArray(cycle.positions);
              var parts = ids.map(function (id, index) { return (positions[index] || id) + ' (id:' + id + ')'; });
              item.appendChild(html('span', null, parts.join(' → ') + (parts.length ? ' → ' + parts[0] : '')));
              host.appendChild(item);
            });
          }
          var hiddenLeavesNow = 0;
          var hiddenEdgesNow = 0;
          state.model.edges.forEach(function (edge) {
            if (state.hidden[edge.from] || state.hidden[edge.to]) { hiddenEdgesNow += 1; }
          });
          state.model.nodes.forEach(function (node) {
            if (node.role === 'leaf' && state.hidden[node.id]) { hiddenLeavesNow += 1; }
          });
          var initialHidden = num(warnings.hiddenLeaves, 0);
          var omittedInitial = num(warnings.omittedDependencies, 0);
          if (hiddenLeavesNow > 0 || omittedInitial > 0 || initialHidden > 0) {
            hasWarning = true;
            var collapseItem = html('div', 'warnings__item warnings__note');
            var parts = [];
            if (hiddenLeavesNow > 0) { parts.push('当前折叠隐藏 ' + hiddenLeavesNow + ' 个叶任务'); }
            if (initialHidden > 0) { parts.push('初始深度折叠已隐藏 ' + initialHidden + ' 个叶任务'); }
            if (omittedInitial > 0 || hiddenEdgesNow > 0) {
              parts.push('省略 ' + (omittedInitial + hiddenEdgesNow) + ' 条指向隐藏节点的依赖边（不重连到父节点）');
            }
            parts.push('列标题节点数仅按可见叶计算');
            collapseItem.appendChild(html('span', 'warnings__tag', '省略说明'));
            collapseItem.appendChild(html('span', null, parts.join('；')));
            host.appendChild(collapseItem);
          }
          host.hidden = !hasWarning;
        }

        function renderHeader() {
          var model = state.model;
          doc.getElementById('change-name').textContent = model.change || '任务图';
          var stats = model.stats || {};
          var parts = [];
          parts.push('波次列视图');
          parts.push(state.waveCount + ' 波');
          if (model.mode === 'replay') {
            parts.push('时间戳回放可用（' + num(stats.timestampedLeaves, 0) + ' 条）');
          }
          var unparsed = num(stats.unparsedTimestamps, 0);
          if (unparsed) { parts.push(unparsed + ' 条不可解析时间戳'); }
          parts.push(num(stats.leaves, 0) + ' 个叶任务，已完成 ' + num(stats.doneLeaves, 0));
          parts.push(num(stats.nodes, model.nodes.length) + ' 个可见节点');
          if (num(stats.hiddenLeaves, 0) > 0) { parts.push('隐藏 ' + num(stats.hiddenLeaves, 0) + ' 叶'); }
          if (num(stats.unresolvedDependencies, 0) > 0) { parts.push('未解析依赖 ' + num(stats.unresolvedDependencies, 0)); }
          if (num(stats.conflictPairs, 0) > 0) { parts.push('同波冲突 ' + num(stats.conflictPairs, 0)); }
          parts.push('模板 ' + (model.template || 'task-graph-html-v1'));
          doc.getElementById('mode-line').textContent = parts.join(' · ');
          doc.getElementById('timeline-legend').textContent = '波次步进：每一步只高亮当前波次节点及其入边（左侧被依赖节点 → 右侧依赖方），并显示该波次可开工数量';
          doc.title = (model.change ? model.change + ' · ' : '') + '任务图';
        }

        function renderFilters() {
          var host = doc.getElementById('state-filters');
          clear(host);
          var counts = {};
          state.model.nodes.forEach(function (node) {
            if (node.role !== 'leaf') { return; }
            counts[node.state] = (counts[node.state] || 0) + 1;
          });
          var all = html('button', 'chip', '全部');
          all.type = 'button';
          all.setAttribute('aria-pressed', state.filter === 'all' ? 'true' : 'false');
          all.appendChild(html('span', 'chip__count', String(state.displayedLeaves ? state.displayedLeaves.length : 0)));
          all.setAttribute('data-filter', 'all');
          host.appendChild(all);
          STATE_ORDER.forEach(function (name) {
            if (!counts[name]) { return; }
            var chip = html('button', 'chip');
            chip.type = 'button';
            var dot = html('span', 'chip__dot state-' + name);
            chip.appendChild(dot);
            chip.appendChild(html('span', null, stateText(name)));
            chip.appendChild(html('span', 'chip__count', String(counts[name])));
            chip.setAttribute('aria-pressed', state.filter === name ? 'true' : 'false');
            chip.setAttribute('data-filter', name);
            host.appendChild(chip);
          });
        }

        function renderWaves() {
          var host = doc.getElementById('wave-chips');
          clear(host);
          for (var wave = 0; wave < state.waveCount; wave += 1) {
            var chip = html('button', 'chip', 'Wave ' + wave);
            chip.type = 'button';
            chip.setAttribute('aria-pressed', state.focusWave === wave ? 'true' : 'false');
            chip.setAttribute('data-wave', String(wave));
            host.appendChild(chip);
          }
          var toggle = doc.getElementById('wave-toggle');
          toggle.setAttribute('aria-pressed', state.focusWave !== null ? 'true' : 'false');
          var startable = doc.getElementById('startable-filter');
          startable.setAttribute('aria-pressed', state.startableOnly ? 'true' : 'false');
        }

        function waveStartableCount(index) {
          var count = 0;
          state.displayedLeaves.forEach(function (node) {
            if (node.wave === index && node.startable) { count += 1; }
          });
          return count;
        }
        function waveVisibleCount(index) {
          var count = 0;
          state.displayedLeaves.forEach(function (node) {
            if (node.wave === index) { count += 1; }
          });
          return count;
        }

        function updateClock() {
          var total = Math.max(0, state.waveCount - 1);
          var index = clamp(state.stepIndex, 0, total);
          var summary = 'Wave ' + index + ' / ' + total + ' · 可开工 ' + waveStartableCount(index) + ' / ' + waveVisibleCount(index) + ' 节点';
          if (state.startableOnly) { summary += ' · 可开工过滤开启'; }
          doc.getElementById('clock').textContent = summary;
          var ratio = total === 0 ? 1 : index / total;
          doc.getElementById('scrub').value = String(Math.round(ratio * 1000));
          doc.getElementById('fill').style.width = (ratio * 100).toFixed(1) + '%';
          var play = doc.getElementById('play');
          play.textContent = state.playing ? '暂停' : '播放';
          play.setAttribute('aria-pressed', state.playing ? 'true' : 'false');
          doc.getElementById('wave-prev').disabled = index <= 0;
          doc.getElementById('wave-next').disabled = index >= total;
        }

        function applyWave(index) {
          var total = Math.max(0, state.waveCount - 1);
          state.stepIndex = clamp(index, 0, total);
          state.focusWave = state.stepIndex;
          updateClock();
          applyVisual();
        }

        function setPlaying(playing) {
          state.playing = playing && !state.reduced;
          if (state.playing && state.focusWave === null) {
            state.focusWave = state.stepIndex;
            applyVisual();
          }
          updateClock();
          if (state.playing) {
            if (!state.raf) {
              state.lastTick = 0;
              state.raf = window.requestAnimationFrame(tick);
            }
          } else if (state.raf) {
            window.cancelAnimationFrame(state.raf);
            state.raf = 0;
          }
        }

        function tick(stamp) {
          if (!state.playing) { state.raf = 0; return; }
          if (!state.lastTick) { state.lastTick = stamp; }
          var elapsed = stamp - state.lastTick;
          var interval = STEP_MS / Math.max(0.25, state.speed);
          if (elapsed >= interval) {
            state.lastTick = stamp;
            var total = Math.max(0, state.waveCount - 1);
            if (state.stepIndex >= total) {
              state.stepIndex = 0;
            } else {
              state.stepIndex += 1;
            }
            state.focusWave = state.stepIndex;
            updateClock();
            applyVisual();
          }
          state.raf = window.requestAnimationFrame(tick);
        }

        function renderChanges() {
          var sidebar = doc.getElementById('sidebar');
          var list = doc.getElementById('change-list');
          var serve = state.serve;
          clear(list);
          if (!serve) {
            sidebar.hidden = true;
            return;
          }
          sidebar.hidden = false;
          var changes = state.model.changes;
          if (!changes.length) {
            list.appendChild(html('p', 'sidebar__status', '没有可读的变更'));
            return;
          }
          changes.forEach(function (change) {
            var button = html('button', 'change');
            button.type = 'button';
            button.setAttribute('role', 'option');
            button.setAttribute('aria-selected', change.name === (serve.change || state.model.change) ? 'true' : 'false');
            if (change.status !== 'ready') { button.disabled = true; }
            button.appendChild(html('span', 'change__name', change.name));
            var metaText = change.status === 'ready'
              ? change.deliveredLeafCount + '/' + change.leafCount + ' 已交付'
              : (change.status === 'invalid' ? '清单无法解析' : '仅支持 Org 清单');
            if (change.reason) { metaText = metaText + ' · ' + change.reason; }
            button.appendChild(html('span', 'change__meta', metaText));
            button.setAttribute('data-change', change.name);
            list.appendChild(button);
          });
        }

        function render() {
          reindex();
          computeLayout();
          drawGraph();
          renderHeader();
          renderFilters();
          renderWaves();
          renderChanges();
          renderWarnings();
          renderDetail();
          setTheme(state.theme);
          updateClock();
          applyVisual();
        }

        function setTheme(theme) {
          state.theme = theme === 'light' ? 'light' : 'dark';
          doc.documentElement.setAttribute('data-theme', state.theme);
          var button = doc.getElementById('theme-toggle');
          button.textContent = state.theme === 'light' ? '深色主题' : '浅色主题';
          button.setAttribute('aria-pressed', state.theme === 'light' ? 'true' : 'false');
        }

        function setFilter(name) {
          state.filter = name;
          renderFilters();
          applyVisual();
        }

        function showStatus(message, isError) {
          var bar = doc.getElementById('status-bar');
          if (!message) { bar.hidden = true; bar.textContent = ''; return; }
          bar.hidden = false;
          bar.textContent = message;
          if (isError) { bar.classList.add('is-error'); } else { bar.classList.remove('is-error'); }
        }

        function fitView() {
          var viewport = doc.getElementById('viewport');
          var available = Math.max(200, viewport.clientWidth - 24);
          state.zoom = clamp(available / state.content.w, 0.25, 1.2);
          applyZoom();
        }

        function zoomAt(factor) {
          state.zoom = clamp(state.zoom * factor, 0.2, 4);
          applyZoom();
        }

        function section(title, fill) {
          var box = html('section', 'detail__section');
          box.appendChild(html('h3', null, title));
          var host = html('div');
          box.appendChild(host);
          fill(host);
          return box;
        }

        function safeHref(href) {
          if (typeof href !== 'string' || href === '') { return null; }
          var probe = href.trim();
          if (!probe) { return null; }
          var colon = probe.indexOf(':');
          var slash = probe.indexOf('/');
          if (colon === -1 || (slash !== -1 && colon > slash) || probe.charAt(0) === '#') { return probe; }
          var scheme = probe.slice(0, colon).toLowerCase();
          if (scheme === 'http' || scheme === 'https') { return probe; }
          return null;
        }

        function inlineText(node) {
          if (node === null || node === undefined) { return ''; }
          if (typeof node === 'string') { return node; }
          if (!isObject(node)) { return String(node); }
          if (node.text !== undefined) { return text(node.text); }
          if (node.value !== undefined) { return text(node.value); }
          if (Array.isArray(node.children)) { return node.children.map(inlineText).join(''); }
          if (Array.isArray(node.inlines)) { return node.inlines.map(inlineText).join(''); }
          return '';
        }

        function renderInlines(host, inlines) {
          if (typeof inlines === 'string') { host.appendChild(doc.createTextNode(inlines)); return; }
          toArray(inlines).forEach(function (inline) {
            if (typeof inline === 'string') { host.appendChild(doc.createTextNode(inline)); return; }
            if (!isObject(inline)) { return; }
            var type = text(inline.type || inline.kind);
            if (type === 'code' || type === 'inline-code' || type === 'verbatim') {
              host.appendChild(html('code', 'org-code', inlineText(inline)));
              return;
            }
            if (type === 'bold' || type === 'strong') {
              var strong = html('strong');
              renderInlines(strong, inline.children || inline.inlines || inline.text);
              host.appendChild(strong);
              return;
            }
            if (type === 'italic' || type === 'emphasis') {
              var emphasis = html('em');
              renderInlines(emphasis, inline.children || inline.inlines || inline.text);
              host.appendChild(emphasis);
              return;
            }
            if (type === 'link') {
              var href = safeHref(inline.href || inline.url);
              if (href) {
                var link = html('a', 'org-link', inlineText(inline));
                link.setAttribute('href', href);
                link.setAttribute('rel', 'noopener noreferrer');
                host.appendChild(link);
              } else {
                host.appendChild(doc.createTextNode(inlineText(inline)));
              }
              return;
            }
            host.appendChild(doc.createTextNode(inlineText(inline)));
          });
        }

        function renderBlock(block) {
          if (!isObject(block)) {
            var paragraph = html('p', 'org-paragraph');
            paragraph.textContent = text(block);
            return paragraph;
          }
          var type = text(block.type || block.kind);
          if (type === 'heading') {
            var level = clamp(num(block.level, 2), 2, 4);
            var heading = html('h4', 'org-heading');
            heading.setAttribute('data-level', String(level));
            if (block.text !== undefined && !block.inlines) {
              heading.textContent = text(block.text);
            } else {
              renderInlines(heading, block.inlines || block.children || block.spans);
            }
            return heading;
          }
          if (type === 'list' || type === 'ordered-list' || type === 'bullet-list') {
            var ordered = block.ordered === true || type === 'ordered-list';
            var list = html(ordered ? 'ol' : 'ul', 'org-list');
            toArray(block.items || block.children).forEach(function (item) {
              var entry = html('li');
              if (isObject(item) && (item.blocks || item.children) && item.type !== 'paragraph') {
                toArray(item.blocks || item.children).forEach(function (child) {
                  entry.appendChild(renderBlock(isObject(child) ? child : { type: 'paragraph', text: child }));
                });
              } else if (isObject(item) && Array.isArray(item.inlines)) {
                renderInlines(entry, item.inlines);
              } else if (isObject(item) && item.text !== undefined) {
                entry.textContent = text(item.text);
              } else {
                entry.textContent = text(item);
              }
              list.appendChild(entry);
            });
            return list;
          }
          if (type === 'source' || type === 'source-block' || type === 'code-block') {
            var pre = html('pre', 'org-source');
            pre.textContent = text(block.text || block.value || block.code);
            return pre;
          }
          if (type === 'drawer' || type === 'property-drawer') {
            var drawer = html('dl', 'org-drawer');
            toArray(block.entries || block.properties || block.items).forEach(function (entry) {
              var key = isObject(entry) ? text(entry.key || entry.name) : '';
              var value = isObject(entry) ? text(entry.value) : text(entry);
              drawer.appendChild(html('dt', null, key));
              drawer.appendChild(html('dd', null, value));
            });
            return drawer;
          }
          var body = html('p', 'org-paragraph');
          if (Array.isArray(block.inlines) || Array.isArray(block.children)) {
            renderInlines(body, block.inlines || block.children);
          } else if (block.text !== undefined) {
            body.textContent = text(block.text);
          } else {
            body.textContent = JSON.stringify(block);
          }
          return body;
        }

        function renderBlocks(host, blocks) {
          if (!Array.isArray(blocks) || !blocks.length) {
            host.appendChild(html('p', 'detail__empty', '无'));
            return;
          }
          blocks.forEach(function (block) { host.appendChild(renderBlock(block)); });
        }

        function relatedButton(id, suffix) {
          var node = state.nodeById[id];
          var button = html('button', 'detail__link');
          button.type = 'button';
          button.appendChild(html('span', 'detail__link-position', node ? node.position : 'id:' + id));
          button.appendChild(html('span', 'detail__link-title', (node ? node.title : '未解析') + (suffix ? ' · ' + suffix : '')));
          button.setAttribute('data-select', id);
          return button;
        }

        function renderDetail() {
          var detail = doc.getElementById('detail');
          var body = doc.getElementById('detail-body');
          var title = doc.getElementById('detail-title');
          clear(body);
          var node = state.selected ? state.nodeById[state.selected] : null;
          if (!node) {
            detail.hidden = true;
            title.textContent = '';
            return;
          }
          detail.hidden = false;
          title.textContent = (node.position ? node.position + ' ' : '') + node.title;
          var meta = html('div', 'detail__meta');
          var status = nodeStatus(node);
          meta.appendChild(html('span', 'chip chip--state state-' + stateSlug(node.state), status.icon + ' ' + status.label + ' · ' + stateText(node.state)));
          meta.appendChild(html('span', 'detail__hint', 'Wave ' + node.wave));
          if (node.role) { meta.appendChild(html('span', 'detail__hint', '角色 ' + node.role + (node.roleHint ? ' · hint ' + node.roleHint : ''))); }
          if (node.depth !== 0) { meta.appendChild(html('span', 'detail__hint', '层级 ' + node.depth + '（树深度，仅用于包含缩进）')); }
          if (node.startable) { meta.appendChild(html('span', 'chip chip--state state-DONE', '▶ 立即可开工')); }
          if (!node.entryReady && node.role === 'leaf' && !node.closed) { meta.appendChild(html('span', 'chip chip--state state-ABORTED', '■ 被未完成依赖阻塞')); }
          if (node.cycle) { meta.appendChild(html('span', 'chip chip--danger', '↻ 依赖环')); }
          if (node.conflicts.length) { meta.appendChild(html('span', 'chip chip--danger', '! 同波冲突 ' + node.conflicts.length)); }
          body.appendChild(meta);

          body.appendChild(section('阻塞它的直接依赖（blocked-by）', function (host) {
            if (!node.blockedBy.length) { host.appendChild(html('p', 'detail__empty', '无（entry ready）')); return; }
            node.blockedBy.forEach(function (item) {
              var row = html('div', 'blocked-item');
              var button = relatedButton(item.dependencyId, blockerReason(item.reason) + (item.inherited ? ' · 继承自 ' + (item.sourcePosition || '祖先') : ''));
              row.appendChild(button);
              host.appendChild(row);
            });
          }));
          body.appendChild(section('同波冲突', function (host) {
            if (!node.conflicts.length) { host.appendChild(html('p', 'detail__empty', '无')); return; }
            node.conflicts.forEach(function (item) {
              var other = state.nodeById[item.otherTaskId];
              var row = html('div', 'conflict-item');
              row.appendChild(html('span', null, '与 ' + (other ? other.position : item.otherTaskId) + '：' + item.detail));
              host.appendChild(row);
            });
          }));
          body.appendChild(section('depends-on（直接与继承依赖）', function (host) {
            var ids = [];
            node.waveDependencies.concat(node.dependencies).forEach(function (id) { if (ids.indexOf(id) === -1) { ids.push(id); } });
            if (!ids.length) { host.appendChild(html('p', 'detail__empty', '无')); return; }
            var list = html('div', 'detail__list');
            ids.forEach(function (id) {
              var suffix = node.incompleteDependencies.indexOf(id) === -1 ? '已完成' : '未完成';
              list.appendChild(relatedButton(id, suffix));
            });
            host.appendChild(list);
          }));
          body.appendChild(section('被依赖（dependents）', function (host) {
            if (!node.dependents.length) { host.appendChild(html('p', 'detail__empty', '无')); return; }
            var list = html('div', 'detail__list');
            node.dependents.forEach(function (id) { list.appendChild(relatedButton(id, '')); });
            host.appendChild(list);
          }));
          body.appendChild(section('写入范围（:FILES:）', function (host) {
            if (!node.files.length) { host.appendChild(html('p', 'detail__empty', '无')); return; }
            var wrap = html('div', 'detail__chips');
            node.files.forEach(function (file) { wrap.appendChild(html('span', 'chip chip--code', file)); });
            host.appendChild(wrap);
          }));
          body.appendChild(section('独占资源（:RESOURCES:）', function (host) {
            if (!node.resources.length) { host.appendChild(html('p', 'detail__empty', '无')); return; }
            var wrap = html('div', 'detail__chips');
            node.resources.forEach(function (resource) { wrap.appendChild(html('span', 'chip chip--code', resource)); });
            host.appendChild(wrap);
          }));
          body.appendChild(section('角色提示（role hint / driver）', function (host) {
            var rows = [];
            if (node.role) { rows.push(['结构角色', node.role]); }
            if (node.roleHint) { rows.push([':ROLE: hint', node.roleHint]); }
            if (node.effort) { rows.push([':EFFORT:', node.effort]); }
            if (node.driver) { rows.push([':DRIVER:', node.driver]); }
            if (!rows.length) { host.appendChild(html('p', 'detail__empty', '无')); return; }
            rows.forEach(function (row) {
              var line = html('div', 'detail__row');
              line.appendChild(html('span', 'detail__hint', row[0]));
              line.appendChild(html('span', null, row[1]));
              host.appendChild(line);
            });
          }));
          body.appendChild(section('描述', function (host) { renderBlocks(host, node.descriptionBlocks); }));
          body.appendChild(section('验收标准', function (host) { renderBlocks(host, node.criteriaBlocks); }));
          body.appendChild(section('证据摘要', function (host) {
            if (!node.evidenceSummaries.length) { host.appendChild(html('p', 'detail__empty', '无')); return; }
            node.evidenceSummaries.forEach(function (item) {
              var card = html('div', 'evidence');
              var head = html('div', 'evidence__head');
              head.appendChild(html('span', 'evidence__result', item.result || '记录'));
              if (item.recordedAt) { head.appendChild(html('span', null, item.recordedAt)); }
              card.appendChild(head);
              if (item.summary) { card.appendChild(html('p', 'evidence__line', item.summary)); }
              host.appendChild(card);
            });
          }));
          if (node.evidenceBlocks.length) {
            body.appendChild(section('证据正文', function (host) { renderBlocks(host, node.evidenceBlocks); }));
          } else if (state.serve && state.serve.evidenceUrl) {
            body.appendChild(section('证据正文', function (host) {
              var button = html('button', 'button', '加载证据全文');
              button.type = 'button';
              button.setAttribute('data-action', 'load-evidence');
              button.setAttribute('data-id', node.id);
              host.appendChild(button);
            }));
          }
          if (node.role === 'parent' && state.children[node.id] && state.children[node.id].length) {
            body.appendChild(section('子树', function (host) {
              var button = html('button', 'button', state.collapsed[node.id] ? '展开子树' : '收起子树');
              button.type = 'button';
              button.setAttribute('data-action', 'toggle-collapse');
              button.setAttribute('data-id', node.id);
              host.appendChild(button);
            }));
          }
          var evidenceHost = html('div', 'detail__evidence-host');
          evidenceHost.id = 'evidence-host';
          body.appendChild(evidenceHost);
        }

        function loadEvidence(id) {
          var node = state.nodeById[id];
          var serve = state.serve;
          if (!node || !serve || !serve.evidenceUrl) { return; }
          var host = doc.getElementById('evidence-host');
          if (!host) { return; }
          clear(host);
          host.appendChild(html('p', 'detail__hint', '正在加载…'));
          var url = serve.evidenceUrl + '?change=' + encodeURIComponent(serve.change || state.model.change) + '&task=' + encodeURIComponent(id);
          fetch(url, { headers: { accept: 'application/json' } })
            .then(function (response) {
              if (!response.ok) { throw new Error('HTTP ' + response.status); }
              return response.json();
            })
            .then(function (payload) {
              clear(host);
              var blocks = toArray(payload && payload.blocks);
              if (!blocks.length) { host.appendChild(html('p', 'detail__empty', '无证据正文')); return; }
              renderBlocks(host, blocks);
            })
            .catch(function (error) {
              clear(host);
              host.appendChild(html('p', 'detail__empty', '加载失败：' + text(error && error.message)));
            });
        }

        function toggleCollapse(id) {
          var node = state.nodeById[id];
          if (!node) { return; }
          var childIds = state.children[id] || [];
          if (node.role !== 'parent' && !childIds.length) { return; }
          if (state.collapsed[id] && childIds.length === 0) {
            showStatus('该父任务的后代已被 --depth 折叠且不在当前页面数据中；请提高 --depth 重新生成。', false);
            return;
          }
          if (state.collapsed[id]) { delete state.collapsed[id]; } else { state.collapsed[id] = true; }
          render();
        }

        function selectNode(id) {
          var node = state.nodeById[id];
          if (!node) { state.selected = null; renderDetail(); applyVisual(); return; }
          state.selected = id;
          renderDetail();
          fitView();
          applyVisual();
        }

        function clearSelection() {
          state.selected = null;
          renderDetail();
          fitView();
          applyVisual();
        }

        function applyDelta(event) {
          var incoming = toArray(event.nodes).filter(isObject);
          incoming.forEach(function (patch) {
            var existing = state.nodeById[patch.id];
            if (existing) {
              Object.keys(patch).forEach(function (key) { existing[key] = patch[key]; });
              existing.conflicts = normalizeConflicts(patch.conflicts);
              existing.blockedBy = normalizeBlockedBy(patch.blockedBy);
              existing.dependencies = toArray(patch.dependencies).map(text);
              existing.dependents = toArray(patch.dependents).map(text);
              existing.waveDependencies = toArray(patch.waveDependencies).map(text);
              existing.incompleteDependencies = toArray(patch.incompleteDependencies).map(text);
              existing.files = toArray(patch.files).map(text);
              existing.resources = toArray(patch.resources).map(text);
              return;
            }
            var model = normalizePayload({ nodes: [patch], edges: [] });
            if (model.nodes.length) { state.model.nodes.push(model.nodes[0]); }
          });
          toArray(event.removedNodeIds).forEach(function (id) {
            state.model.nodes = state.model.nodes.filter(function (node) { return node.id !== id; });
            state.model.edges = state.model.edges.filter(function (edge) { return edge.from !== id && edge.to !== id; });
            delete state.nodeById[id];
            if (state.selected === id) { state.selected = null; }
          });
          toArray(event.removedEdges).filter(isObject).forEach(function (edge) {
            var from = text(edge.fromTaskId || edge.from);
            var to = text(edge.toTaskId || edge.to);
            state.model.edges = state.model.edges.filter(function (current) { return current.from !== from || current.to !== to; });
          });
          toArray(event.edges).filter(isObject).forEach(function (edge) {
            var next = { from: text(edge.fromTaskId || edge.from), to: text(edge.toTaskId || edge.to) };
            state.model.edges = state.model.edges.filter(function (current) { return current.from !== next.from || current.to !== next.to; });
            state.model.edges.push(next);
          });
          if (isObject(event.stats)) { state.model.stats = event.stats; }
          if (Array.isArray(event.waveMeta)) {
            state.model.waveMeta = normalizePayload({ waveMeta: event.waveMeta }).waveMeta;
          }
          if (isObject(event.warnings)) {
            state.model.warnings = normalizePayload({ warnings: event.warnings }).warnings;
          }
          if (isObject(event.timeline)) {
            if (event.timeline.mode) { state.model.mode = event.timeline.mode; }
            if (event.timeline.steps) { state.model.steps = toArray(event.timeline.steps); }
            if (typeof event.timeline.durationMs === 'number') { state.model.durationMs = event.timeline.durationMs; }
            if (typeof event.timeline.loopPeriodMs === 'number') { state.model.loopPeriodMs = event.timeline.loopPeriodMs; }
            if (typeof event.timeline.waves === 'number') { state.model.waves = event.timeline.waves; }
          }
        }

        function applyGraphEvent(event) {
          var revision = num(event.revision, 0);
          if (revision <= state.revision) { return 'stale'; }
          if (revision === state.revision + 1) {
            applyDelta(event);
            state.revision = revision;
            flushPending();
            render();
            showStatus('');
            if (Object.keys(state.pending).length) { resync(); return 'resync'; }
            return 'applied';
          }
          state.pending[revision] = event;
          var applied = flushPending();
          if (Object.keys(state.pending).length) { resync(); return 'resync'; }
          return applied ? 'applied' : 'pending';
        }

        function flushPending() {
          var applied = 0;
          var next = state.revision + 1;
          while (state.pending[next]) {
            applyDelta(state.pending[next]);
            delete state.pending[next];
            state.revision = next;
            next += 1;
            applied += 1;
          }
          if (applied) { render(); }
          return applied;
        }

        function resync() {
          var serve = state.serve;
          if (!serve || !serve.snapshotUrl || state.resyncing) { return; }
          var change = serve.change || state.model.change;
          state.resyncing = true;
          var succeeded = false;
          var url = serve.snapshotUrl + '?change=' + encodeURIComponent(change);
          fetch(url, { headers: { accept: 'application/json' } })
            .then(function (response) {
              if (!response.ok) { throw new Error('HTTP ' + response.status); }
              return response.json();
            })
            .then(function (payload) {
              if (state.serve.change !== change) { return; }
              var revision = num(payload && payload.revision, 0);
              if (revision < state.revision) { return; }
              succeeded = true;
              state.model = normalizePayload(payload);
              state.serve = state.model.serve || state.serve;
              state.revision = revision;
              Object.keys(state.pending).forEach(function (key) { if (Number(key) <= revision) { delete state.pending[key]; } });
              flushPending();
              render();
              showStatus('');
            })
            .catch(function (error) {
              if (state.serve.change === change) { showStatus('同步失败：' + text(error && error.message), true); }
            })
            .then(function () {
              state.resyncing = false;
              if (succeeded && state.serve.change === change && Object.keys(state.pending).length) { resync(); }
            });
        }

        function openStream(changeName) {
          if (!state.serve || typeof window.EventSource !== 'function') { return; }
          if (state.source) {
            state.source.close();
            state.source = null;
          }
          if (!state.serve.eventsUrl) { return; }
          var status = doc.getElementById('connection-status');
          status.classList.remove('is-error');
          status.textContent = '正在连接…';
          state.pending = {};
          state.serve.change = changeName;
          var url = state.serve.eventsUrl + (changeName ? '?change=' + encodeURIComponent(changeName) : '');
          var source = new window.EventSource(url);
          state.source = source;
          source.addEventListener('open', function () { status.classList.remove('is-error'); status.textContent = '已连接'; });
          source.addEventListener('error', function () { status.classList.add('is-error'); status.textContent = '已断开，正在重连'; });
          source.addEventListener('changes', function (message) {
            try {
              var payload = JSON.parse(message.data);
              var changes = toArray(payload && payload.changes ? payload.changes : payload);
              state.model.changes = normalizePayload({ changes: changes }).changes;
              renderChanges();
            } catch (err) {
              showStatus('变更列表解析失败', true);
            }
          });
          source.addEventListener('snapshot', function (message) {
            try {
              var payload = JSON.parse(message.data);
              state.model = normalizePayload(payload);
              state.serve = state.model.serve || state.serve;
              state.revision = num(payload && payload.revision, 0);
              state.pending = {};
              render();
              showStatus('');
            } catch (err) {
              showStatus('快照解析失败', true);
            }
          });
          source.addEventListener('graph-delta', function (message) {
            try {
              applyGraphEvent(JSON.parse(message.data));
            } catch (err) {
              showStatus('增量解析失败', true);
            }
          });
          source.addEventListener('error-event', function (message) {
            try {
              var payload = JSON.parse(message.data);
              showStatus('清单解析失败：' + text(payload && payload.message), true);
            } catch (err) {
              showStatus('清单解析失败', true);
            }
          });
        }

        function selectChange(name) {
          if (!name || !state.serve) { return; }
          if (name === state.serve.change && state.source) { return; }
          state.serve.change = name;
          var search = window.location.search || '';
          var prefix = search.charAt(0) === '?' ? search.slice(1) : search;
          if (prefix.indexOf('change=') !== -1) {
            prefix = prefix.split('&').filter(function (part) { return part.indexOf('change=') !== 0; }).join('&');
          }
          var nextSearch = (prefix ? prefix + '&' : '') + 'change=' + encodeURIComponent(name);
          if (window.history && window.history.replaceState) {
            window.history.replaceState(null, '', '?' + nextSearch);
          }
          renderChanges();
          openStream(name);
        }

        function bindEvents() {
          graphEl.addEventListener('click', function (event) {
            var badge = event.target.closest ? event.target.closest('[data-action="toggle-collapse"]') : null;
            if (badge) {
              toggleCollapse(badge.getAttribute('data-id'));
              return;
            }
            var host = event.target.closest ? event.target.closest('[data-id]') : null;
            if (host) { selectNode(host.getAttribute('data-id')); }
          });
          graphEl.addEventListener('keydown', function (event) {
            var host = event.target.closest ? event.target.closest('[data-id]') : null;
            if (!host) { return; }
            var id = host.getAttribute('data-id');
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              selectNode(id);
              return;
            }
            if (event.key === 'c' || event.key === 'C') {
              event.preventDefault();
              toggleCollapse(id);
            }
          });
          graphEl.addEventListener('dblclick', function (event) {
            var host = event.target.closest ? event.target.closest('[data-id]') : null;
            if (host) { toggleCollapse(host.getAttribute('data-id')); }
          });
          var viewport = doc.getElementById('viewport');
          viewport.addEventListener('pointerdown', function (event) {
            if (event.target.closest && event.target.closest('[data-id]')) { return; }
            state.drag = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startY: event.clientY,
              scrollLeft: viewport.scrollLeft,
              scrollTop: viewport.scrollTop
            };
            viewport.classList.add('is-panning');
            if (viewport.setPointerCapture) { viewport.setPointerCapture(event.pointerId); }
          });
          viewport.addEventListener('pointermove', function (event) {
            if (!state.drag || event.pointerId !== state.drag.pointerId) { return; }
            viewport.scrollLeft = state.drag.scrollLeft - (event.clientX - state.drag.startX);
            viewport.scrollTop = state.drag.scrollTop - (event.clientY - state.drag.startY);
          });
          var endDrag = function (event) {
            if (!state.drag) { return; }
            viewport.classList.remove('is-panning');
            if (event && viewport.releasePointerCapture) {
              try { viewport.releasePointerCapture(state.drag.pointerId); } catch (err) { /* already released */ }
            }
            state.drag = null;
          };
          viewport.addEventListener('pointerup', endDrag);
          viewport.addEventListener('pointercancel', endDrag);
          viewport.addEventListener('wheel', function (event) {
            if (!event.ctrlKey && !event.metaKey) { return; }
            event.preventDefault();
            zoomAt(event.deltaY < 0 ? 1.1 : 0.9);
          }, { passive: false });

          doc.getElementById('zoom-in').addEventListener('click', function () { zoomAt(1.2); });
          doc.getElementById('zoom-out').addEventListener('click', function () { zoomAt(0.83); });
          doc.getElementById('zoom-fit').addEventListener('click', function () { fitView(); });
          doc.getElementById('theme-toggle').addEventListener('click', function () {
            setTheme(state.theme === 'light' ? 'dark' : 'light');
          });
          doc.getElementById('play').addEventListener('click', function () { setPlaying(!state.playing); });
          doc.getElementById('wave-prev').addEventListener('click', function () {
            setPlaying(false);
            applyWave(state.stepIndex - 1);
          });
          doc.getElementById('wave-next').addEventListener('click', function () {
            setPlaying(false);
            applyWave(state.stepIndex + 1);
          });
          doc.getElementById('speed').addEventListener('change', function (event) {
            state.speed = clamp(Number(event.target.value) || 1, 0.25, 8);
          });
          doc.getElementById('scrub').addEventListener('input', function (event) {
            setPlaying(false);
            var total = Math.max(0, state.waveCount - 1);
            var ratio = clamp(Number(event.target.value) / 1000, 0, 1);
            applyWave(Math.round(ratio * total));
          });
          doc.getElementById('search').addEventListener('input', function (event) {
            state.query = text(event.target.value);
            applyVisual();
          });
          doc.getElementById('search').addEventListener('keydown', function (event) {
            if (event.key !== 'Enter') { return; }
            var matches = searchMatches();
            if (!matches) { return; }
            var first = state.model.nodes.filter(function (node) { return matches[node.id]; })[0];
            if (first) { selectNode(first.id); }
          });
          doc.getElementById('state-filters').addEventListener('click', function (event) {
            var chip = event.target.closest ? event.target.closest('[data-filter]') : null;
            if (chip) { setFilter(chip.getAttribute('data-filter')); }
          });
          doc.getElementById('wave-chips').addEventListener('click', function (event) {
            var chip = event.target.closest ? event.target.closest('[data-wave]') : null;
            if (chip) {
              setPlaying(false);
              applyWave(Number(chip.getAttribute('data-wave')));
              renderWaves();
            }
          });
          doc.getElementById('wave-toggle').addEventListener('click', function () {
            if (state.focusWave === null) {
              setPlaying(false);
              applyWave(state.stepIndex);
            } else {
              state.focusWave = null;
              updateClock();
              applyVisual();
            }
            renderWaves();
          });
          doc.getElementById('startable-filter').addEventListener('click', function () {
            state.startableOnly = !state.startableOnly;
            setPlaying(false);
            state.focusWave = null;
            state.stepIndex = 0;
            render();
            fitView();
          });
          doc.getElementById('detail-close').addEventListener('click', function () { clearSelection(); });
          doc.getElementById('detail').addEventListener('click', function (event) {
            var target = event.target.closest ? event.target.closest('[data-select]') : null;
            if (target) { selectNode(target.getAttribute('data-select')); return; }
            var action = event.target.closest ? event.target.closest('[data-action]') : null;
            if (!action) { return; }
            var kind = action.getAttribute('data-action');
            if (kind === 'toggle-collapse') { toggleCollapse(action.getAttribute('data-id')); }
            if (kind === 'load-evidence') { loadEvidence(action.getAttribute('data-id')); }
          });
          doc.getElementById('change-list').addEventListener('click', function (event) {
            var button = event.target.closest ? event.target.closest('[data-change]') : null;
            if (button) { selectChange(button.getAttribute('data-change')); }
          });
          doc.addEventListener('keydown', function (event) {
            if (event.key === 'Escape') { clearSelection(); }
          });
        }

        function start() {
          state.model = normalizePayload(state.payload);
          state.serve = state.model.serve;
          var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          state.reduced = !!reduced;
          state.model.nodes.forEach(function (node) {
            if (node.role === 'parent' && node.collapsed) { state.collapsed[node.id] = true; }
          });
          state.stepIndex = 0;
          state.focusWave = null;
          render();
          bindEvents();
          fitView();
          if (state.reduced) {
            setPlaying(false);
            doc.getElementById('play').disabled = true;
            doc.getElementById('scrub').disabled = true;
          }
          if (state.serve) {
            renderChanges();
            openStream(state.serve.change || state.model.change);
          } else {
            doc.getElementById('sidebar').hidden = true;
          }
        }

        start();
      })();
      </script>
      </body>
      </html>
      "
    `);
  });


  it('ships wave columns, wave stepping, startable filter, warnings and conflict/detail hooks', () => {
    for (const hook of [
      'id="warnings"',
      'id="wave-prev"',
      'id="wave-next"',
      'id="startable-filter"',
      'data-col-count',
      'Wave ',
      'blockedBy',
      'conflicts',
      'waveMeta',
      'data-dependency-wave',
      'viewport',
      'applyWave',
      'startableContext',
      '同波冲突',
      '未解析依赖',
      '列标题节点数仅按可见叶计算',
    ]) {
      expect(TASK_GRAPH_HTML_TEMPLATE).toContain(hook);
    }
  });

  it('keeps exactly one slot for the title and one slot for the data payload', () => {
    expect(TASK_GRAPH_HTML_TITLE_PLACEHOLDER).toBe('__TASK_GRAPH_TITLE__');
    expect(TASK_GRAPH_HTML_DATA_PLACEHOLDER).toBe('__TASK_GRAPH_DATA__');
    expect(countOccurrences(TASK_GRAPH_HTML_TEMPLATE, TASK_GRAPH_HTML_TITLE_PLACEHOLDER)).toBe(1);
    expect(countOccurrences(TASK_GRAPH_HTML_TEMPLATE, TASK_GRAPH_HTML_DATA_PLACEHOLDER)).toBe(1);
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain(
      `<script type="application/json" id="task-graph-data">${TASK_GRAPH_HTML_DATA_PLACEHOLDER}</script>`
    );
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain(`<title>${TASK_GRAPH_HTML_TITLE_PLACEHOLDER}</title>`);
  });

  it('contains no template-string interpolation marker', () => {
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toContain('${');
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toContain('`');
  });

  it('denies every external load through the Content-Security-Policy meta', () => {
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'" />`
    );
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain("default-src 'none'");
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain("connect-src 'self'");
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toContain('unsafe-eval');
  });

  it('references no external URL, font or third-party library', () => {
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toMatch(/https?:\/\//i);
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toMatch(/\/\/cdn/i);
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toContain('@import');
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toContain('@font-face');
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toContain('url(');
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toContain('<link');
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toMatch(/<script[^>]*\ssrc=/i);
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toMatch(/<img[\s>]/i);
  });

  it('ships the four inline regions: toolbar, canvas, detail panel and timeline', () => {
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('<style>');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('</style>');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('<script>');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('</script>');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('class="toolbar"');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('id="canvas"');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('id="detail"');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('class="timeline"');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain(':root {');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain(':root[data-theme="light"]');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('--state-doing');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('--state-done');
  });

  it('implements every interaction the interactive view promises', () => {
    const requiredHooks = [
      'data-action="toggle-collapse"',
      'data-filter',
      'id="search"',
      'id="play"',
      'id="scrub"',
      'id="speed"',
      'id="wave-toggle"',
      'id="theme-toggle"',
      'id="zoom-in"',
      'id="zoom-out"',
      'id="zoom-fit"',
      'requestAnimationFrame',
      'prefers-reduced-motion: reduce',
      'addEventListener(\'wheel\'',
      'createElementNS',
      'EventSource',
      'application/json',
    ];
    requiredHooks.forEach((hook) => {
      expect(TASK_GRAPH_HTML_TEMPLATE).toContain(hook);
    });
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('dependencies');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('dependents');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('graph-delta');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('snapshot');
  });

  it('closes the previous stream before opening a single replacement', () => {
    expect(countOccurrences(TASK_GRAPH_HTML_TEMPLATE, 'new window.EventSource(')).toBe(1);
    const open = TASK_GRAPH_HTML_TEMPLATE.indexOf('function openStream(');
    const close = TASK_GRAPH_HTML_TEMPLATE.indexOf('state.source.close()', open);
    const create = TASK_GRAPH_HTML_TEMPLATE.indexOf('new window.EventSource(', open);
    expect(close).toBeGreaterThan(open);
    expect(create).toBeGreaterThan(close);
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('openStream(name)');
  });

  it('builds page content from text nodes only, never from HTML strings', () => {
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toContain('innerHTML');
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toContain('outerHTML');
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toContain('insertAdjacentHTML');
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toContain('document.write');
    expect(TASK_GRAPH_HTML_TEMPLATE).not.toContain('eval(');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain('textContent');
  });

  it('stamps the template version into the page metadata', () => {
    expect(TASK_GRAPH_HTML_TEMPLATE_VERSION).toBe('task-graph-html-v1');
    expect(TASK_GRAPH_HTML_TEMPLATE).toContain(
      `<meta name="openspec-template" content="${TASK_GRAPH_HTML_TEMPLATE_VERSION}" />`
    );
  });

  it('stays a pure constant that reads no file, clock or random source on import', () => {
    expect(TEMPLATE_SOURCE).not.toMatch(/^import\s/m);
    expect(TEMPLATE_SOURCE).not.toMatch(/\brequire\(/);
    expect(TEMPLATE_SOURCE).not.toMatch(/\breadFile/);
    expect(TEMPLATE_SOURCE).not.toMatch(/\bnew Date\b/);
    expect(TEMPLATE_SOURCE).not.toMatch(/\bDate\.(now|parse)/);
    expect(TEMPLATE_SOURCE).not.toMatch(/Math\.random/);
    expect(TEMPLATE_SOURCE).not.toMatch(/\bprocess\./);
    expect(TEMPLATE_SOURCE).toMatch(/^export const TASK_GRAPH_HTML_TEMPLATE = `/m);
    expect(typeof TASK_GRAPH_HTML_TEMPLATE).toBe('string');
    expect(TASK_GRAPH_HTML_TEMPLATE.length).toBeGreaterThan(10000);
    expect(TASK_GRAPH_HTML_TEMPLATE).toBe(TASK_GRAPH_HTML_TEMPLATE);
  });
});
