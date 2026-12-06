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
        --shadow: 0 18px 48px #00000059;
        --node-bg: #1d2432;
        --node-line: #3a465e;
        --frame-line: #39465e;
        --edge: #46536b;
        --edge-flow: #7aa2ff;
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
        --shadow: 0 18px 48px #14203a26;
        --node-bg: #ffffff;
        --node-line: #c3cbdd;
        --frame-line: #aab4ca;
        --edge: #9aa5bb;
        --edge-flow: #2f6bff;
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
        gap: 18px;
        padding: 12px 18px;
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
        min-width: 150px;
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

      /* ---------- sidebar ---------- */
      .sidebar {
        grid-area: sidebar;
        width: 240px;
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
      .canvas__viewport { flex: 1 1 auto; min-height: 0; cursor: grab; }
      .canvas__viewport.is-panning { cursor: grabbing; }
      .canvas__empty { margin: 18px; color: var(--muted); }
      .canvas__empty[hidden] { display: none; }
      .canvas__hint { margin: 0; padding: 6px 18px 10px; color: var(--muted); font-size: 11px; }
      .graph { display: block; width: 100%; height: 100%; user-select: none; }
      .graph:focus { outline: none; }

      .frame__box { fill: var(--panel-2); stroke: var(--frame-line); stroke-width: 1; stroke-dasharray: 5 4; }
      .frame__box.is-collapsed { fill: var(--panel-3); stroke-dasharray: none; }
      .frame__label { fill: var(--muted); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; }
      .frame__badge { cursor: pointer; }
      .frame__badge-box { fill: var(--panel-3); stroke: var(--line-strong); stroke-width: 1; }
      .frame__badge-text { fill: var(--text); font-size: 10px; text-anchor: middle; }
      .frame.is-hidden { display: none; }

      .node { cursor: pointer; outline: none; }
      .node__box { fill: var(--node-bg); stroke: var(--node-line); stroke-width: 1.5; }
      .node__position { fill: var(--text); font-size: 13px; font-weight: 600; }
      .node__state { fill: var(--muted); font-size: 10px; }
      .node__dot { stroke: none; }
      .node[tabindex]:focus-visible .node__box { stroke: var(--accent); stroke-width: 2.5; }
      .node.is-selected .node__box { stroke: var(--accent); stroke-width: 2.5; fill: var(--accent-soft); }
      .node.is-chain .node__box { stroke: var(--accent); stroke-dasharray: 3 3; }
      .node.is-dim { opacity: 0.18; }
      .node.is-lit .node__box { fill: var(--accent-soft); stroke: var(--accent); }
      .node.is-lit .node__position { fill: var(--text); }
      .node.is-hidden { display: none; }
      .node.is-doing .node__dot { animation: breathe 2.4s ease-in-out infinite; }
      .node.is-match .node__box { stroke: var(--state-done); stroke-width: 2.5; }

      .edge path { fill: none; stroke: var(--edge); stroke-width: 1.4; }
      .edge.is-flow path { stroke: var(--edge-flow); stroke-width: 2; stroke-dasharray: 7 7; animation: flow 0.9s linear infinite; }
      .edge.is-done path { stroke: var(--edge-flow); stroke-width: 1.8; }
      .edge.is-chain path { stroke: var(--accent); stroke-width: 2; }
      .edge.is-dim { opacity: 0.12; }
      .edge.is-hidden { display: none; }
      .edge polygon { stroke: none; }

      @keyframes breathe { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
      @keyframes flow { to { stroke-dashoffset: -28; } }

      /* ---------- detail ---------- */
      .detail {
        grid-area: detail;
        width: 380px;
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
      .detail__chips { display: flex; flex-wrap: wrap; gap: 6px; }
      .evidence { border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; background: var(--panel-2); }
      .evidence + .evidence { margin-top: 6px; }
      .evidence__head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; font-size: 11px; color: var(--muted); }
      .evidence__result { font-weight: 600; }
      .evidence__line { margin: 4px 0 0; white-space: pre-wrap; word-break: break-word; }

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
      .timeline__controls { grid-area: controls; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .timeline__legend { grid-area: legend; margin: 0; color: var(--muted); font-size: 11px; text-align: right; align-self: center; }
      .timeline__clock { color: var(--muted); font-variant-numeric: tabular-nums; font-size: 12px; }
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
        .detail { width: 320px; }
        .sidebar { width: 200px; }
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
        .edge.is-flow path { animation: none; stroke-dasharray: none; }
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
            <div class="chips" id="wave-chips" role="group" aria-label="按波次查看" hidden></div>
          </div>
          <div class="toolbar__group toolbar__group--right">
            <button class="button" id="wave-toggle" type="button" aria-pressed="false">波次视图</button>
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
          <p class="canvas__empty" id="canvas-empty" hidden>没有可显示的节点。</p>
          <div class="canvas__viewport" id="viewport">
            <svg id="graph" class="graph" viewBox="0 0 1200 800" role="group" aria-label="任务依赖图"></svg>
          </div>
          <p class="canvas__hint">点击节点或用 Tab 聚焦后回车查看详情；拖动平移，滚轮缩放；父任务角标可收起或展开子树。</p>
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
            <button class="button button--primary" id="play" type="button">暂停</button>
            <label class="field">
              <span class="field__label">倍速</span>
              <select id="speed" aria-label="播放倍速">
                <option value="0.5">0.5×</option>
                <option value="1" selected>1×</option>
                <option value="2">2×</option>
                <option value="4">4×</option>
              </select>
            </label>
            <span class="timeline__clock" id="clock">0.0s / 0.0s</span>
          </div>
          <p class="timeline__legend" id="timeline-legend"></p>
          <input class="timeline__scrub" id="scrub" type="range" min="0" max="1000" value="0" step="1" aria-label="时间轴进度" />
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
        var NODE_W = 168;
        var NODE_H = 52;
        var GAP_X = 28;
        var GAP_Y = 92;
        var MARGIN = 40;
        var FRAME_PAD = 14;
        var FRAME_HEAD = 22;
        var HOLD_MS = 1600;
        var STATE_ORDER = ['TODO', 'DOING', 'WAITING', 'DONE', 'CANCELLED', 'ABORTED'];
        var STATE_TEXT = {
          TODO: '待办', DOING: '进行中', WAITING: '等待',
          DONE: '完成', CANCELLED: '取消', ABORTED: '中止'
        };
        var state = {
          payload: readPayload(),
          model: null,
          nodeById: {},
          edges: [],
          boxes: {},
          hidden: {},
          collapsed: {},
          selected: null,
          filter: 'all',
          query: '',
          theme: 'dark',
          waveView: 0,
          reduced: false,
          view: { x: 0, y: 0, w: 1200, h: 800 },
          clock: { t: 0, playing: false, speed: 1, last: 0, raf: 0 },
          atByNode: {},
          nodeEls: {},
          edgeEls: [],
          frameEls: {},
          lit: {},
          revision: 0,
          pending: {},
          serve: null,
          source: null,
          drag: null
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

        function normalizePayload(payload) {
          var model = {
            change: '', mode: 'wave-demo', waves: 0, loopPeriodMs: 0, durationMs: 0,
            stats: {}, nodes: [], edges: [], steps: [], changes: [], serve: null, template: ''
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
          model.nodes = toArray(graph.nodes).filter(isObject).map(function (node) {
            return {
              id: text(node.id),
              position: text(node.position),
              title: text(node.title),
              state: text(node.state || 'TODO'),
              depth: num(node.depth, 0),
              parentId: node.parentId ? text(node.parentId) : '',
              role: text(node.role),
              dependencies: toArray(node.dependencies).map(text),
              dependents: toArray(node.dependents).map(text),
              files: toArray(node.files).map(text),
              resources: toArray(node.resources).map(text),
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
          state.model.nodes.forEach(function (node, index) {
            node.index = index;
            state.nodeById[node.id] = node;
          });
          state.edges = state.model.edges;
        }

        function childIdsOf(model) {
          var children = {};
          model.nodes.forEach(function (node) {
            if (node.parentId) {
              if (!children[node.parentId]) { children[node.parentId] = []; }
              children[node.parentId].push(node.id);
            }
          });
          return children;
        }

        function computeHidden(model, children) {
          var hidden = {};
          model.nodes.forEach(function (node) {
            var parent = node.parentId;
            while (parent) {
              if (state.collapsed[parent]) { hidden[node.id] = true; break; }
              var parentNode = state.nodeById[parent];
              parent = parentNode ? parentNode.parentId : '';
            }
          });
          return hidden;
        }

        function descendantsOf(id, children) {
          var out = [];
          var stack = (children[id] || []).slice();
          while (stack.length) {
            var next = stack.pop();
            out.push(next);
            (children[next] || []).forEach(function (childId) { stack.push(childId); });
          }
          return out;
        }

        function computeLayout() {
          var model = state.model;
          var children = childIdsOf(model);
          state.children = children;
          state.hidden = computeHidden(model, children);
          var leaves = model.nodes.filter(function (node) { return !children[node.id]; });
          var depthKeys = {};
          leaves.forEach(function (node) { depthKeys[String(node.depth)] = true; });
          var depthRows = Object.keys(depthKeys).map(Number).sort(function (a, b) { return a - b; });
          var rowOf = {};
          depthRows.forEach(function (depth, index) { rowOf[String(depth)] = index; });
          state.boxes = {};
          leaves.forEach(function (node, column) {
            state.boxes[node.id] = {
              x: MARGIN + column * (NODE_W + GAP_X),
              y: MARGIN + (rowOf[String(node.depth)] || 0) * (NODE_H + GAP_Y),
              w: NODE_W,
              h: NODE_H,
              kind: 'leaf'
            };
          });
          var parents = model.nodes.filter(function (node) { return !!children[node.id]; });
          parents.sort(function (a, b) { return b.depth - a.depth; });
          parents.forEach(function (node) {
            if (state.hidden[node.id]) { return; }
            if (state.collapsed[node.id]) {
              var anchor = null;
              var descendants = descendantsOf(node.id, children);
              for (var i = 0; i < descendants.length && !anchor; i += 1) {
                anchor = state.boxes[descendants[i]] || null;
              }
              var fallbackX = MARGIN;
              var fallbackY = MARGIN + num(node.depth, 0) * (NODE_H + GAP_Y);
              state.boxes[node.id] = {
                x: anchor ? anchor.x : fallbackX,
                y: anchor ? anchor.y : fallbackY,
                w: anchor ? anchor.w : NODE_W,
                h: FRAME_HEAD,
                kind: 'frame',
                collapsed: true
              };
              return;
            }
            var bounds = null;
            descendantsOf(node.id, children).forEach(function (childId) {
              var box = state.boxes[childId];
              if (!box) { return; }
              if (!bounds) {
                bounds = { x: box.x, y: box.y, w: box.w, h: box.h };
                return;
              }
              var right = Math.max(bounds.x + bounds.w, box.x + box.w);
              var bottom = Math.max(bounds.y + bounds.h, box.y + box.h);
              bounds.x = Math.min(bounds.x, box.x);
              bounds.y = Math.min(bounds.y, box.y);
              bounds.w = right - bounds.x;
              bounds.h = bottom - bounds.y;
            });
            if (!bounds) { return; }
            state.boxes[node.id] = {
              x: bounds.x - FRAME_PAD,
              y: bounds.y - FRAME_PAD - FRAME_HEAD,
              w: bounds.w + FRAME_PAD * 2,
              h: bounds.h + FRAME_PAD * 2 + FRAME_HEAD,
              kind: 'frame',
              collapsed: false
            };
          });
        }

        function anchorOf(box, side) {
          if (side === 'bottom') { return { x: Math.round(box.x + box.w / 2), y: Math.round(box.y + box.h) }; }
          if (side === 'top') { return { x: Math.round(box.x + box.w / 2), y: Math.round(box.y) }; }
          if (side === 'right') { return { x: Math.round(box.x + box.w), y: Math.round(box.y + box.h / 2) }; }
          return { x: Math.round(box.x), y: Math.round(box.y + box.h / 2) };
        }

        function edgePath(from, to) {
          var start = anchorOf(from, 'bottom');
          var end = anchorOf(to, 'top');
          if (end.y <= start.y) {
            start = anchorOf(from, 'right');
            end = anchorOf(to, 'left');
            var midX = Math.round((start.x + end.x) / 2);
            return 'M ' + start.x + ' ' + start.y + ' H ' + midX + ' V ' + end.y + ' H ' + end.x;
          }
          var midY = Math.round(start.y + Math.max(18, (end.y - start.y) / 2));
          return 'M ' + start.x + ' ' + start.y + ' V ' + midY + ' H ' + end.x + ' V ' + end.y;
        }

        function drawGraph() {
          clear(graphEl);
          var edgesLayer = el('g', 'edges');
          var framesLayer = el('g', 'frames');
          var nodesLayer = el('g', 'nodes');
          graphEl.appendChild(edgesLayer);
          graphEl.appendChild(framesLayer);
          graphEl.appendChild(nodesLayer);
          state.nodeEls = {};
          state.frameEls = {};
          state.edgeEls = [];

          state.model.nodes.forEach(function (node) {
            var box = state.boxes[node.id];
            if (!box || box.kind !== 'frame' || state.hidden[node.id]) { return; }
            var group = el('g', 'frame');
            group.setAttribute('data-id', node.id);
            group.setAttribute('tabindex', '0');
            group.setAttribute('role', 'button');
            group.setAttribute('aria-label', '父任务 ' + node.position + '，点击收起或展开子树');
            var rect = el('rect', box.collapsed ? 'frame__box is-collapsed' : 'frame__box');
            rect.setAttribute('x', box.x);
            rect.setAttribute('y', box.y);
            rect.setAttribute('width', box.w);
            rect.setAttribute('height', box.h);
            rect.setAttribute('rx', 8);
            group.appendChild(rect);
            var label = el('text', 'frame__label', node.position);
            label.setAttribute('x', box.x + 10);
            label.setAttribute('y', box.y + 15);
            group.appendChild(label);
            var hiddenCount = 0;
            var descendants = descendantsOf(node.id, state.children);
            descendants.forEach(function (childId) {
              if (state.hidden[childId]) { hiddenCount += 1; }
            });
            var badgeText = box.collapsed ? '展开 ' + descendants.length : '收起';
            var badgeWidth = box.collapsed ? 52 : 34;
            var badge = el('g', 'frame__badge');
            badge.setAttribute('data-action', 'toggle-collapse');
            badge.setAttribute('data-id', node.id);
            badge.setAttribute('role', 'button');
            badge.setAttribute('aria-label', (box.collapsed ? '展开' : '收起') + '父任务 ' + node.position + ' 的子树');
            var badgeRect = el('rect', 'frame__badge-box');
            badgeRect.setAttribute('x', box.x + box.w - badgeWidth - 8);
            badgeRect.setAttribute('y', box.y + 4);
            badgeRect.setAttribute('width', badgeWidth);
            badgeRect.setAttribute('height', 15);
            badgeRect.setAttribute('rx', 7);
            badge.appendChild(badgeRect);
            var badgeLabel = el('text', 'frame__badge-text', badgeText);
            badgeLabel.setAttribute('x', box.x + box.w - badgeWidth / 2 - 8);
            badgeLabel.setAttribute('y', box.y + 15);
            badge.appendChild(badgeLabel);
            group.appendChild(badge);
            if (hiddenCount > 0 && !box.collapsed) {
              var countLabel = el('text', 'frame__label', '隐藏 ' + hiddenCount);
              countLabel.setAttribute('x', box.x + box.w - badgeWidth - 58);
              countLabel.setAttribute('y', box.y + 15);
              group.appendChild(countLabel);
            }
            framesLayer.appendChild(group);
            state.frameEls[node.id] = group;
          });

          state.edges.forEach(function (edge) {
            var from = state.boxes[edge.from];
            var to = state.boxes[edge.to];
            if (!from || !to || state.hidden[edge.from] || state.hidden[edge.to]) { return; }
            var group = el('g', 'edge');
            var path = el('path');
            path.setAttribute('d', edgePath(from, to));
            group.appendChild(path);
            var start = anchorOf(from, 'bottom');
            var end = anchorOf(to, 'top');
            var head = el('polygon');
            head.setAttribute('points',
              (end.x - 4) + ',' + (end.y - 7) + ' ' + (end.x + 4) + ',' + (end.y - 7) + ' ' + end.x + ',' + end.y);
            if (end.y <= start.y) {
              start = anchorOf(from, 'right');
              end = anchorOf(to, 'left');
              head.setAttribute('points',
                (end.x - 7) + ',' + (end.y - 4) + ' ' + (end.x - 7) + ',' + (end.y + 4) + ' ' + end.x + ',' + end.y);
            }
            head.setAttribute('fill', 'currentColor');
            group.appendChild(head);
            edgesLayer.appendChild(group);
            state.edgeEls.push({ from: edge.from, to: edge.to, group: group });
          });

          state.model.nodes.forEach(function (node) {
            var box = state.boxes[node.id];
            if (!box || box.kind !== 'leaf' || state.hidden[node.id]) { return; }
            var group = el('g', 'node');
            group.setAttribute('data-id', node.id);
            group.setAttribute('tabindex', '0');
            group.setAttribute('role', 'button');
            group.setAttribute('aria-label', node.position + ' ' + node.title + '，' + stateText(node.state));
            var rect = el('rect', 'node__box');
            rect.setAttribute('x', box.x);
            rect.setAttribute('y', box.y);
            rect.setAttribute('width', box.w);
            rect.setAttribute('height', box.h);
            rect.setAttribute('rx', 8);
            group.appendChild(rect);
            var dot = el('circle', 'node__dot');
            dot.setAttribute('cx', box.x + 16);
            dot.setAttribute('cy', box.y + box.h / 2);
            dot.setAttribute('r', 4);
            dot.setAttribute('fill', 'var(--state-' + stateSlug(node.state) + ')');
            group.appendChild(dot);
            var position = el('text', 'node__position', node.position);
            position.setAttribute('x', box.x + 30);
            position.setAttribute('y', box.y + 22);
            group.appendChild(position);
            var stateLabel = el('text', 'node__state', stateText(node.state));
            stateLabel.setAttribute('x', box.x + 30);
            stateLabel.setAttribute('y', box.y + 38);
            group.appendChild(stateLabel);
            nodesLayer.appendChild(group);
            state.nodeEls[node.id] = group;
          });

          if (!state.model.nodes.length) {
            doc.getElementById('canvas-empty').hidden = false;
          } else {
            doc.getElementById('canvas-empty').hidden = true;
          }
          applyView();
        }

        function stateSlug(value) { return STATE_TEXT[value] ? value : 'TODO'; }
        function stateText(value) { return STATE_TEXT[value] || text(value); }

        function computeTimeline() {
          var model = state.model;
          state.atByNode = {};
          model.steps.forEach(function (step) {
            step.nodeIds.forEach(function (id) {
              if (state.atByNode[id] === undefined) { state.atByNode[id] = step.atMs; }
            });
          });
          var last = 0;
          model.steps.forEach(function (step) { last = Math.max(last, step.atMs); });
          state.totalMs = Math.max(1, model.durationMs || last || 1);
          state.loopMs = Math.max(state.totalMs, model.loopPeriodMs || (state.totalMs + HOLD_MS));
        }

        function searchMatches() {
          var query = state.query.trim().toLowerCase();
          if (!query) { return null; }
          var matches = {};
          state.model.nodes.forEach(function (node) {
            var haystack = (node.position + ' ' + node.title).toLowerCase();
            if (haystack.indexOf(query) !== -1) { matches[node.id] = true; }
          });
          return matches;
        }

        function dependencyChain(id) {
          var chain = {};
          if (!id) { return chain; }
          chain[id] = true;
          var walk = function (startId, key) {
            var stack = [startId];
            while (stack.length) {
              var current = state.nodeById[stack.pop()];
              if (!current) { continue; }
              toArray(current[key]).forEach(function (nextId) {
                if (!state.nodeById[nextId] || chain[nextId]) { return; }
                chain[nextId] = true;
                stack.push(nextId);
              });
            }
          };
          walk(id, 'dependencies');
          walk(id, 'dependents');
          return chain;
        }

        function waveNodes() {
          if (!state.waveView) { return null; }
          var step = state.model.steps[state.waveView - 1];
          if (!step) { return null; }
          var set = {};
          step.nodeIds.forEach(function (id) { set[id] = true; });
          return set;
        }

        function applyVisual() {
          var matches = searchMatches();
          var chain = dependencyChain(state.selected);
          var wave = waveNodes();
          var selected = state.selected;
          var time = state.clock.t;
          Object.keys(state.nodeEls).forEach(function (id) {
            var node = state.nodeById[id];
            var group = state.nodeEls[id];
            if (!node) { return; }
            var dim = false;
            if (state.filter !== 'all' && node.state !== state.filter) { dim = true; }
            if (matches && !matches[id]) { dim = true; }
            if (selected && !chain[id]) { dim = true; }
            if (wave && !wave[id]) { dim = true; }
            var at = state.atByNode[id];
            var lit = at !== undefined && time >= at;
            group.setAttribute('class', 'node'
              + (selected === id ? ' is-selected' : '')
              + (chain[id] && selected !== id ? ' is-chain' : '')
              + (lit ? ' is-lit' : '')
              + (matches && matches[id] ? ' is-match' : '')
              + (dim ? ' is-dim' : '')
              + (node.state === 'DOING' ? ' is-doing' : ''));
            group.setAttribute('aria-pressed', selected === id ? 'true' : 'false');
          });
          state.edgeEls.forEach(function (entry) {
            var fromAt = state.atByNode[entry.from];
            var toAt = state.atByNode[entry.to];
            var flowing = fromAt !== undefined && time >= fromAt && (toAt === undefined || time < toAt);
            var done = fromAt !== undefined && toAt !== undefined && time >= toAt;
            var inChain = !state.selected || (chain[entry.from] && chain[entry.to]);
            entry.group.setAttribute('class', 'edge'
              + (flowing ? ' is-flow' : '')
              + (done && !flowing ? ' is-done' : '')
              + (state.selected && inChain ? ' is-chain' : '')
              + (state.selected && !inChain ? ' is-dim' : ''));
          });
        }

        function applyTimeline(time) {
          var total = state.totalMs;
          var t = clamp(time, 0, Math.max(total, state.loopMs));
          state.clock.t = t;
          var percent = clamp(t / Math.max(1, total), 0, 1);
          doc.getElementById('fill').style.width = (percent * 100).toFixed(2) + '%';
          doc.getElementById('scrub').value = String(Math.round(percent * 1000));
          doc.getElementById('clock').textContent = (t / 1000).toFixed(1) + 's / ' + (total / 1000).toFixed(1) + 's';
          applyVisual();
        }

        function setPlaying(playing) {
          state.clock.playing = playing && !state.reduced;
          var button = doc.getElementById('play');
          button.textContent = state.clock.playing ? '暂停' : '播放';
          button.setAttribute('aria-pressed', state.clock.playing ? 'true' : 'false');
          if (state.clock.playing) {
            if (!state.clock.raf) {
              state.clock.last = 0;
              state.clock.raf = window.requestAnimationFrame(tick);
            }
          } else if (state.clock.raf) {
            window.cancelAnimationFrame(state.clock.raf);
            state.clock.raf = 0;
          }
        }

        function tick(stamp) {
          if (!state.clock.playing) { state.clock.raf = 0; return; }
          if (!state.clock.last) { state.clock.last = stamp; }
          var delta = Math.min(120, stamp - state.clock.last);
          state.clock.last = stamp;
          var next = state.clock.t + delta * state.clock.speed;
          if (next > state.loopMs) { next = 0; }
          applyTimeline(next);
          state.clock.raf = window.requestAnimationFrame(tick);
        }

        function setView(view) { state.view = view; applyView(); }
        function applyView() {
          graphEl.setAttribute('viewBox',
            Math.round(state.view.x) + ' ' + Math.round(state.view.y) + ' '
            + Math.round(state.view.w) + ' ' + Math.round(state.view.h));
        }
        function contentBounds() {
          var bounds = null;
          Object.keys(state.boxes).forEach(function (id) {
            var box = state.boxes[id];
            if (!bounds) { bounds = { x: box.x, y: box.y, w: box.w, h: box.h }; return; }
            var right = Math.max(bounds.x + bounds.w, box.x + box.w);
            var bottom = Math.max(bounds.y + bounds.h, box.y + box.h);
            bounds.x = Math.min(bounds.x, box.x);
            bounds.y = Math.min(bounds.y, box.y);
            bounds.w = right - bounds.x;
            bounds.h = bottom - bounds.y;
          });
          return bounds;
        }
        function fitView() {
          var bounds = contentBounds();
          if (!bounds) { return; }
          var pad = 48;
          setView({ x: bounds.x - pad, y: bounds.y - pad, w: bounds.w + pad * 2, h: bounds.h + pad * 2 });
        }
        function zoomAt(factor, origin) {
          var view = state.view;
          var w = clamp(view.w / factor, 120, 60000);
          var h = clamp(view.h / factor, 80, 40000);
          var sx = origin ? origin.x : view.x + view.w / 2;
          var sy = origin ? origin.y : view.y + view.h / 2;
          setView({
            x: sx - (sx - view.x) * (w / view.w),
            y: sy - (sy - view.y) * (h / view.h),
            w: w,
            h: h
          });
        }
        function pointerToSvg(event) {
          var point = graphEl.createSVGPoint ? graphEl.createSVGPoint() : null;
          var matrix = graphEl.getScreenCTM ? graphEl.getScreenCTM() : null;
          if (!point || !matrix) { return null; }
          point.x = event.clientX;
          point.y = event.clientY;
          var mapped = point.matrixTransform(matrix.inverse());
          return { x: mapped.x, y: mapped.y };
        }

        function selectNode(id) {
          var node = state.nodeById[id];
          if (!node) { state.selected = null; renderDetail(); applyVisual(); return; }
          state.selected = id;
          renderDetail();
          applyVisual();
        }
        function clearSelection() {
          state.selected = null;
          renderDetail();
          applyVisual();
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
          if (Array.isArray(node.children)) {
            return node.children.map(inlineText).join('');
          }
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

        function relatedButton(id) {
          var node = state.nodeById[id];
          var button = html('button', 'detail__link');
          button.type = 'button';
          button.appendChild(html('span', 'detail__link-position', node ? node.position : id));
          button.appendChild(html('span', 'detail__link-title', node ? node.title : '未解析'));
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
          var chip = html('span', 'chip chip--state state-' + stateSlug(node.state), stateText(node.state));
          meta.appendChild(chip);
          if (node.role) { meta.appendChild(html('span', 'detail__hint', '角色 ' + node.role)); }
          if (node.depth !== 0) { meta.appendChild(html('span', 'detail__hint', '层级 ' + node.depth)); }
          body.appendChild(meta);

          body.appendChild(section('描述', function (host) { renderBlocks(host, node.descriptionBlocks); }));
          body.appendChild(section('验收标准', function (host) { renderBlocks(host, node.criteriaBlocks); }));
          body.appendChild(section('依赖', function (host) {
            if (!node.dependencies.length) { host.appendChild(html('p', 'detail__empty', '无')); return; }
            var list = html('div', 'detail__list');
            node.dependencies.forEach(function (id) { list.appendChild(relatedButton(id)); });
            host.appendChild(list);
          }));
          body.appendChild(section('被依赖', function (host) {
            if (!node.dependents.length) { host.appendChild(html('p', 'detail__empty', '无')); return; }
            var list = html('div', 'detail__list');
            node.dependents.forEach(function (id) { list.appendChild(relatedButton(id)); });
            host.appendChild(list);
          }));
          body.appendChild(section('写入范围', function (host) {
            if (!node.files.length) { host.appendChild(html('p', 'detail__empty', '无')); return; }
            var wrap = html('div', 'detail__chips');
            node.files.forEach(function (file) { wrap.appendChild(html('span', 'chip chip--code', file)); });
            host.appendChild(wrap);
          }));
          body.appendChild(section('独占资源', function (host) {
            if (!node.resources.length) { host.appendChild(html('p', 'detail__empty', '无')); return; }
            var wrap = html('div', 'detail__chips');
            node.resources.forEach(function (resource) { wrap.appendChild(html('span', 'chip chip--code', resource)); });
            host.appendChild(wrap);
          }));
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
            body.appendChild(document.createTextNode(''));
          }
          if (state.children[node.id] && state.children[node.id].length) {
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
          var url = serve.evidenceUrl
            + '?change=' + encodeURIComponent(serve.change || state.model.change)
            + '&task=' + encodeURIComponent(id);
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
          if (!state.children[id] || !state.children[id].length) { return; }
          if (state.collapsed[id]) { delete state.collapsed[id]; } else { state.collapsed[id] = true; }
          render();
          renderDetail();
        }

        function renderHeader() {
          var model = state.model;
          doc.getElementById('change-name').textContent = model.change || '任务图';
          var stats = model.stats || {};
          var parts = [];
          parts.push(model.mode === 'replay' ? '真实时间戳回放' : '波次演示');
          if (model.mode === 'replay') {
            parts.push(num(stats.timestampedLeaves, 0) + ' 条可用时间戳');
          } else {
            parts.push(model.waves + ' 波');
          }
          var unparsed = num(stats.unparsedTimestamps, 0);
          if (unparsed) { parts.push(unparsed + ' 条不可解析时间戳'); }
          parts.push(num(stats.leaves, 0) + ' 个叶任务，已完成 ' + num(stats.doneLeaves, 0));
          parts.push(num(stats.nodes, model.nodes.length) + ' 个节点');
          parts.push('模板 ' + (model.template || 'task-graph-html-v1'));
          doc.getElementById('mode-line').textContent = parts.join(' · ');
          doc.getElementById('timeline-legend').textContent = model.mode === 'replay'
            ? '模式：真实时间戳回放，按完成时间点亮，末尾停留后循环'
            : '模式：波次演示，按依赖分层逐波点亮，末尾停留后循环';
          doc.title = (model.change ? model.change + ' · ' : '') + '任务图';
        }

        function renderFilters() {
          var host = doc.getElementById('state-filters');
          clear(host);
          var counts = {};
          state.model.nodes.forEach(function (node) {
            counts[node.state] = (counts[node.state] || 0) + 1;
          });
          var all = html('button', 'chip', '全部');
          all.type = 'button';
          all.setAttribute('aria-pressed', state.filter === 'all' ? 'true' : 'false');
          all.appendChild(html('span', 'chip__count', String(state.model.nodes.length)));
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

        function waveStart(waveIndex) {
          var steps = state.model.steps;
          if (!steps.length) { return 0; }
          var step = steps[Math.min(waveIndex, steps.length - 1)];
          return step ? step.atMs : 0;
        }

        function renderWaves() {
          var host = doc.getElementById('wave-chips');
          clear(host);
          var waves = state.model.waves;
          var toggle = doc.getElementById('wave-toggle');
          if (!waves) {
            host.hidden = true;
            toggle.disabled = true;
            toggle.setAttribute('aria-pressed', 'false');
            return;
          }
          toggle.disabled = false;
          host.hidden = state.waveView === 0;
          if (!state.waveView) { return; }
          for (var i = 1; i <= waves; i += 1) {
            var chip = html('button', 'chip', '第 ' + i + ' 波');
            chip.type = 'button';
            chip.setAttribute('aria-pressed', i === state.waveView ? 'true' : 'false');
            chip.setAttribute('data-wave', String(i));
            host.appendChild(chip);
          }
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
          computeTimeline();
          drawGraph();
          renderHeader();
          renderFilters();
          renderWaves();
          renderChanges();
          renderDetail();
          setTheme(state.theme);
          if (state.waveView) { applyWave(state.waveView); }
          applyTimeline(state.clock.t);
        }

        function applyWave(waveIndex) {
          var step = state.model.steps[waveIndex - 1];
          if (!step) { return; }
          state.clock.t = step.atMs;
          applyTimeline(step.atMs);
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

        function applyDelta(event) {
          var incoming = toArray(event.nodes).filter(isObject);
          incoming.forEach(function (patch) {
            var existing = state.nodeById[patch.id];
            if (existing) {
              Object.keys(patch).forEach(function (key) { existing[key] = patch[key]; });
              if (patch.descriptionBlocks) { existing.descriptionBlocks = toArray(patch.descriptionBlocks); }
              if (patch.criteriaBlocks) { existing.criteriaBlocks = toArray(patch.criteriaBlocks); }
              if (patch.evidenceSummaries) { existing.evidenceSummaries = toArray(patch.evidenceSummaries); }
              if (patch.dependencies) { existing.dependencies = toArray(patch.dependencies); }
              if (patch.dependents) { existing.dependents = toArray(patch.dependents); }
              return;
            }
            var model = normalizePayload({ nodes: [patch], edges: [] });
            if (model.nodes.length) { state.model.nodes.push(model.nodes[0]); }
          });
          toArray(event.removedNodeIds).forEach(function (id) {
            state.model.nodes = state.model.nodes.filter(function (node) { return node.id !== id; });
            state.model.edges = state.model.edges.filter(function (edge) {
              return edge.from !== id && edge.to !== id;
            });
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
          if (Object.keys(state.pending).length) {
            resync();
            return 'resync';
          }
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
          source.addEventListener('open', function () {
            status.classList.remove('is-error');
            status.textContent = '已连接';
          });
          source.addEventListener('error', function () {
            status.classList.add('is-error');
            status.textContent = '已断开，正在重连';
          });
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
              origin: { x: state.view.x, y: state.view.y },
              scale: state.view.w / Math.max(1, viewport.clientWidth)
            };
            viewport.classList.add('is-panning');
            if (viewport.setPointerCapture) { viewport.setPointerCapture(event.pointerId); }
          });
          viewport.addEventListener('pointermove', function (event) {
            if (!state.drag || event.pointerId !== state.drag.pointerId) { return; }
            var dx = (event.clientX - state.drag.startX) * state.drag.scale;
            var dy = (event.clientY - state.drag.startY) * state.drag.scale;
            setView({
              x: state.drag.origin.x - dx,
              y: state.drag.origin.y - dy,
              w: state.view.w,
              h: state.view.h
            });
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
            event.preventDefault();
            var origin = pointerToSvg(event);
            zoomAt(event.deltaY < 0 ? 1.12 : 0.89, origin);
          }, { passive: false });

          doc.getElementById('zoom-in').addEventListener('click', function () { zoomAt(1.2, null); });
          doc.getElementById('zoom-out').addEventListener('click', function () { zoomAt(0.83, null); });
          doc.getElementById('zoom-fit').addEventListener('click', function () { fitView(); });
          doc.getElementById('theme-toggle').addEventListener('click', function () {
            setTheme(state.theme === 'light' ? 'dark' : 'light');
          });
          doc.getElementById('play').addEventListener('click', function () { setPlaying(!state.clock.playing); });
          doc.getElementById('speed').addEventListener('change', function (event) {
            state.clock.speed = clamp(Number(event.target.value) || 1, 0.25, 8);
          });
          doc.getElementById('scrub').addEventListener('input', function (event) {
            setPlaying(false);
            var ratio = clamp(Number(event.target.value) / 1000, 0, 1);
            state.clock.t = ratio * state.totalMs;
            applyTimeline(state.clock.t);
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
            if (chip) { applyWave(Number(chip.getAttribute('data-wave'))); renderWaves(); }
          });
          doc.getElementById('wave-toggle').addEventListener('click', function () {
            state.waveView = state.waveView ? 0 : 1;
            var toggle = doc.getElementById('wave-toggle');
            toggle.setAttribute('aria-pressed', state.waveView ? 'true' : 'false');
            renderWaves();
            if (state.waveView) {
              setPlaying(false);
              applyWave(1);
            } else {
              applyTimeline(0);
            }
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
          state.clock.t = 0;
          render();
          bindEvents();
          if (state.reduced) {
            setPlaying(false);
            state.clock.t = state.totalMs;
            applyTimeline(state.totalMs);
            doc.getElementById('play').disabled = true;
            doc.getElementById('scrub').disabled = true;
          } else {
            applyTimeline(0);
            setPlaying(true);
          }
          if (state.serve) {
            renderChanges();
            openStream(state.serve.change || state.model.change);
          } else {
            doc.getElementById('sidebar').hidden = true;
          }
          fitView();
        }

        start();
      })();
      </script>
      </body>
      </html>
      "
    `);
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
